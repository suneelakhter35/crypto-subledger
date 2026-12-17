"""Import an Apna SubLedger browser backup (apna-subledger-backup.json) into an organization.

What lands where:
- transactions      -> exchange events in one "Apna SubLedger" account (exchange "apna"),
                       one raw record each with the original JSON
- accounts          -> chart of accounts (existing codes are kept)
- journalEntries    -> posted journal entries, reversals linked to what they reverse
- wallets           -> EVM wallets; Bitcoin and Solana profiles are kept as raw records only
- settings          -> organization currency must match; the rest is kept as a raw record

Everything is staged in the caller's transaction: the backup imports completely or not at all.
Re-importing the same or a newer backup skips what is already there.
"""
from __future__ import annotations

import hashlib
import json
import re
from collections import defaultdict
from dataclasses import dataclass
from datetime import date, datetime, time, timezone
from decimal import ROUND_HALF_UP, Decimal, InvalidOperation

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.accounting.periods import ensure_date_open
from app.audit import record as record_audit
from app.blockchain.etherscan import payload_sha256
from app.models import (
    Account, BlockchainWallet, ExchangeAccount, ExchangeEvent, ImportRun, JournalEntry, JournalLine,
    Organization, RawSourceRecord, new_id,
)
from app.pricing.service import add_mappings
from app.schemas import MAX_WHOLE_DIGITS

SOURCE = "apna_backup"
EXCHANGE = "apna"
SUPPORTED_CURRENCIES = {"USD", "PKR", "EUR", "GBP", "CAD", "AUD"}
MAX_TRANSACTIONS = 200_000
MAX_WARNINGS = 50
CENT = Decimal("0.01")

# Apna transaction type -> (event_type, direction, classification). "Transfer" direction is
# decided per row from the addresses.
TYPE_MAP = {
    "buy": ("buy", "in", "acquisition"),
    "sell": ("sell", "out", "disposal"),
    "deposit": ("deposit", "in", "transfer_in"),
    "withdrawal": ("withdrawal", "out", "transfer_out"),
    "transfer": ("transfer", None, "self_transfer"),
    "reward": ("reward", "in", "income"),
    "fee": ("fee", "out", "fee"),
}
ACCOUNT_TYPES = {"asset", "liability", "equity", "income", "expense"}
APNA_EVM_CHAINS = {
    "ethereum": 1, "base": 8453, "arbitrum": 42161, "optimism": 10,
    "polygon": 137, "bnb": 56, "avalanche": 43114,
}
EVM_ADDRESS = re.compile(r"^0x[0-9a-fA-F]{40}$")


class ApnaBackupError(ValueError):
    """The file is not a usable Apna backup, or cannot go into this organization."""


@dataclass
class _Stats:
    data: dict

    def warn(self, message: str) -> None:
        self.data["warning_count"] += 1
        if len(self.data["warnings"]) < MAX_WARNINGS:
            self.data["warnings"].append(message)


def dec(value: object) -> Decimal | None:
    """Exact decimal for a JSON number (or numeric string); None when absent or not finite.

    Python's float repr and JavaScript's JSON.stringify both give the shortest round-trip
    digits, so Decimal(repr(x)) is the number exactly as Apna wrote it.
    """
    if value is None or isinstance(value, bool):
        return None
    if isinstance(value, float):
        text = repr(value)
    elif isinstance(value, int):
        text = str(value)
    elif isinstance(value, str) and value.strip():
        text = value.strip().replace(",", "")
    else:
        return None
    try:
        result = Decimal(text)
    except InvalidOperation:
        return None
    return result if result.is_finite() else None


def _text(value: object, limit: int) -> str:
    return "" if value is None else str(value).strip()[:limit]


def _date(value: object) -> date | None:
    text = _text(value, 40)
    if not text:
        return None
    try:
        return date.fromisoformat(text[:10])
    except ValueError:
        return None


def validate_backup(backup: object) -> list[str]:
    """Structural checks, matching the Apna app's own restore validation (integrity.js)."""
    errors: list[str] = []
    if not isinstance(backup, dict):
        return ["Backup root must be a JSON object."]
    if not isinstance(backup.get("transactions"), list):
        errors.append("transactions must be an array.")
    if not isinstance(backup.get("accounts"), list):
        errors.append("accounts must be an array.")
    settings = backup.get("settings")
    if not isinstance(settings, dict):
        errors.append("settings must be an object.")
    elif settings.get("currency") not in SUPPORTED_CURRENCIES:
        errors.append("settings.currency must be one of USD, PKR, EUR, GBP, CAD, or AUD.")
    for name in ("journalEntries", "wallets"):
        if name in backup and not isinstance(backup[name], list):
            errors.append(f"{name} must be an array when present.")
    if isinstance(backup.get("transactions"), list):
        if len(backup["transactions"]) > MAX_TRANSACTIONS:
            errors.append(f"The backup has more than {MAX_TRANSACTIONS:,} transactions.")
        errors += [f"transactions[{i}] must be an object." for i, t in enumerate(backup["transactions"])
                   if not isinstance(t, dict)][:20]
    if isinstance(backup.get("accounts"), list):
        errors += [f"accounts[{i}] must be a [code, name, type] row with a non-empty code."
                   for i, a in enumerate(backup["accounts"])
                   if not (isinstance(a, list) and len(a) >= 3 and _text(a[0], 32))][:20]
    if isinstance(backup.get("journalEntries"), list):
        for i, entry in enumerate(backup["journalEntries"]):
            if not isinstance(entry, dict):
                errors.append(f"journalEntries[{i}] must be an object.")
            elif not isinstance(entry.get("lines"), list):
                errors.append(f"journalEntries[{i}].lines must be an array.")
    if isinstance(backup.get("wallets"), list):
        errors += [f"wallets[{i}] must be an object." for i, w in enumerate(backup["wallets"])
                   if not isinstance(w, dict)][:20]
    return errors


def parse_backup(content: bytes) -> dict:
    try:
        backup = json.loads(content.decode("utf-8-sig"))
    except (UnicodeDecodeError, json.JSONDecodeError) as exc:
        raise ApnaBackupError(f"This is not a readable JSON file: {exc}") from exc
    errors = validate_backup(backup)
    if errors:
        raise ApnaBackupError("Not a valid Apna SubLedger backup: " + " ".join(errors[:10]))
    return backup


def _event_key(tx: dict, index: int, seen: set[str]) -> str:
    source_key = _text(tx.get("sourceKey"), 400)
    tx_id = _text(tx.get("id"), 64)
    key = f"key:{source_key}" if source_key else f"id:{tx_id}" if tx_id else f"index:{index}"
    if key in seen and tx_id:
        key = f"{key}#id:{tx_id}"  # Apna allowed duplicate source keys; keep every row
    if key in seen:
        key = f"{key}#index:{index}"
    if len(key) > 200:
        key = "sha:" + hashlib.sha256(key.encode()).hexdigest()
    seen.add(key)
    return key


def _map_transaction(tx: dict, settings_currency: str) -> tuple[dict | None, str | None]:
    """Fields for an ExchangeEvent, or a reason the row cannot be imported."""
    day = _date(tx.get("date"))
    if day is None:
        return None, f"invalid date {_text(tx.get('date'), 30)!r}"
    asset = _text(tx.get("asset"), 32).upper()
    if not asset:
        return None, "missing asset"
    qty = dec(tx.get("qty"))
    if qty is None:
        return None, f"invalid quantity {_text(tx.get('qty'), 30)!r}"
    amount = abs(qty)
    if amount >= Decimal(10) ** MAX_WHOLE_DIGITS:
        return None, "quantity too large"

    kind = _text(tx.get("type"), 24).lower()
    event_type, direction, classification = TYPE_MAP.get(kind, ("other", None, "needs_review"))
    if direction is None:
        own = {_text(tx.get(k), 128).lower() for k in ("wallet", "accountId")} - {""}
        own |= {a.split(":", 1)[-1] for a in own}
        direction = "in" if _text(tx.get("to"), 128).lower() in own and own else "out"

    price = dec(tx.get("price"))
    price = price if price is not None and price > 0 and price < Decimal(10) ** 20 else None
    # Apna treats a transaction without currency metadata as USD (transactionCurrency()).
    price_currency = _text(tx.get("priceCurrency"), 16).upper() or "USD"
    fee = dec(tx.get("fee"))
    fee = abs(fee) if fee is not None and fee != 0 and abs(fee) < Decimal(10) ** MAX_WHOLE_DIGITS else None
    fee_asset = (_text(tx.get("feeAsset"), 32) or _text(tx.get("feeCurrency"), 32) or price_currency).upper()

    account_name = _text(tx.get("wallet"), 120) or _text(tx.get("accountId"), 120)
    notes = _text(tx.get("notes"), 400)
    description = " · ".join(p for p in (account_name, notes) if p)[:500] or None
    return {
        "occurred_at": datetime.combine(day, time(0), tzinfo=timezone.utc),
        "event_type": event_type, "direction": direction, "asset": asset, "source_asset": asset,
        "amount": amount, "price": price, "price_currency": price_currency if price is not None else None,
        "fee_amount": fee, "fee_asset": fee_asset if fee is not None else None,
        "external_id": _text(tx.get("txHash") or tx.get("txid"), 128) or None,
        "source_type": (_text(tx.get("source"), 50) or "manual"),
        "description": description,
        "classification": classification,
        "reviewed": _text(tx.get("status"), 24).lower() == "reviewed",
    }, None


def import_backup(
    db: Session, organization: Organization, content: bytes, filename: str | None, actor_user_id: str
) -> tuple[ImportRun, ExchangeAccount]:
    """Stage the whole backup in the session. Raises ApnaBackupError; does not commit."""
    backup = parse_backup(content)
    settings = backup["settings"]
    currency = settings["currency"]
    if currency != organization.functional_currency:
        raise ApnaBackupError(
            f"The backup's reporting currency is {currency}, but this organization uses "
            f"{organization.functional_currency}. Import it into an organization that uses {currency}."
        )
    org_id = organization.id
    now = datetime.now(timezone.utc)
    label = _text(settings.get("org"), 120) or "Apna SubLedger"

    account = db.scalar(select(ExchangeAccount).where(
        ExchangeAccount.organization_id == org_id, ExchangeAccount.exchange == EXCHANGE,
        ExchangeAccount.label == label,
    ))
    if account is None:
        account = ExchangeAccount(id=new_id(), organization_id=org_id, exchange=EXCHANGE, label=label)
        db.add(account)
        db.flush()

    run = ImportRun(
        id=new_id(), organization_id=org_id, exchange_account_id=account.id, source=SOURCE,
        status="running", requested_by_user_id=actor_user_id, stats={}, started_at=now,
    )
    db.add(run)
    db.flush()

    s = _Stats({
        "file_name": filename, "file_sha256": hashlib.sha256(content).hexdigest(), "bytes": len(content),
        "format": "apna_backup", "rows": len(backup["transactions"]),
        "raw_new": 0, "inserted": 0, "duplicates": 0, "changed_since_last_import": 0, "rejected": 0,
        "rejected_samples": [], "reviewed_carried_over": 0,
        "accounts_created": 0, "accounts_existing": 0,
        "journal_entries_imported": 0, "journal_entries_existing": 0, "journal_entries_skipped": 0,
        "wallets_created": 0, "wallets_existing": 0, "wallets_not_supported": 0,
        "kept_for_later": {}, "warnings": [], "warning_count": 0,
    })

    existing_raw = {(r.record_type, r.external_key, r.payload_sha256) for r in db.execute(
        select(RawSourceRecord.record_type, RawSourceRecord.external_key, RawSourceRecord.payload_sha256)
        .where(RawSourceRecord.exchange_account_id == account.id, RawSourceRecord.source == SOURCE)
    )}
    existing_raw_keys = {(t, k) for t, k, _ in existing_raw}
    raw_ids: dict[tuple[str, str], str] = {}

    def raw(record_type: str, key: str, payload: dict) -> tuple[str | None, bool]:
        """Store the payload unless this exact version exists. Returns (new raw id, changed)."""
        digest = payload_sha256(payload)
        if (record_type, key, digest) in existing_raw:
            return None, False
        changed = (record_type, key) in existing_raw_keys
        row = RawSourceRecord(
            id=new_id(), organization_id=org_id, exchange_account_id=account.id, import_run_id=run.id,
            source=SOURCE, record_type=record_type, external_key=key, payload=payload, payload_sha256=digest,
        )
        db.add(row)
        existing_raw.add((record_type, key, digest))
        s.data["raw_new"] += 1
        return row.id, changed

    # --- settings: kept as a record; what the new app cannot use yet is listed -----------
    raw("settings", "settings", settings)
    later = {k: settings[k] for k in ("method", "country", "taxYear", "reportRange", "reportAsOf")
             if settings.get(k) not in (None, "")}
    s.data["kept_for_later"] = later
    s.data["price_mappings_created"] = 0
    if isinstance(settings.get("binanceSymbols"), dict):
        created, problems = add_mappings(db, org_id, {str(k): str(v) for k, v in settings["binanceSymbols"].items()},
                                         actor_user_id)
        s.data["price_mappings_created"] = len(created)
        for problem in problems:
            s.warn(f"Binance symbol mapping not created: {problem}")

    # --- transactions -> exchange events ---------------------------------------------------
    seen_keys: set[str] = set()
    keyed = [(_event_key(tx, i, seen_keys), tx) for i, tx in enumerate(backup["transactions"])]
    existing_events: set[str] = set()
    all_keys = [k for k, _ in keyed]
    for start in range(0, len(all_keys), 500):
        existing_events.update(db.scalars(select(ExchangeEvent.event_key).where(
            ExchangeEvent.account_id == account.id, ExchangeEvent.event_key.in_(all_keys[start:start + 500])
        )))
    pending: list[ExchangeEvent] = []
    for index, (key, tx) in enumerate(keyed):
        raw_id, changed = raw("transaction", key, tx)
        if key in existing_events:
            s.data["duplicates"] += 1
            if changed:
                s.data["changed_since_last_import"] += 1
            continue
        fields, error = _map_transaction(tx, currency)
        if error:
            s.data["rejected"] += 1
            if len(s.data["rejected_samples"]) < 20:
                s.data["rejected_samples"].append(f"transactions[{index}] (id {_text(tx.get('id'), 30)}): {error}")
            continue
        reviewed = fields.pop("reviewed")
        if raw_id is None:  # same payload stored by an earlier, partly rejected import
            raw_id = db.scalar(select(RawSourceRecord.id).where(
                RawSourceRecord.exchange_account_id == account.id, RawSourceRecord.source == SOURCE,
                RawSourceRecord.record_type == "transaction", RawSourceRecord.external_key == key,
            ).order_by(RawSourceRecord.fetched_at.desc()).limit(1))
        event = ExchangeEvent(
            organization_id=org_id, account_id=account.id, event_key=key, raw_record_id=raw_id,
            import_run_id=run.id, **fields,
        )
        if reviewed:
            event.review_status = "reviewed"
            event.reviewed_by_user_id = actor_user_id
            event.reviewed_at = now
            event.review_note = "Reviewed in Apna SubLedger"
            s.data["reviewed_carried_over"] += 1
        existing_events.add(key)
        pending.append(event)
        s.data["inserted"] += 1

    # --- chart of accounts -----------------------------------------------------------------
    accounts_by_code = {a.code: a for a in db.scalars(select(Account).where(Account.organization_id == org_id))}
    for row in backup["accounts"]:
        code, name, kind = _text(row[0], 32), _text(row[1], 160), _text(row[2], 24).lower()
        raw("account", code, {"row": row})
        if code in accounts_by_code:
            s.data["accounts_existing"] += 1
            if accounts_by_code[code].name != name:
                s.warn(f"Account {code} already exists as '{accounts_by_code[code].name}'; kept it (backup: '{name}').")
            continue
        if kind not in ACCOUNT_TYPES:
            s.warn(f"Account {code} '{name}' has unknown type '{row[2]}' and was not created.")
            continue
        account_row = Account(id=new_id(), organization_id=org_id, code=code, name=name or code, account_type=kind)
        db.add(account_row)
        accounts_by_code[code] = account_row
        s.data["accounts_created"] += 1

    # --- wallets -----------------------------------------------------------------------------
    existing_wallets = {(w.chain_id, w.address) for w in db.scalars(
        select(BlockchainWallet).where(BlockchainWallet.organization_id == org_id))}
    for wallet in backup.get("wallets") or []:
        network = _text(wallet.get("network"), 32).lower()
        address = _text(wallet.get("address"), 128)
        raw("wallet_profile", f"{network}:{address.lower()}", wallet)
        chain_id = APNA_EVM_CHAINS.get(network)
        if chain_id is None or not EVM_ADDRESS.match(address):
            s.data["wallets_not_supported"] += 1
            s.warn(f"Wallet '{_text(wallet.get('name'), 60)}' ({network or 'unknown network'}) is not "
                   "supported here yet; its profile is kept with this import.")
            continue
        if (chain_id, address.lower()) in existing_wallets:
            s.data["wallets_existing"] += 1
            continue
        db.add(BlockchainWallet(id=new_id(), organization_id=org_id, chain_id=chain_id,
                                address=address.lower(), label=_text(wallet.get("name"), 120) or None))
        existing_wallets.add((chain_id, address.lower()))
        s.data["wallets_created"] += 1

    db.flush()  # raw records, accounts and wallets before rows that reference them
    db.add_all(pending)

    # --- journal entries ---------------------------------------------------------------------
    entries = [e for e in backup.get("journalEntries") or []]
    entries.sort(key=lambda e: 1 if e.get("reverses") else 0)  # originals before reversals
    numbers = {_text(e.get("id"), 200): ("APNA-" + _text(e.get("id"), 35)) for e in entries}
    existing_by_number = {je.entry_number: je for je in db.scalars(select(JournalEntry).where(
        JournalEntry.organization_id == org_id, JournalEntry.entry_number.in_(list(numbers.values()) or [""])
    ))}
    reversed_ids = set(db.scalars(select(JournalEntry.reversal_of_id).where(
        JournalEntry.organization_id == org_id, JournalEntry.reversal_of_id.is_not(None))))
    checked_dates: set[date] = set()
    reversal_targets = {_text(e.get("reverses"), 200) for e in entries if e.get("reverses")}
    for entry in entries:
        apna_id = _text(entry.get("id"), 200)
        raw("journal_entry", apna_id or "(no id)", entry)
        status_text = _text(entry.get("status"), 16).lower()
        # Apna posts entries as "Posted" and marks the original "Reversed" when it reverses it
        # (reverseJournalEntries); both were posted, and the reversal is its own entry.
        if status_text == "reversed" and apna_id not in reversal_targets:
            s.warn(f"Journal entry {apna_id} is marked reversed, but its reversal is not in this backup.")
        if status_text not in ("posted", "reversed"):
            s.data["journal_entries_skipped"] += 1
            s.warn(f"Journal entry {apna_id} has status '{entry.get('status')}' and was not imported.")
            continue
        number = numbers[apna_id]
        if not apna_id:
            s.data["journal_entries_skipped"] += 1
            s.warn("A journal entry without an id was not imported.")
            continue
        if number in existing_by_number:
            s.data["journal_entries_existing"] += 1
            continue
        entry_date = _date(entry.get("date"))
        if entry_date is None:
            s.data["journal_entries_skipped"] += 1
            s.warn(f"Journal entry {apna_id} has no valid date and was not imported.")
            continue
        entry_currency = (_text(entry.get("currency"), 3) or currency).upper()
        lines: list[JournalLine] = []
        totals: dict[str, Decimal] = defaultdict(Decimal)
        problem = None
        for line in entry["lines"]:
            if not isinstance(line, dict):
                problem = "has a malformed line"
                break
            account_row = accounts_by_code.get(_text(line.get("accountCode"), 32))
            if account_row is None:
                problem = f"uses account {line.get('accountCode')!r}, which is not in the chart of accounts"
                break
            for side in ("debit", "credit"):
                value = dec(line.get(side))
                if value is None or value < 0:
                    if line.get(side) not in (None, 0, "", "0"):
                        problem = f"has an invalid {side} amount"
                    continue
                # Apna keeps journal amounts in cents (moneyRound / journalAmount).
                value = value.quantize(CENT, rounding=ROUND_HALF_UP)
                if value > 0:
                    lines.append(JournalLine(account_id=account_row.id, side=side, amount=value,
                                             currency=entry_currency))
                    totals[side] += value
        if problem is None and (len(lines) < 2 or totals["debit"] != totals["credit"]):
            problem = f"does not balance (debits {totals['debit']}, credits {totals['credit']})"
        if problem:
            s.data["journal_entries_skipped"] += 1
            s.warn(f"Journal entry {apna_id} {problem}; not imported.")
            continue
        if entry_date not in checked_dates:
            try:
                ensure_date_open(db, org_id, entry_date)
            except Exception as exc:  # HTTPException from the closed-period guard
                raise ApnaBackupError(
                    f"Journal entry {apna_id} cannot be imported: {getattr(exc, 'detail', exc)}. "
                    "Reopen that period or import into another organization; nothing was imported."
                ) from exc
            checked_dates.add(entry_date)

        reversal_of_id = None
        if entry.get("reverses"):
            original = existing_by_number.get(numbers.get(_text(entry.get("reverses"), 200), ""))
            if original is None:
                s.warn(f"Journal entry {apna_id} reverses {entry.get('reverses')}, which is not in this "
                       "backup; imported without the link.")
            elif original.id in reversed_ids:
                s.warn(f"Journal entry {original.entry_number} is already reversed; {apna_id} was imported "
                       "without the link.")
            else:
                reversal_of_id = original.id
                reversed_ids.add(original.id)
        posted_at = now
        try:
            created = datetime.fromisoformat(_text(entry.get("createdAt"), 40).replace("Z", "+00:00"))
            posted_at = created if created.tzinfo else created.replace(tzinfo=timezone.utc)
        except ValueError:
            pass
        memo = _text(entry.get("memo"), 400) or "Journal entry"
        je = JournalEntry(
            id=new_id(), organization_id=org_id, entry_number=number,
            description=f"{memo} (Apna SubLedger {apna_id})"[:500],
            source_ref=f"apna:transaction:{_text(entry.get('transactionId'), 60)}:{apna_id}"[:200],
            status="posted", entry_date=entry_date, reversal_of_id=reversal_of_id, posted_at=posted_at,
            lines=lines,
        )
        db.add(je)
        existing_by_number[number] = je
        s.data["journal_entries_imported"] += 1
        record_audit(
            db, organization_id=org_id, actor_user_id=actor_user_id, action="journal_entry.imported",
            entity_type="journal_entry", entity_id=je.id,
            details={"entry_number": number, "entry_date": entry_date, "source": SOURCE,
                     "import_run_id": run.id, "reversal_of_id": reversal_of_id,
                     "totals": {entry_currency: totals["debit"]}},
        )

    run.stats = s.data
    run.status = "succeeded"
    run.finished_at = datetime.now(timezone.utc)
    record_audit(
        db, organization_id=org_id, actor_user_id=actor_user_id, action="organization.apna_backup_imported",
        entity_type="organization", entity_id=org_id,
        details={"import_run_id": run.id, "exchange_account_id": account.id,
                 **{k: v for k, v in s.data.items() if k not in ("rejected_samples", "warnings", "kept_for_later")}},
    )
    return run, account
