"""Add import runs, raw source records, wallet sync cursors and event review fields."""
from alembic import op
import sqlalchemy as sa

revision = "0005_etherscan_sync"
down_revision = "0004_period_close_audit"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "import_runs",
        sa.Column("id", sa.String(36), primary_key=True),
        sa.Column("organization_id", sa.String(36), sa.ForeignKey("organizations.id"), nullable=False),
        sa.Column("wallet_id", sa.String(36), sa.ForeignKey("blockchain_wallets.id"), nullable=False),
        sa.Column("source", sa.String(24), nullable=False),
        sa.Column("status", sa.String(12), nullable=False),
        sa.Column("requested_by_user_id", sa.String(36), sa.ForeignKey("users.id")),
        sa.Column("stats", sa.JSON(), nullable=False),
        sa.Column("error", sa.String(1000)),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("started_at", sa.DateTime(timezone=True)),
        sa.Column("finished_at", sa.DateTime(timezone=True)),
        sa.CheckConstraint(
            "status IN ('queued', 'running', 'succeeded', 'failed')", name="ck_import_run_status"
        ),
    )
    op.create_index("ix_import_runs_organization_id", "import_runs", ["organization_id"])
    op.create_index("ix_import_runs_wallet_status", "import_runs", ["wallet_id", "status"])

    op.create_table(
        "raw_source_records",
        sa.Column("id", sa.String(36), primary_key=True),
        sa.Column("organization_id", sa.String(36), sa.ForeignKey("organizations.id"), nullable=False),
        sa.Column("wallet_id", sa.String(36), sa.ForeignKey("blockchain_wallets.id"), nullable=False),
        sa.Column("import_run_id", sa.String(36), sa.ForeignKey("import_runs.id")),
        sa.Column("source", sa.String(24), nullable=False),
        sa.Column("record_type", sa.String(32), nullable=False),
        sa.Column("external_key", sa.String(220), nullable=False),
        sa.Column("payload", sa.JSON(), nullable=False),
        sa.Column("payload_sha256", sa.String(64), nullable=False),
        sa.Column("fetched_at", sa.DateTime(timezone=True), nullable=False),
        sa.UniqueConstraint(
            "wallet_id", "source", "record_type", "external_key", "payload_sha256",
            name="uq_raw_record_version",
        ),
    )
    op.create_index("ix_raw_source_records_organization_id", "raw_source_records", ["organization_id"])
    op.create_index("ix_raw_source_records_wallet_id", "raw_source_records", ["wallet_id"])
    op.create_index("ix_raw_source_records_import_run_id", "raw_source_records", ["import_run_id"])

    with op.batch_alter_table("blockchain_wallets") as batch:
        batch.add_column(sa.Column("sync_cursors", sa.JSON(), nullable=False, server_default=sa.text("'{}'")))

    with op.batch_alter_table("blockchain_transactions") as batch:
        batch.add_column(sa.Column("source_event_id", sa.String(128)))
        batch.add_column(sa.Column("raw_record_id", sa.String(36)))
        batch.add_column(sa.Column("import_run_id", sa.String(36)))
        batch.add_column(sa.Column("reviewed_by_user_id", sa.String(36)))
        batch.add_column(sa.Column("reviewed_at", sa.DateTime(timezone=True)))
        batch.add_column(sa.Column("review_note", sa.String(500)))
        batch.create_foreign_key("fk_blockchain_tx_raw_record", "raw_source_records", ["raw_record_id"], ["id"])
        batch.create_foreign_key("fk_blockchain_tx_import_run", "import_runs", ["import_run_id"], ["id"])
        batch.create_foreign_key("fk_blockchain_tx_reviewed_by", "users", ["reviewed_by_user_id"], ["id"])
        batch.create_index("ix_blockchain_transactions_import_run_id", ["import_run_id"])


def downgrade() -> None:
    with op.batch_alter_table("blockchain_transactions") as batch:
        batch.drop_index("ix_blockchain_transactions_import_run_id")
        batch.drop_constraint("fk_blockchain_tx_reviewed_by", type_="foreignkey")
        batch.drop_constraint("fk_blockchain_tx_import_run", type_="foreignkey")
        batch.drop_constraint("fk_blockchain_tx_raw_record", type_="foreignkey")
        for column in ("review_note", "reviewed_at", "reviewed_by_user_id", "import_run_id",
                       "raw_record_id", "source_event_id"):
            batch.drop_column(column)
    with op.batch_alter_table("blockchain_wallets") as batch:
        batch.drop_column("sync_cursors")
    op.drop_table("raw_source_records")
    op.drop_table("import_runs")
