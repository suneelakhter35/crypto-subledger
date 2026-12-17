"""Binance public market data: daily candles and current prices. No API key is used."""
from __future__ import annotations

import os
import time
from collections.abc import Callable
from dataclasses import dataclass
from datetime import date, datetime, timedelta, timezone
from decimal import Decimal, InvalidOperation

import httpx

DEFAULT_BASE_URL = "https://api.binance.com"
DAY_MS = 86_400_000
MAX_CANDLES = 1000  # Binance klines limit per request
INVALID_SYMBOL = -1121


class BinanceError(RuntimeError):
    pass


class InvalidPair(BinanceError):
    """Binance has no spot market with this symbol."""


@dataclass(frozen=True)
class BinanceSettings:
    base_url: str = DEFAULT_BASE_URL
    min_interval: float = 0.1  # Apna SubLedger waited 100 ms between assets
    max_retries: int = 4

    @classmethod
    def from_env(cls) -> "BinanceSettings":
        return cls(
            # Binance also serves market data at https://data-api.binance.vision, which can be
            # used where api.binance.com is not reachable.
            base_url=os.getenv("BINANCE_API_URL", DEFAULT_BASE_URL).rstrip("/"),
            min_interval=float(os.getenv("BINANCE_MIN_INTERVAL_SECONDS", "0.1")),
        )


def _decimal(value: object) -> Decimal | None:
    try:
        result = Decimal(str(value))
    except (InvalidOperation, ValueError):
        return None
    return result if result.is_finite() and result > 0 else None


class BinanceClient:
    def __init__(
        self,
        settings: BinanceSettings,
        http: httpx.Client | None = None,
        sleep: Callable[[float], None] = time.sleep,
        clock: Callable[[], float] = time.monotonic,
    ):
        self.settings = settings
        self.http = http or httpx.Client(timeout=20)
        self._sleep = sleep
        self._clock = clock
        self._last_call = float("-inf")
        self.calls = 0

    def close(self) -> None:
        self.http.close()

    def _throttle(self) -> None:
        wait = self._last_call + self.settings.min_interval - self._clock()
        if wait > 0:
            self._sleep(wait)
        self._last_call = self._clock()

    def _get(self, path: str, params: dict) -> object:
        url = f"{self.settings.base_url}/api/v3/{path}"
        last_error = "unknown error"
        for attempt in range(self.settings.max_retries + 1):
            if attempt:
                self._sleep(min(2 ** attempt, 30))
            self._throttle()
            self.calls += 1
            try:
                response = self.http.get(url, params=params)
            except httpx.HTTPError as exc:
                last_error = f"network error: {type(exc).__name__}"
                continue
            if response.status_code in (418, 429) or response.status_code >= 500:
                retry_after = response.headers.get("Retry-After")
                if retry_after and retry_after.isdigit() and attempt < self.settings.max_retries:
                    self._sleep(min(int(retry_after), 60))
                last_error = f"HTTP {response.status_code}"
                continue
            try:
                data = response.json()
            except ValueError:
                last_error = "invalid JSON"
                continue
            if response.status_code != 200:
                code = data.get("code") if isinstance(data, dict) else None
                message = data.get("msg") if isinstance(data, dict) else None
                if code == INVALID_SYMBOL:
                    raise InvalidPair(params.get("symbol", ""))
                if response.status_code == 451:
                    raise BinanceError(
                        "Binance refuses requests from this server's location (HTTP 451). "
                        "Set BINANCE_API_URL=https://data-api.binance.vision."
                    )
                raise BinanceError(f"Binance request failed: {message or f'HTTP {response.status_code}'}")
            return data
        raise BinanceError(f"Binance request failed after retries: {last_error}")

    def daily_closes(self, symbol: str, first: date, last: date) -> dict[date, Decimal]:
        """Close prices of the UTC daily candles from `first` to `last` inclusive."""
        start = int(datetime.combine(first, datetime.min.time(), tzinfo=timezone.utc).timestamp() * 1000)
        end = int(datetime.combine(last, datetime.min.time(), tzinfo=timezone.utc).timestamp() * 1000) + DAY_MS - 1
        prices: dict[date, Decimal] = {}
        while start <= end:
            chunk_end = min(end, start + MAX_CANDLES * DAY_MS - 1)
            rows = self._get("klines", {"symbol": symbol, "interval": "1d", "startTime": start,
                                        "endTime": chunk_end, "limit": MAX_CANDLES})
            if not isinstance(rows, list):
                raise BinanceError(f"Binance returned invalid daily candles for {symbol}")
            for row in rows:
                try:
                    opened = datetime.fromtimestamp(int(row[0]) / 1000, tz=timezone.utc).date()
                except (TypeError, ValueError, IndexError, OverflowError):
                    continue
                close = _decimal(row[4]) if len(row) > 4 else None
                if close is not None:
                    prices[opened] = close
            start = chunk_end + 1
        return prices

    def current_price(self, symbol: str) -> Decimal:
        data = self._get("ticker/price", {"symbol": symbol})
        price = _decimal(data.get("price")) if isinstance(data, dict) else None
        if price is None:
            raise BinanceError(f"Binance returned no valid current price for {symbol}")
        return price


def utc_today() -> date:
    return datetime.now(timezone.utc).date()


def last_closed_day() -> date:
    return utc_today() - timedelta(days=1)
