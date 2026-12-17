"""Add exchange accounts and canonical exchange events; let import runs and raw records
belong to either a blockchain wallet or an exchange account.

Downgrading deletes exchange import runs and raw records, since the older schema
requires a wallet on both.
"""
from alembic import op
import sqlalchemy as sa

revision = "0006_exchange_csv_import"
down_revision = "0005_etherscan_sync"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "exchange_accounts",
        sa.Column("id", sa.String(36), primary_key=True),
        sa.Column("organization_id", sa.String(36), sa.ForeignKey("organizations.id"), nullable=False),
        sa.Column("exchange", sa.String(16), nullable=False),
        sa.Column("label", sa.String(120), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.UniqueConstraint("organization_id", "exchange", "label", name="uq_exchange_account_label"),
        sa.CheckConstraint(
            "exchange IN ('coinbase', 'binance', 'kraken', 'other')", name="ck_exchange_account_exchange"
        ),
    )
    op.create_index("ix_exchange_accounts_organization_id", "exchange_accounts", ["organization_id"])

    with op.batch_alter_table("import_runs") as batch:
        batch.alter_column("wallet_id", existing_type=sa.String(36), nullable=True)
        batch.add_column(sa.Column("exchange_account_id", sa.String(36)))
        batch.create_foreign_key("fk_import_runs_exchange_account", "exchange_accounts",
                                 ["exchange_account_id"], ["id"])
        batch.create_index("ix_import_runs_exchange_account_id", ["exchange_account_id"])
        batch.create_check_constraint(
            "ck_import_run_one_target", "(wallet_id IS NULL) <> (exchange_account_id IS NULL)"
        )

    with op.batch_alter_table("raw_source_records") as batch:
        batch.alter_column("wallet_id", existing_type=sa.String(36), nullable=True)
        batch.add_column(sa.Column("exchange_account_id", sa.String(36)))
        batch.create_foreign_key("fk_raw_records_exchange_account", "exchange_accounts",
                                 ["exchange_account_id"], ["id"])
        batch.create_index("ix_raw_source_records_exchange_account_id", ["exchange_account_id"])
        batch.create_unique_constraint(
            "uq_raw_record_exchange_version",
            ["exchange_account_id", "source", "record_type", "external_key", "payload_sha256"],
        )
        batch.create_check_constraint(
            "ck_raw_record_one_target", "(wallet_id IS NULL) <> (exchange_account_id IS NULL)"
        )

    op.create_table(
        "exchange_events",
        sa.Column("id", sa.String(36), primary_key=True),
        sa.Column("organization_id", sa.String(36), sa.ForeignKey("organizations.id"), nullable=False),
        sa.Column("account_id", sa.String(36), sa.ForeignKey("exchange_accounts.id"), nullable=False),
        sa.Column("event_key", sa.String(220), nullable=False),
        sa.Column("occurred_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("event_type", sa.String(16), nullable=False),
        sa.Column("direction", sa.String(3), nullable=False),
        sa.Column("asset", sa.String(32), nullable=False),
        sa.Column("source_asset", sa.String(32), nullable=False),
        sa.Column("amount", sa.Numeric(38, 24), nullable=False),
        sa.Column("price", sa.Numeric(38, 18)),
        sa.Column("price_currency", sa.String(16)),
        sa.Column("fee_amount", sa.Numeric(38, 24)),
        sa.Column("fee_asset", sa.String(32)),
        sa.Column("external_id", sa.String(128)),
        sa.Column("group_ref", sa.String(128)),
        sa.Column("source_type", sa.String(64), nullable=False),
        sa.Column("description", sa.String(500)),
        sa.Column("classification", sa.String(32), nullable=False),
        sa.Column("review_status", sa.String(24), nullable=False),
        sa.Column("reviewed_by_user_id", sa.String(36), sa.ForeignKey("users.id")),
        sa.Column("reviewed_at", sa.DateTime(timezone=True)),
        sa.Column("review_note", sa.String(500)),
        sa.Column("raw_record_id", sa.String(36), sa.ForeignKey("raw_source_records.id")),
        sa.Column("import_run_id", sa.String(36), sa.ForeignKey("import_runs.id")),
        sa.Column("imported_at", sa.DateTime(timezone=True), nullable=False),
        sa.UniqueConstraint("account_id", "event_key", name="uq_exchange_event_key"),
        sa.CheckConstraint("amount >= 0", name="ck_exchange_amount_nonnegative"),
        sa.CheckConstraint("direction IN ('in', 'out')", name="ck_exchange_direction"),
    )
    op.create_index("ix_exchange_events_organization_id", "exchange_events", ["organization_id"])
    op.create_index("ix_exchange_events_account_time", "exchange_events", ["account_id", "occurred_at"])
    op.create_index("ix_exchange_events_group_ref", "exchange_events", ["group_ref"])
    op.create_index("ix_exchange_events_import_run_id", "exchange_events", ["import_run_id"])


def downgrade() -> None:
    op.drop_table("exchange_events")
    op.execute("DELETE FROM raw_source_records WHERE exchange_account_id IS NOT NULL")
    op.execute("DELETE FROM import_runs WHERE exchange_account_id IS NOT NULL")
    with op.batch_alter_table("raw_source_records") as batch:
        batch.drop_constraint("ck_raw_record_one_target", type_="check")
        batch.drop_constraint("uq_raw_record_exchange_version", type_="unique")
        batch.drop_index("ix_raw_source_records_exchange_account_id")
        batch.drop_constraint("fk_raw_records_exchange_account", type_="foreignkey")
        batch.drop_column("exchange_account_id")
        batch.alter_column("wallet_id", existing_type=sa.String(36), nullable=False)
    with op.batch_alter_table("import_runs") as batch:
        batch.drop_constraint("ck_import_run_one_target", type_="check")
        batch.drop_index("ix_import_runs_exchange_account_id")
        batch.drop_constraint("fk_import_runs_exchange_account", type_="foreignkey")
        batch.drop_column("exchange_account_id")
        batch.alter_column("wallet_id", existing_type=sa.String(36), nullable=False)
    op.drop_table("exchange_accounts")
