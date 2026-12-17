"""Parse exchange CSV exports into canonical single-asset movements.

Each CSV row becomes one or more legs (e.g. a Binance trade: base in, quote out, fee out).
Event keys are stable across re-exports: an exchange-provided id where the export has one,
otherwise a fingerprint of the row's content plus an ordinal among identical rows.
"""
import csv
import hashlib
import io
import re
from collections import Counter
from dataclasses import dataclass, field
from datetime import datetime, timezone
from decimal import Decimal, InvalidOperation

MAX_WHOLE_DIGITS = 14
FIAT = {"USD", "EUR", "GBP", "CAD", "AUD", "PKR", "JPY", "CHF", "BRL", "TRY", "INR", "SGD", "HKD"}
BINANCE_QUOTES = ["FDUSD", "USDT", "USDC", "BUSD", "TUSD", "USDP", "DAI", "USD", "EUR", "GBP", "AUD",
                  "BRL", "TRY", "BTC", "ETH", "BNB"]
KRAKEN_ALIASES = {
    "XXBT": "BTC", "XBT": "BTC", "XETH": "ETH", "XXDG": "DOGE", "XDG": "DOGE", "XXRP": "XRP",
    "XXLM": "XLM", "XLTC": "LTC", "XETC": "ETC", "XZEC": "ZEC", "XXMR": "XMR", "XREP": "REP",
    "XMLN": "MLN", "ZUSD": "USD", "ZEUR": "EUR", "ZGBP": "GBP", "ZCAD": "CAD", "ZAUD": "AUD",
    "ZJPY": "JPY", "ZCHF": "CHF", "ETH2": "ETH",
}


class CsvFormatError(ValueError):
    pass


@dataclass
class Leg:
    leg: str  # main | base | quote | fee
    event_type: str
    direction: str
    asset: str
    source_asset: str
    amount: Decimal
    price: Decimal | None = None
    price_currency: str | None = None
    fee_amount: Decimal | None = None
    fee_asset: str | None = None


@dataclass
class ParsedRow:
    line: int
    payload: dict
    row_key: str = ""
    occurred_at: datetime | None = None
    external_id: str | None = None
    group_ref: str | None = None
    source_type: str = ""
    description: str | None = None
    legs: list[Leg] = field(default_factory=list)
    error: str | None = None


# --- primitives -----------------------------------------------------------

def norm_header(text: str) -> str:
    return re.sub(r"[^a-z0-9]", "", text.strip().lower())


_NUMBER = re.compile(r"^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?")


def parse_decimal(value: str | None, *, required: bool = True) -> Decimal | None:
    text = (value or "").strip()
    if not text:
        if required:
            raise ValueError("missing number")
        return None
    negative = text.startswith("(") and text.endswith(")")
    text = text.strip("()").replace(",", "").replace(" ", "")
    text = re.sub(r"^[^\d+\-.]+", "", text)  # leading currency symbols like $ or €
    sign = ""
    if text[:1] in "+-":
        sign, text = text[0], text[1:]
        text = re.sub(r"^[^\d.]+", "", text)
    match = _NUMBER.match(text)
    if not match:
        raise ValueError(f"not a number: {value!r}")
    try:
        number = Decimal(sign + match.group(0))
    except InvalidOperation as exc:
        raise ValueError(f"not a number: {value!r}") from exc
    if not number.is_finite():
        raise ValueError(f"not a number: {value!r}")
    return -number if negative else number


def split_amount_asset(value: str) -> tuple[Decimal, str]:
    """Binance trade exports write amounts as '0.00150000BTC'."""
    text = (value or "").replace(",", "").strip()
    match = re.match(r"^([+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?)\s*([A-Za-z0-9]*)$", text)
    if not match:
        raise ValueError(f"cannot read amount {value!r}")
    return Decimal(match.group(1)), match.group(2).upper()


_DATE_FORMATS = (
    "%Y-%m-%d %H:%M:%S", "%Y-%m-%dT%H:%M:%S", "%Y-%m-%d %H:%M", "%Y-%m-%d",
    "%m/%d/%Y %H:%M:%S", "%m/%d/%Y %H:%M", "%m/%d/%Y", "%y-%m-%d %H:%M:%S",
)


def parse_time(value: str) -> datetime:
    text = (value or "").strip()
    if not text:
        raise ValueError("missing date")
    if re.fullmatch(r"\d{10}(\d{3})?", text):
        seconds = int(text) / (1000 if len(text) == 13 else 1)
        return datetime.fromtimestamp(seconds, tz=timezone.utc)
    cleaned = re.sub(r"\s*(UTC|GMT|Z)$", "", text, flags=re.I)
    try:
        parsed = datetime.fromisoformat(cleaned)
    except ValueError:
        parsed = None
        base = re.sub(r"\.\d+$", "", cleaned)
        for fmt in _DATE_FORMATS:
            try:
                parsed = datetime.strptime(base, fmt)
                break
            except ValueError:
                continue
        if parsed is None:
            raise ValueError(f"unrecognised date {value!r}")
    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=timezone.utc)
    return parsed.astimezone(timezone.utc)


def clean_asset(value: str) -> str:
    asset = (value or "").strip().upper()
    if not asset or len(asset) > 32 or not re.fullmatch(r"[A-Z0-9.\-_/]+", asset):
        raise ValueError(f"invalid asset {value!r}")
    return asset


def kraken_asset(value: str) -> str:
    raw = clean_asset(value)
    base = re.sub(r"\.(S|M|F|B|P|HOLD)$", "", raw)
    return KRAKEN_ALIASES.get(base, base)


def check_range(amount: Decimal, what: str) -> Decimal:
    if abs(amount) >= Decimal(10) ** MAX_WHOLE_DIGITS:
        raise ValueError(f"{what} out of range")
    return amount


def event_type_from(text: str, signed: Decimal | None = None) -> str:
    t = (text or "").lower()
    rules = [
        (r"\b(fee|commission)\b", "fee"),
        (r"\b(buy|purchase|bought)\b", "buy"),
        (r"\b(sell|sale|sold)\b", "sell"),
        (r"\b(convert|conversion|swap)\b", "conversion"),
        (r"\b(reward|staking|stake|airdrop|mining|interest|earn|distribution|income|bonus|cashback)\b", "reward"),
        (r"\b(deposit|receive|received|incoming)\b", "deposit"),
        (r"\b(withdraw|withdrawal|send|sent|outgoing)\b", "withdrawal"),
        (r"\b(trade|spend|transaction related|transaction)\b", "trade"),
        (r"\b(transfer)\b", "transfer"),
    ]
    for pattern, kind in rules:
        if re.search(pattern, t):
            return kind
    return "other"


def fingerprint(*parts: object) -> str:
    return hashlib.sha256("\x1f".join(str(p) for p in parts).encode()).hexdigest()[:32]


# --- format definitions -----------------------------------------------------

def _get(row: dict, *names: str) -> str:
    for name in names:
        value = row.get(name)
        if value not in (None, ""):
            return value
    return ""


def map_coinbase(row: dict) -> ParsedRow:
    out = ParsedRow(line=0, payload={})
    out.occurred_at = parse_time(_get(row, "timestamp"))
    raw_type = _get(row, "transactiontype")
    asset = clean_asset(_get(row, "asset"))
    qty = check_range(parse_decimal(_get(row, "quantitytransacted")), "quantity")
    if qty == 0:
        raise ValueError("zero quantity")
    kind = event_type_from(raw_type, qty)
    outgoing = qty < 0 or kind in {"sell", "withdrawal"} or re.search(r"\bsend\b", raw_type, re.I)
    currency = (_get(row, "pricecurrency", "spotpricecurrency") or "").upper() or None
    price = parse_decimal(_get(row, "priceattransaction", "spotpriceattransaction"), required=False)
    fee = parse_decimal(_get(row, "feesandorspread", "fees", "feesandspread"), required=False)
    out.external_id = _get(row, "id") or None
    out.source_type = raw_type
    out.description = _get(row, "notes") or None
    out.legs = [Leg(
        "main", kind, "out" if outgoing else "in", asset, asset, abs(qty),
        price=abs(price) if price else None, price_currency=currency if price else None,
        fee_amount=abs(fee) if fee else None, fee_asset=currency if fee else None,
    )]
    return out


def map_binance_statement(row: dict) -> ParsedRow:
    out = ParsedRow(line=0, payload={})
    out.occurred_at = parse_time(_get(row, "utctime"))
    operation = _get(row, "operation")
    asset = clean_asset(_get(row, "coin"))
    change = check_range(parse_decimal(_get(row, "change")), "change")
    if change == 0:
        raise ValueError("zero change")
    out.source_type = operation
    out.description = " / ".join(x for x in (_get(row, "account"), _get(row, "remark")) if x) or None
    # Rows of one trade share a timestamp; that is the only grouping the export offers.
    out.group_ref = f"time:{out.occurred_at.isoformat()}"
    out.legs = [Leg("main", event_type_from(operation, change), "in" if change > 0 else "out",
                    asset, asset, abs(change))]
    return out


def _binance_pair(value: str) -> tuple[str, str]:
    market = re.sub(r"[^A-Z0-9]", "", (value or "").upper())
    for quote in BINANCE_QUOTES:
        if market.endswith(quote) and len(market) > len(quote):
            return market[: -len(quote)], quote
    raise ValueError(f"cannot split trading pair {value!r}")


def map_binance_trades(row: dict) -> ParsedRow:
    out = ParsedRow(line=0, payload={})
    out.occurred_at = parse_time(_get(row, "dateutc", "date", "time"))
    base, quote = _binance_pair(_get(row, "pair", "market"))
    side = _get(row, "side", "type").strip().upper()
    if side not in {"BUY", "SELL"}:
        raise ValueError(f"unknown side {side!r}")
    price = parse_decimal(_get(row, "price"))
    executed_text = _get(row, "executed")
    if executed_text:
        base_qty, base_unit = split_amount_asset(executed_text)
        quote_qty, quote_unit = split_amount_asset(_get(row, "amount"))
        base, quote = base_unit or base, quote_unit or quote
        fee_qty, fee_unit = split_amount_asset(_get(row, "fee") or "0")
    else:  # older layout: Amount = base qty, Total = quote qty, Fee + Fee Coin
        base_qty = parse_decimal(_get(row, "amount"))
        quote_qty = parse_decimal(_get(row, "total"))
        fee_qty = parse_decimal(_get(row, "fee"), required=False) or Decimal(0)
        fee_unit = _get(row, "feecoin").upper()
    for value, what in ((base_qty, "executed"), (quote_qty, "amount"), (fee_qty, "fee")):
        check_range(value, what)
    if base_qty <= 0 or quote_qty <= 0:
        raise ValueError("trade quantities must be positive")
    buy = side == "BUY"
    out.source_type = f"trade {side.lower()}"
    out.legs = [
        Leg("base", "buy" if buy else "sell", "in" if buy else "out", clean_asset(base), clean_asset(base),
            base_qty, price=price, price_currency=clean_asset(quote)),
        Leg("quote", "sell" if buy else "buy", "out" if buy else "in", clean_asset(quote), clean_asset(quote),
            quote_qty),
    ]
    if fee_qty > 0:
        fee_asset = clean_asset(fee_unit or quote)
        out.legs.append(Leg("fee", "fee", "out", fee_asset, fee_asset, fee_qty))
    return out


def map_kraken_ledger(row: dict) -> ParsedRow:
    out = ParsedRow(line=0, payload={})
    out.occurred_at = parse_time(_get(row, "time"))
    raw_asset = _get(row, "asset")
    asset = kraken_asset(raw_asset)
    amount = check_range(parse_decimal(_get(row, "amount")), "amount")
    fee = check_range(parse_decimal(_get(row, "fee"), required=False) or Decimal(0), "fee")
    kind_text = " ".join(x for x in (_get(row, "type"), _get(row, "subtype")) if x)
    out.external_id = _get(row, "txid") or None
    out.group_ref = _get(row, "refid") or None
    out.source_type = kind_text
    out.description = _get(row, "wallet") or None
    if amount == 0 and fee == 0:
        raise ValueError("zero amount and fee")
    legs = []
    if amount != 0:
        legs.append(Leg("main", event_type_from(kind_text, amount), "in" if amount > 0 else "out",
                        asset, clean_asset(raw_asset), abs(amount)))
    if fee > 0:
        legs.append(Leg("fee", "fee", "out", asset, clean_asset(raw_asset), fee))
    out.legs = legs
    return out


def map_generic(row: dict) -> ParsedRow:
    out = ParsedRow(line=0, payload={})
    out.occurred_at = parse_time(_get(row, "date", "timestamp", "time"))
    asset = clean_asset(_get(row, "asset", "coin", "symbol"))
    qty = check_range(parse_decimal(_get(row, "quantity", "amount")), "quantity")
    if qty == 0:
        raise ValueError("zero quantity")
    raw_type = _get(row, "type", "transactiontype")
    kind = event_type_from(raw_type, qty)
    outgoing = qty < 0 or kind in {"sell", "withdrawal", "fee"}
    price = parse_decimal(_get(row, "price"), required=False)
    currency = (_get(row, "currency", "pricecurrency") or "").upper() or None
    fee = parse_decimal(_get(row, "fee"), required=False)
    fee_asset = (_get(row, "feeasset", "feecurrency") or "").upper() or currency
    out.external_id = _get(row, "id", "transactionid", "txid") or None
    out.source_type = raw_type
    out.description = _get(row, "notes", "description") or None
    out.legs = [Leg(
        "main", kind, "out" if outgoing else "in", asset, asset, abs(qty),
        price=abs(price) if price else None, price_currency=currency if price else None,
        fee_amount=abs(fee) if fee else None, fee_asset=fee_asset if fee else None,
    )]
    return out


@dataclass(frozen=True)
class CsvFormat:
    name: str
    exchange: str
    required: tuple[frozenset[str], ...]  # each set: at least one of these headers
    mapper: object
    content_fields: tuple[str, ...]  # columns that identify a row when there is no id


FORMATS = [
    CsvFormat("coinbase", "coinbase",
              (frozenset({"timestamp"}), frozenset({"transactiontype"}), frozenset({"asset"}),
               frozenset({"quantitytransacted"})),
              map_coinbase,
              ("timestamp", "transactiontype", "asset", "quantitytransacted", "priceattransaction",
               "spotpriceattransaction", "subtotal", "notes")),
    CsvFormat("binance_statement", "binance",
              (frozenset({"utctime"}), frozenset({"operation"}), frozenset({"coin"}), frozenset({"change"})),
              map_binance_statement,
              ("utctime", "account", "operation", "coin", "change", "remark")),
    CsvFormat("binance_trades", "binance",
              (frozenset({"dateutc"}), frozenset({"pair", "market"}), frozenset({"side", "type"}),
               frozenset({"price"}), frozenset({"executed", "amount"})),
              map_binance_trades,
              ("dateutc", "pair", "market", "side", "type", "price", "executed", "amount", "total", "fee",
               "feecoin")),
    CsvFormat("kraken_ledger", "kraken",
              (frozenset({"txid"}), frozenset({"refid"}), frozenset({"time"}), frozenset({"asset"}),
               frozenset({"amount"})),
              map_kraken_ledger,
              ("txid", "refid", "time", "type", "subtype", "asset", "amount", "fee")),
    CsvFormat("generic", "other",
              (frozenset({"date", "timestamp", "time"}), frozenset({"asset", "coin", "symbol"}),
               frozenset({"quantity", "amount"})),
              map_generic,
              ("date", "timestamp", "time", "type", "asset", "coin", "symbol", "quantity", "amount", "price",
               "fee", "notes")),
]


def _matches(fmt: CsvFormat, headers: set[str]) -> bool:
    return all(options & headers for options in fmt.required)


@dataclass
class ParsedFile:
    format: CsvFormat
    rows: list[ParsedRow]


MAX_ROWS = 100_000


def parse_csv(content: bytes, exchange: str) -> ParsedFile:
    try:
        text = content.decode("utf-8-sig")
    except UnicodeDecodeError:
        text = content.decode("latin-1")
    table = list(csv.reader(io.StringIO(text)))
    candidates = [f for f in FORMATS if f.exchange == exchange]
    header_index, fmt = None, None
    for index, row in enumerate(table[:30]):  # exports may start with a preamble
        headers = {norm_header(c) for c in row if c.strip()}
        fmt = next((f for f in candidates if _matches(f, headers)), None)
        if fmt:
            header_index = index
            break
    if fmt is None:
        expected = "; ".join(
            f"{f.name}: " + ", ".join("/".join(sorted(o)) for o in f.required) for f in candidates
        )
        raise CsvFormatError(f"No supported {exchange} header row found. Expected columns ({expected})")
    raw_headers = [c.strip() for c in table[header_index]]
    keys = [norm_header(h) for h in raw_headers]
    data_rows = [r for r in table[header_index + 1:] if any(c.strip() for c in r)]
    if len(data_rows) > MAX_ROWS:
        raise CsvFormatError(f"File has {len(data_rows)} rows; the limit is {MAX_ROWS}")

    parsed: list[ParsedRow] = []
    seen: Counter = Counter()
    for offset, cells in enumerate(data_rows):
        line = header_index + 2 + offset
        payload = {h: (cells[i].strip() if i < len(cells) else "") for i, h in enumerate(raw_headers) if h}
        row = {k: (cells[i].strip() if i < len(cells) else "") for i, k in enumerate(keys) if k}
        try:
            result = fmt.mapper(row)
        except (ValueError, InvalidOperation) as exc:
            result = ParsedRow(line=0, payload={}, error=str(exc)[:200])
        result.line, result.payload = line, payload
        if result.external_id:
            result.row_key = f"id:{result.external_id}"
        else:
            content_print = fingerprint(*(row.get(k, "") for k in fmt.content_fields))
            ordinal = seen[content_print]
            seen[content_print] += 1
            result.row_key = f"fp:{content_print}:{ordinal}"
        if result.group_ref is None and len(result.legs) > 1:
            result.group_ref = result.row_key
        parsed.append(result)
    return ParsedFile(fmt, parsed)
