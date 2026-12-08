from dataclasses import dataclass
from decimal import Decimal
from enum import Enum


class Side(str, Enum):
    DEBIT = "debit"
    CREDIT = "credit"


@dataclass(frozen=True)
class JournalLine:
    account_code: str
    side: Side
    amount: Decimal
    currency: str


@dataclass(frozen=True)
class JournalEntry:
    entry_id: str
    description: str
    source_ref: str
    lines: tuple[JournalLine, ...]

    def validate_balanced(self) -> None:
        if not self.entry_id or not self.source_ref:
            raise ValueError("Journal entry requires an ID and source reference")
        if len(self.lines) < 2:
            raise ValueError("A journal entry requires at least two lines")
        totals: dict[str, dict[Side, Decimal]] = {}
        for line in self.lines:
            if not line.account_code:
                raise ValueError("Every line requires an account code")
            if not line.amount.is_finite() or line.amount <= Decimal("0"):
                raise ValueError("Journal line amounts must be finite and positive")
            totals.setdefault(line.currency.upper(), {Side.DEBIT: Decimal("0"), Side.CREDIT: Decimal("0")})
            totals[line.currency.upper()][line.side] += line.amount
        unbalanced = {
            currency: values for currency, values in totals.items()
            if values[Side.DEBIT] != values[Side.CREDIT]
        }
        if unbalanced:
            raise ValueError(f"Journal entry is not balanced by currency: {unbalanced}")
