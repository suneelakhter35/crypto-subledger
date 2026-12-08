from decimal import Decimal
import pytest
from app.accounting.money import decimal_amount
from app.accounting.journal import JournalEntry, JournalLine, Side


def test_decimal_parser_preserves_precision():
    assert decimal_amount("0.123456789123456789") == Decimal("0.123456789123456789")


def test_float_is_rejected():
    with pytest.raises(TypeError):
        decimal_amount(0.1)


def test_balanced_entry_passes():
    entry = JournalEntry(
        entry_id="JE-001",
        description="Example acquisition",
        source_ref="import:row-1",
        lines=(
            JournalLine("1000-CASH", Side.DEBIT, Decimal("100.00"), "USD"),
            JournalLine("2000-PAYABLE", Side.CREDIT, Decimal("100.00"), "USD"),
        ),
    )
    entry.validate_balanced()


def test_unbalanced_entry_fails():
    entry = JournalEntry(
        entry_id="JE-002",
        description="Invalid example",
        source_ref="import:row-2",
        lines=(
            JournalLine("1000-CASH", Side.DEBIT, Decimal("100.00"), "USD"),
            JournalLine("2000-PAYABLE", Side.CREDIT, Decimal("99.00"), "USD"),
        ),
    )
    with pytest.raises(ValueError, match="not balanced"):
        entry.validate_balanced()
