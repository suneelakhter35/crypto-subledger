"""Etherscan API V2 client and normalization of its account-history rows."""
import hashlib
import json
import os
import time
from collections import Counter
from collections.abc import Callable, Iterator
from dataclasses import dataclass
from datetime import datetime, timezone
from decimal import Decimal

import httpx
from pydantic import ValidationError

from app.schemas import BlockchainEventCreate

DEFAULT_BASE_URL = "https://api.etherscan.io/v2/api"
ACTIONS = ("txlist", "txlistinternal", "tokentx")
TX_TYPE_BY_ACTION = {"txlist": "normal", "txlistinternal": "internal", "tokentx": "erc20"}
NATIVE_ASSET = {
    1: "ETH", 11155111: "ETH", 8453: "ETH", 42161: "ETH", 10: "ETH",
    137: "POL", 56: "BNB", 43114: "AVAX",
}
# Fields that change on every fetch and must not create a new raw-record version.
VOLATILE_FIELDS = {"confirmations"}
MAX_END_BLOCK = 999_999_999


class EtherscanError(RuntimeError):
    pass


class EtherscanNotConfigured(EtherscanError):
    pass


@dataclass(frozen=True)
class EtherscanSettings:
    api_key: str | None
    base_url: str = DEFAULT_BASE_URL
    page_size: int = 1000
    min_interval: float = 0.35  # free tier: 3 calls/second
    max_retries: int = 4

    @classmethod
    def from_env(cls) -> "EtherscanSettings":
        return cls(
            api_key=os.getenv("ETHERSCAN_API_KEY") or None,
            base_url=os.getenv("ETHERSCAN_BASE_URL", DEFAULT_BASE_URL),
            page_size=int(os.getenv("ETHERSCAN_PAGE_SIZE", "1000")),
            min_interval=float(os.getenv("ETHERSCAN_MIN_INTERVAL_SECONDS", "0.35")),
        )


class EtherscanClient:
    def __init__(
        self,
        settings: EtherscanSettings,
        http: httpx.Client | None = None,
        sleep: Callable[[float], None] = time.sleep,
        clock: Callable[[], float] = time.monotonic,
    ):
        if not settings.api_key:
            raise EtherscanNotConfigured("ETHERSCAN_API_KEY is not set on the server")
        self.settings = settings
        self.http = http or httpx.Client(timeout=30)
        self._sleep = sleep
        self._clock = clock
        self._last_call = float("-inf")

    def close(self) -> None:
        self.http.close()

    def _throttle(self) -> None:
        wait = self._last_call + self.settings.min_interval - self._clock()
        if wait > 0:
            self._sleep(wait)
        self._last_call = self._clock()

    def fetch(self, chain_id: int, action: str, address: str, start_block: int, page: int) -> list[dict]:
        params = {
            "chainid": str(chain_id), "module": "account", "action": action, "address": address,
            "startblock": str(start_block), "endblock": str(MAX_END_BLOCK), "page": str(page),
            "offset": str(self.settings.page_size), "sort": "asc", "apikey": self.settings.api_key,
        }
        last_error = "unknown error"
        for attempt in range(self.settings.max_retries + 1):
            if attempt:
                self._sleep(min(2 ** attempt, 30))
            self._throttle()
            try:
                response = self.http.get(self.settings.base_url, params=params)
            except httpx.HTTPError as exc:
                last_error = f"network error: {type(exc).__name__}"
                continue
            if response.status_code == 429 or response.status_code >= 500:
                last_error = f"HTTP {response.status_code}"
                continue
            if response.status_code != 200:
                raise EtherscanError(f"Etherscan HTTP {response.status_code}")
            try:
                data = response.json()
            except ValueError:
                last_error = "invalid JSON"
                continue
            result = data.get("result")
            if isinstance(result, list):
                return result
            message = str(result or data.get("message") or "")
            lowered = message.lower()
            if any(s in lowered for s in ("no transactions", "no records", "no data")):
                return []
            if "rate limit" in lowered or "too many" in lowered:
                last_error = message
                continue
            # Invalid key, unsupported chain, bad request: retrying will not help.
            raise EtherscanError(f"Etherscan: {message[:300]}")
        raise EtherscanError(f"Etherscan request failed after retries: {last_error[:300]}")

    def pages(self, chain_id: int, action: str, address: str, start_block: int) -> Iterator[list[dict]]:
        """Yield pages in ascending block order using a block cursor.

        Each request starts at the highest block seen so far (inclusive), so history longer
        than the provider's result window is still reached. Rows of the boundary block are
        fetched again; callers deduplicate. Only a block with more rows than the window
        forces paging within one start block.
        """
        page_size = self.settings.page_size
        max_page = max(1, 10_000 // page_size)
        page = 1
        previous_fingerprint = None
        while True:
            rows = self.fetch(chain_id, action, address, start_block, page)
            if not rows:
                return
            fingerprint = (start_block, page, rows[0].get("hash"), rows[-1].get("hash"), len(rows))
            if fingerprint == previous_fingerprint:
                raise EtherscanError(f"{action} pagination did not advance at block {start_block}")
            previous_fingerprint = fingerprint
            yield rows
            if len(rows) < page_size:
                return
            last_block = int(rows[-1]["blockNumber"])
            if last_block > start_block:
                start_block, page = last_block, 1
            else:
                page += 1
                if page > max_page:
                    raise EtherscanError(
                        f"Block {start_block} has more {action} rows than Etherscan can page through"
                    )


# --- normalization --------------------------------------------------------

def stable_payload(row: dict) -> dict:
    return {k: v for k, v in row.items() if k not in VOLATILE_FIELDS}


def payload_sha256(payload: dict) -> str:
    return hashlib.sha256(json.dumps(payload, sort_keys=True, separators=(",", ":")).encode()).hexdigest()


def _units(raw: object, decimals: int) -> Decimal:
    text = str(raw if raw is not None else "0")
    if not text.isdigit():
        raise ValueError(f"invalid base-unit value {text[:40]!r}")
    return Decimal(text).scaleb(-decimals)


def _token_identity(row: dict) -> str:
    return "|".join(str(row.get(k, "")).lower() for k in ("contractAddress", "from", "to", "value"))


def assign_token_event_ids(rows: list[dict]) -> list[str]:
    """Stable per-transfer ids for tokentx rows, which carry no logIndex.

    Identity is (tx hash, contract, from, to, raw value) plus an ordinal among identical
    transfers in the same transaction. Rows of one transaction always arrive in the same
    page because the boundary block is re-fetched in full.
    """
    seen: Counter = Counter()
    ids = []
    for row in rows:
        identity = f"{str(row.get('hash', '')).lower()}|{_token_identity(row)}"
        ordinal = seen[identity]
        seen[identity] += 1
        ids.append(hashlib.sha256(f"{identity}|{ordinal}".encode()).hexdigest()[:40])
    return ids


@dataclass
class NormalizedRow:
    external_key: str
    payload: dict
    event: BlockchainEventCreate | None
    error: str | None = None


def normalize_page(action: str, rows: list[dict], wallet_address: str, chain_id: int) -> list[NormalizedRow]:
    native = NATIVE_ASSET[chain_id]
    wallet_address = wallet_address.lower()
    token_ids = assign_token_event_ids(rows) if action == "tokentx" else [None] * len(rows)
    normalized = []
    for row, token_id in zip(rows, token_ids):
        payload = stable_payload(row)
        tx_hash = str(row.get("hash", "")).lower()
        try:
            failed = str(row.get("isError", "0")) == "1"
            base = {
                "tx_hash": tx_hash,
                "tx_type": TX_TYPE_BY_ACTION[action],
                "block_number": int(row["blockNumber"]),
                "block_timestamp": datetime.fromtimestamp(int(row["timeStamp"]), tz=timezone.utc),
                "from_address": row.get("from") or None,
                "to_address": row.get("to") or None,
                "raw_data": {},
            }
            if action == "txlist":
                # A failed transaction moves no value but still pays gas.
                amount = Decimal(0) if failed else _units(row.get("value"), 18)
                fee = None
                if str(row.get("from", "")).lower() == wallet_address:
                    fee = _units(int(row.get("gasUsed") or 0) * int(row.get("gasPrice") or 0), 18)
                event = BlockchainEventCreate(
                    **base, asset_symbol=native, amount=amount,
                    fee_amount=fee, fee_asset=native if fee is not None else None,
                )
                key = f"{tx_hash}:normal"
            elif action == "txlistinternal":
                trace = str(row.get("traceId") or "").strip() or (
                    f"{row.get('from', '')}>{row.get('to', '')}:{row.get('value', '')}:{row.get('type', '')}"
                )[:128]
                amount = Decimal(0) if failed else _units(row.get("value"), 18)
                event = BlockchainEventCreate(**base, trace_index=trace, asset_symbol=native, amount=amount)
                key = f"{tx_hash}:internal:{trace}"
            else:
                decimals = int(row.get("tokenDecimal") or 0)
                if not 0 <= decimals <= 24:
                    raise ValueError(f"unsupported token decimals {decimals}")
                symbol = (str(row.get("tokenSymbol") or "").strip() or "UNKNOWN")[:32]
                event = BlockchainEventCreate(
                    **base, source_event_id=token_id, asset_symbol=symbol,
                    asset_contract=row.get("contractAddress") or None,
                    amount=_units(row.get("value"), decimals),
                )
                key = f"{tx_hash}:erc20:{token_id}"
            normalized.append(NormalizedRow(key, payload, event))
        except (KeyError, ValueError, TypeError, ValidationError) as exc:
            message = str(exc).splitlines()[0][:200]
            normalized.append(NormalizedRow(f"{tx_hash or 'unknown'}:{action}:invalid", payload, None, message))
    return normalized
