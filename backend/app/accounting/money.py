from decimal import Decimal, InvalidOperation


def decimal_amount(value: str | int | Decimal) -> Decimal:
    """Parse a base-10 amount without introducing binary floating-point error."""
    if isinstance(value, float):
        raise TypeError("float is not accepted for financial amounts; pass a string or Decimal")
    try:
        amount = value if isinstance(value, Decimal) else Decimal(str(value))
    except (InvalidOperation, ValueError) as exc:
        raise ValueError(f"Invalid decimal amount: {value!r}") from exc
    if not amount.is_finite():
        raise ValueError("Amount must be finite")
    return amount
