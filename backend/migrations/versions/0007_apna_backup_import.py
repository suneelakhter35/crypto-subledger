"""Allow exchange accounts of kind "apna", which hold a register imported from an
Apna SubLedger browser backup.

Downgrading deletes those accounts with their events, raw records and import runs.
Journal entries, accounts and wallets created by the import are ordinary rows and stay.
"""
from alembic import op
import sqlalchemy as sa

revision = "0007_apna_backup_import"
down_revision = "0006_exchange_csv_import"
branch_labels = None
depends_on = None

OLD = "exchange IN ('coinbase', 'binance', 'kraken', 'other')"
NEW = "exchange IN ('coinbase', 'binance', 'kraken', 'other', 'apna')"


def _swap(condition: str) -> None:
    with op.batch_alter_table("exchange_accounts") as batch:
        batch.drop_constraint("ck_exchange_account_exchange", type_="check")
        batch.create_check_constraint("ck_exchange_account_exchange", condition)


def upgrade() -> None:
    _swap(NEW)


def downgrade() -> None:
    apna = "SELECT id FROM exchange_accounts WHERE exchange = 'apna'"
    op.execute(f"DELETE FROM exchange_events WHERE account_id IN ({apna})")
    op.execute(f"DELETE FROM raw_source_records WHERE exchange_account_id IN ({apna})")
    op.execute(f"DELETE FROM import_runs WHERE exchange_account_id IN ({apna})")
    op.execute("DELETE FROM exchange_accounts WHERE exchange = 'apna'")
    _swap(OLD)
