"""Pricing rules ported from Apna SubLedger (binanceHistoricalPrices / binanceCurrentPrice).

- USD: BASE/USDT, then BASE/USDC, then BASE/FDUSD; USD and USDT are 1 USD.
- Other currencies: a direct BASE/QUOTE pair, else through USDT: BASE/USDT (or USDC) divided by
  QUOTE/USDT, or multiplied by USDT/QUOTE when only that pair exists.
- The daily candle's close, by UTC date. Only finished days are used, so a price never moves.
- Tickers are matched exactly; a ticker with non-ASCII characters needs an explicit mapping.

Added here: on-chain tokens are priced only through a mapping of their contract address, since
anyone can deploy a token whose ticker is "USDC".
"""
from __future__ import annotations

import re
import time
import unicodedata
from collections import defaultdict
from dataclasses import dataclass, field
from datetime import date, datetime, timezone
from decimal import ROUND_HALF_EVEN, Decimal, localcontext

from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.audit import record as record_audit
from app.models import (
    BlockchainTransaction, EventValuation, ExchangeEvent, MarketPrice, Organization, PriceMapping,
    RawSourceRecord, new_id,
)
from app.pricing.binance import BinanceClient, InvalidPair, utc_today

SUPPORTED_CURRENCIES = ("USD", "PKR", "EUR", "GBP", "CAD", "AUD")
USD_PEGS = {"USD", "USDT"}
SOURCE = "binance"
KIND = "daily_close"
PRICE_PLACES = Decimal("1e-18")
SKIP_CLASSIFICATIONS = ("spam", "ignore")
MARKET_SYMBOL = re.compile(r"^[A-Z0-9]{2,20}$")
TOKEN_KEY = re.compile(r"^token:(\d{1,12}):(0x[0-9a-f]{40})$")
MAX_FAILURES = 50
LIVE_TTL_SECONDS = 60


class PricingError(ValueError):
    """A request that cannot be priced as asked (bad currency, bad mapping)."""


class NoPair(Exception):
    def __init__(self, tried: list[str]):
        super().__init__(f"No Binance spot pair found ({', '.join(tried)}).")


class Unpriceable(Exception):
    pass


def quantize(value: Decimal) -> Decimal:
    return value.quantize(PRICE_PLACES, rounding=ROUND_HALF_EVEN)


def check_currency(currency: str) -> str:
    if currency not in SUPPORTED_CURRENCIES:
        raise PricingError(
            f"Binance pricing does not support {currency}. Supported: {', '.join(SUPPORTED_CURRENCIES)}."
        )
    return currency


# --- mappings ---------------------------------------------------------------------------------

def normalize_asset_key(value: str) -> str:
    """An exact ticker (NFC, upper case) or a token key "token:<chain>:<contract>"."""
    text = unicodedata.normalize("NFC", str(value or "")).strip()
    if text.lower().startswith("token:"):
        key = text.lower()
        if not TOKEN_KEY.match(key):
            raise PricingError("A token mapping must look like token:<chain id>:<0x contract address>.")
        return key
    ticker = text.upper()
    if not ticker or len(ticker) > 100 or any(ord(c) < 32 for c in ticker):
        raise PricingError(f"Invalid asset ticker {value!r}.")
    return ticker


def normalize_market_symbol(value: str) -> str:
    symbol = str(value or "").strip().upper()
    if not MARKET_SYMBOL.match(symbol):
        raise PricingError(f"Invalid Binance symbol {value!r}: use 2-20 letters or digits, e.g. ETH.")
    return symbol


def org_mappings(db: Session, organization_id: str) -> dict[str, str]:
    return {m.asset: m.market_symbol for m in db.scalars(
        select(PriceMapping).where(PriceMapping.organization_id == organization_id))}


def market_base(asset_key: str, label: str, mappings: dict[str, str]) -> str:
    """The Binance base asset for an asset key; raises Unpriceable with the reason."""
    if asset_key.startswith("token:"):
        if asset_key in mappings:
            return mappings[asset_key]
        _, chain, contract = asset_key.split(":")
        raise Unpriceable(
            f"Token contract {contract} on chain {chain} (ticker {label!r}) is not verified. "
            "Map the contract to a Binance symbol on the Pricing page after checking it."
        )
    if asset_key in mappings:
        return mappings[asset_key]
    if any(ord(c) > 0x7F for c in asset_key):
        chars = sorted({f"U+{ord(c):04X}" for c in asset_key if ord(c) > 0x7F})
        raise Unpriceable(
            f"Ticker contains non-ASCII/lookalike characters ({', '.join(chars)}). Verify the asset "
            "before adding an exact mapping; it is not assumed to be a similarly named asset."
        )
    if not MARKET_SYMBOL.match(asset_key):
        raise Unpriceable(
            f"No Binance symbol for {asset_key}. Add an exact {asset_key}=SYMBOL mapping on the Pricing "
            "page after verifying the asset."
        )
    return asset_key


def apna_mappings(db: Session, organization_id: str) -> dict[str, str]:
    """Binance symbol mappings kept from imported Apna SubLedger settings (newest wins)."""
    found: dict[str, str] = {}
    for payload in db.scalars(
        select(RawSourceRecord.payload).where(
            RawSourceRecord.organization_id == organization_id, RawSourceRecord.source == "apna_backup",
            RawSourceRecord.record_type == "settings",
        ).order_by(RawSourceRecord.fetched_at)
    ):
        symbols = payload.get("binanceSymbols") if isinstance(payload, dict) else None
        if isinstance(symbols, dict):
            found.update({str(k): str(v) for k, v in symbols.items()})
    return found


def add_mappings(
    db: Session, organization_id: str, pairs: dict[str, str], actor_user_id: str | None
) -> tuple[list[PriceMapping], list[str]]:
    """Create mappings that do not exist yet. Returns (created, problems)."""
    existing = org_mappings(db, organization_id)
    created, problems = [], []
    for raw_asset, raw_symbol in pairs.items():
        try:
            asset, symbol = normalize_asset_key(raw_asset), normalize_market_symbol(raw_symbol)
        except PricingError as exc:
            problems.append(f"{raw_asset}={raw_symbol}: {exc}")
            continue
        if asset in existing:
            continue
        mapping = PriceMapping(id=new_id(), organization_id=organization_id, asset=asset,
                               market_symbol=symbol, created_by_user_id=actor_user_id)
        db.add(mapping)
        existing[asset] = symbol
        created.append(mapping)
    return created, problems


# --- market data with cache ---------------------------------------------------------------------

@dataclass
class PriceBook:
    """Daily closes through the shared cache; asks Binance only for what is missing."""

    db: Session
    client: BinanceClient
    invalid: set[str] = field(default_factory=set)

    def closes(self, symbol: str, dates: set[date]) -> dict[date, Decimal]:
        if symbol in self.invalid:
            raise InvalidPair(symbol)
        cached = {row.price_date: row.price for row in self.db.scalars(select(MarketPrice).where(
            MarketPrice.source == SOURCE, MarketPrice.symbol == symbol, MarketPrice.kind == KIND,
            MarketPrice.price_date.in_(sorted(dates)),
        ))}
        missing = {d for d in dates if d not in cached}
        if not missing:
            return cached
        try:
            fetched = self.client.daily_closes(symbol, min(missing), max(missing))
        except InvalidPair:
            self.invalid.add(symbol)
            raise
        today = utc_today()
        new_rows = [MarketPrice(id=new_id(), source=SOURCE, symbol=symbol, kind=KIND, price_date=d, price=p)
                    for d, p in fetched.items() if d < today and d not in cached]
        if new_rows:
            try:
                with self.db.begin_nested():
                    self.db.add_all(new_rows)
            except IntegrityError:
                pass  # another request cached the same days first
        return {**cached, **{d: p for d, p in fetched.items() if d < today}}

    def first_pair(self, symbols: list[str], dates: set[date]) -> tuple[str, dict[date, Decimal]]:
        tried = []
        for symbol in dict.fromkeys(symbols):
            try:
                return symbol, self.closes(symbol, dates)
            except InvalidPair:
                tried.append(symbol)
        raise NoPair(tried)

    def historical(self, base: str, quote: str, dates: set[date]) -> dict[date, tuple[Decimal, str]]:
        """Price of one `base` in `quote` for each date that has data, with its source."""
        if base == quote:
            return {d: (Decimal(1), f"{base} (same currency)") for d in dates}
        if quote == "USD":
            if base in USD_PEGS:
                return {d: (Decimal(1), f"{base} (USD peg)") for d in dates}
            symbol, prices = self.first_pair([f"{base}USDT", f"{base}USDC", f"{base}FDUSD"], dates)
            return {d: (prices[d], symbol) for d in dates if d in prices}
        try:
            symbol, prices = self.first_pair([f"{base}{quote}"], dates)
            return {d: (prices[d], symbol) for d in dates if d in prices}
        except NoPair:
            pass
        if base in USD_PEGS:
            base_symbol, base_prices = f"{base} (USD peg)", {d: Decimal(1) for d in dates}
        else:
            base_symbol, base_prices = self.first_pair([f"{base}USDT", f"{base}USDC"], dates)
        try:
            quote_symbol, quote_prices = self.first_pair([f"{quote}USDT"], dates)
            inverse = False
        except NoPair:
            quote_symbol, quote_prices = self.first_pair([f"USDT{quote}"], dates)
            inverse = True
        result = {}
        with localcontext() as ctx:
            ctx.prec = 50
            for d in dates:
                b, q = base_prices.get(d), quote_prices.get(d)
                if b is not None and q is not None and q > 0:
                    result[d] = (quantize(b * q if inverse else b / q), f"{base_symbol} / {quote_symbol}")
        return result

    def current(self, base: str, quote: str) -> tuple[Decimal, str]:
        def price(symbols: list[str]) -> tuple[str, Decimal]:
            tried = []
            for symbol in dict.fromkeys(symbols):
                if symbol in self.invalid:
                    tried.append(symbol)
                    continue
                try:
                    return symbol, self.client.current_price(symbol)
                except InvalidPair:
                    self.invalid.add(symbol)
                    tried.append(symbol)
            raise NoPair(tried)

        if base == quote or (base in USD_PEGS and quote == "USD"):
            return Decimal(1), f"{base} (USD peg)" if base != quote else f"{base} (same currency)"
        if quote == "USD":
            symbol, value = price([f"{base}USDT", f"{base}USDC", f"{base}FDUSD"])
            return value, symbol
        try:
            symbol, value = price([f"{base}{quote}"])
            return value, symbol
        except NoPair:
            pass
        if base in USD_PEGS:
            base_symbol, base_value = f"{base} (USD peg)", Decimal(1)
        else:
            base_symbol, base_value = price([f"{base}USDT", f"{base}USDC"])
        try:
            quote_symbol, quote_value = price([f"{quote}USDT"])
            inverse = False
        except NoPair:
            quote_symbol, quote_value = price([f"USDT{quote}"])
            inverse = True
        with localcontext() as ctx:
            ctx.prec = 50
            value = base_value * quote_value if inverse else base_value / quote_value
        return quantize(value), f"{base_symbol} / {quote_symbol}"


# --- events that need a price -------------------------------------------------------------------

@dataclass
class Candidate:
    kind: str  # "blockchain" | "exchange"
    event_id: str
    asset_key: str
    label: str
    day: date


def _ticker_key(asset: str) -> str:
    try:
        key = normalize_asset_key(asset)
    except PricingError:
        return str(asset or "").strip().upper() or "?"
    return key if not key.startswith("token:") else key.upper()  # a ticker is never a token key


def _utc_day(value: datetime) -> date:
    return (value if value.tzinfo else value.replace(tzinfo=timezone.utc)).astimezone(timezone.utc).date()


def unpriced_candidates(db: Session, organization_id: str, currency: str) -> list[Candidate]:
    valued = set(db.execute(select(EventValuation.event_kind, EventValuation.event_id).where(
        EventValuation.organization_id == organization_id, EventValuation.currency == currency)).all())
    out: list[Candidate] = []
    for e in db.execute(select(
        ExchangeEvent.id, ExchangeEvent.asset, ExchangeEvent.occurred_at, ExchangeEvent.amount,
        ExchangeEvent.price, ExchangeEvent.price_currency,
    ).where(ExchangeEvent.organization_id == organization_id,
            ExchangeEvent.classification.not_in(SKIP_CLASSIFICATIONS))):
        if ("exchange", e.id) in valued or not e.amount or e.amount <= 0:
            continue
        if e.price is not None and e.price > 0 and e.price_currency == currency:
            continue  # priced by the import in this currency
        out.append(Candidate("exchange", e.id, _ticker_key(e.asset), e.asset, _utc_day(e.occurred_at)))
    for e in db.execute(select(
        BlockchainTransaction.id, BlockchainTransaction.chain_id, BlockchainTransaction.asset_symbol,
        BlockchainTransaction.asset_contract, BlockchainTransaction.block_timestamp, BlockchainTransaction.amount,
    ).where(BlockchainTransaction.organization_id == organization_id,
            BlockchainTransaction.classification.not_in(SKIP_CLASSIFICATIONS))):
        if ("blockchain", e.id) in valued or not e.amount or e.amount <= 0:
            continue
        key = (f"token:{e.chain_id}:{e.asset_contract.lower()}" if e.asset_contract
               else _ticker_key(e.asset_symbol))
        out.append(Candidate("blockchain", e.id, key, e.asset_symbol, _utc_day(e.block_timestamp)))
    return out


def fetch_missing_prices(
    db: Session, organization: Organization, client: BinanceClient, actor_user_id: str, max_assets: int = 20,
) -> dict:
    """Value unpriced events from Binance daily closes, up to `max_assets` assets per call."""
    currency = check_currency(organization.functional_currency)
    mappings = org_mappings(db, organization.id)
    candidates = unpriced_candidates(db, organization.id, currency)
    today = utc_today()
    groups: dict[str, list[Candidate]] = defaultdict(list)
    for c in candidates:
        groups[c.asset_key].append(c)
    order = sorted(groups, key=lambda k: (-len(groups[k]), k))
    batch, rest = order[:max_assets], order[max_assets:]

    book = PriceBook(db, client)
    failures: dict[tuple[str, str], dict] = {}
    priced = 0
    now = datetime.now(timezone.utc)

    def fail(group: str, label: str, message: str, events: list[Candidate]) -> None:
        entry = failures.setdefault((group, message), {"asset": label, "asset_key": group, "message": message,
                                                         "events": 0, "first_date": None, "last_date": None})
        entry["events"] += len(events)
        days = [c.day for c in events]
        entry["first_date"] = min([d for d in [entry["first_date"], *days] if d is not None])
        entry["last_date"] = max([d for d in [entry["last_date"], *days] if d is not None])

    for key in batch:
        events = groups[key]
        label = events[0].label
        open_days = [c for c in events if c.day >= today]
        if open_days:
            fail(key, label, "The UTC day has not finished; its daily close is not final yet.", open_days)
        events = [c for c in events if c.day < today]
        if not events:
            continue
        try:
            base = market_base(key, label, mappings)
            prices = book.historical(base, currency, {c.day for c in events})
        except Unpriceable as exc:
            fail(key, label, str(exc), events)
            continue
        except NoPair as exc:
            fail(key, label, str(exc), events)
            continue
        except Exception as exc:  # network or Binance error: report, keep going with other assets
            fail(key, label, f"{type(exc).__name__}: {exc}"[:300], events)
            continue
        missing = []
        for c in events:
            if c.day not in prices:
                missing.append(c)
                continue
            unit_price, detail = prices[c.day]
            db.add(EventValuation(
                id=new_id(), organization_id=organization.id, event_kind=c.kind, event_id=c.event_id,
                currency=currency, unit_price=unit_price, method="market",
                source_detail=f"Binance daily close {detail}, {c.day.isoformat()} (UTC)"[:300],
                price_date=c.day, valued_by_user_id=actor_user_id, valued_at=now,
            ))
            priced += 1
        if missing:
            fail(key, label, "No Binance daily candle for that date.", missing)

    failure_list = sorted(failures.values(), key=lambda f: (-f["events"], f["asset"]))
    summary = {
        "currency": currency, "candidates": len(candidates), "assets": len(order), "assets_processed": len(batch),
        "assets_remaining": len(rest), "events_remaining": sum(len(groups[k]) for k in rest),
        "priced": priced, "failed": sum(f["events"] for f in failure_list),
        "failures": failure_list[:MAX_FAILURES], "binance_calls": client.calls,
    }
    record_audit(
        db, organization_id=organization.id, actor_user_id=actor_user_id, action="pricing.fetched",
        entity_type="organization", entity_id=organization.id,
        details={k: v for k, v in summary.items() if k != "failures"},
    )
    return summary


# --- reading and setting valuations -------------------------------------------------------------

def valuations_for(db: Session, organization_id: str, currency: str, kind: str, events: list) -> dict[str, dict]:
    """The value of each event in `currency`: a stored valuation, else the import's own price."""
    ids = [e.id for e in events]
    stored: dict[str, EventValuation] = {}
    for start in range(0, len(ids), 500):
        for v in db.scalars(select(EventValuation).where(
            EventValuation.organization_id == organization_id, EventValuation.event_kind == kind,
            EventValuation.currency == currency, EventValuation.event_id.in_(ids[start:start + 500]),
        )):
            stored[v.event_id] = v
    out = {}
    for e in events:
        v = stored.get(e.id)
        if v is not None:
            unit, method, source, day, note = v.unit_price, v.method, v.source_detail, v.price_date, v.note
        elif kind == "exchange" and e.price is not None and e.price > 0 and e.price_currency == currency:
            unit, method, source, day, note = e.price, "import", f"Price in the import ({e.source_type})", None, None
        else:
            continue
        with localcontext() as ctx:
            ctx.prec = 60
            value = quantize(Decimal(e.amount) * Decimal(unit))
        out[e.id] = {"currency": currency, "unit_price": unit, "value": value, "method": method,
                     "source": source, "price_date": day, "note": note}
    return out


def attach_valuations(db: Session, organization_id: str, kind: str, events: list) -> list:
    """Set `event.valuation` (a dict or None) on each event, for the read schemas."""
    organization = db.get(Organization, organization_id)
    values = valuations_for(db, organization_id, organization.functional_currency, kind, events) if events else {}
    for event in events:
        event.valuation = values.get(event.id)
    return events


def set_manual_valuation(
    db: Session, organization_id: str, currency: str, kind: str, event_id: str, unit_price: Decimal,
    note: str | None, actor_user_id: str,
) -> EventValuation:
    current = db.scalar(select(EventValuation).where(
        EventValuation.organization_id == organization_id, EventValuation.event_kind == kind,
        EventValuation.event_id == event_id, EventValuation.currency == currency))
    before = None if current is None else {"unit_price": current.unit_price, "method": current.method,
                                           "source": current.source_detail}
    if current is None:
        current = EventValuation(id=new_id(), organization_id=organization_id, event_kind=kind,
                                 event_id=event_id, currency=currency)
        db.add(current)
    current.unit_price = quantize(unit_price)
    current.method = "manual"
    current.source_detail = "Entered by hand"
    current.price_date = None
    current.note = note
    current.valued_by_user_id = actor_user_id
    current.valued_at = datetime.now(timezone.utc)
    record_audit(
        db, organization_id=organization_id, actor_user_id=actor_user_id, action=f"{kind}_event.valued",
        entity_type=f"{kind}_event", entity_id=event_id,
        details={"before": before, "after": {"unit_price": current.unit_price, "method": "manual",
                                             "currency": currency, "note": note}},
    )
    return current


def clear_valuation(db: Session, organization_id: str, currency: str, kind: str, event_id: str,
                    actor_user_id: str) -> bool:
    current = db.scalar(select(EventValuation).where(
        EventValuation.organization_id == organization_id, EventValuation.event_kind == kind,
        EventValuation.event_id == event_id, EventValuation.currency == currency))
    if current is None:
        return False
    record_audit(
        db, organization_id=organization_id, actor_user_id=actor_user_id, action=f"{kind}_event.valuation_cleared",
        entity_type=f"{kind}_event", entity_id=event_id,
        details={"before": {"unit_price": current.unit_price, "method": current.method,
                            "source": current.source_detail, "currency": currency}},
    )
    db.delete(current)
    return True


# --- live prices --------------------------------------------------------------------------------

_live_cache: dict[tuple[str, str], tuple[float, Decimal, str]] = {}


def live_prices(db: Session, organization: Organization, client: BinanceClient, assets: list[str]) -> dict:
    """Current prices for tickers, as Apna's Pricing page showed them. Not stored."""
    currency = check_currency(organization.functional_currency)
    mappings = org_mappings(db, organization.id)
    book = PriceBook(db, client)
    results, failures = [], []
    for asset in assets:
        try:
            key = normalize_asset_key(asset)
            base = market_base(key, asset, mappings)
            cached = _live_cache.get((base, currency))
            if cached and time.monotonic() - cached[0] < LIVE_TTL_SECONDS:
                price, symbol = cached[1], cached[2]
            else:
                price, symbol = book.current(base, currency)
                _live_cache[(base, currency)] = (time.monotonic(), price, symbol)
            results.append({"asset": key, "price": price, "symbol": symbol})
        except (Unpriceable, NoPair, PricingError) as exc:
            failures.append({"asset": asset, "message": str(exc)})
        except Exception as exc:
            failures.append({"asset": asset, "message": f"{type(exc).__name__}: {exc}"[:300]})
    return {"currency": currency, "as_of": datetime.now(timezone.utc), "prices": results, "failures": failures}
