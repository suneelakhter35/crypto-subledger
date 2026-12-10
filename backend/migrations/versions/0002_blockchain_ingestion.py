"""Add organization-scoped wallet registry and blockchain event register."""
from alembic import op
import sqlalchemy as sa

revision = "0002_blockchain_ingestion"
down_revision = "0001_initial"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "blockchain_wallets",
        sa.Column("id", sa.String(36), primary_key=True),
        sa.Column("organization_id", sa.String(36), sa.ForeignKey("organizations.id"), nullable=False),
        sa.Column("chain_id", sa.Integer(), nullable=False),
        sa.Column("address", sa.String(128), nullable=False),
        sa.Column("label", sa.String(120)),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.UniqueConstraint("organization_id", "chain_id", "address", name="uq_wallet_org_chain_address"),
    )
    op.create_index("ix_blockchain_wallets_organization_id", "blockchain_wallets", ["organization_id"])
    op.create_table(
        "blockchain_transactions",
        sa.Column("id", sa.String(36), primary_key=True),
        sa.Column("organization_id", sa.String(36), sa.ForeignKey("organizations.id"), nullable=False),
        sa.Column("wallet_id", sa.String(36), sa.ForeignKey("blockchain_wallets.id"), nullable=False),
        sa.Column("event_key", sa.String(220), nullable=False),
        sa.Column("chain_id", sa.Integer(), nullable=False),
        sa.Column("tx_hash", sa.String(80), nullable=False),
        sa.Column("tx_type", sa.String(24), nullable=False),
        sa.Column("log_index", sa.Integer()),
        sa.Column("trace_index", sa.String(128)),
        sa.Column("block_number", sa.Integer(), nullable=False),
        sa.Column("block_timestamp", sa.DateTime(timezone=True), nullable=False),
        sa.Column("from_address", sa.String(128)),
        sa.Column("to_address", sa.String(128)),
        sa.Column("asset_symbol", sa.String(32), nullable=False),
        sa.Column("asset_contract", sa.String(128)),
        sa.Column("amount", sa.Numeric(38, 24), nullable=False),
        sa.Column("fee_amount", sa.Numeric(38, 24)),
        sa.Column("fee_asset", sa.String(32)),
        sa.Column("classification", sa.String(32), nullable=False, server_default="needs_review"),
        sa.Column("review_status", sa.String(24), nullable=False, server_default="unreviewed"),
        sa.Column("source", sa.String(24), nullable=False),
        sa.Column("raw_data", sa.JSON(), nullable=False),
        sa.Column("imported_at", sa.DateTime(timezone=True), nullable=False),
        sa.CheckConstraint("amount >= 0", name="ck_blockchain_amount_nonnegative"),
        sa.UniqueConstraint("wallet_id", "event_key", name="uq_blockchain_wallet_event"),
    )
    op.create_index("ix_blockchain_transactions_organization_id", "blockchain_transactions", ["organization_id"])
    op.create_index("ix_blockchain_transactions_wallet_id", "blockchain_transactions", ["wallet_id"])
    op.create_index("ix_blockchain_transactions_tx_hash", "blockchain_transactions", ["tx_hash"])
    op.create_index("ix_blockchain_org_timestamp", "blockchain_transactions", ["organization_id", "block_timestamp"])


def downgrade() -> None:
    op.drop_table("blockchain_transactions")
    op.drop_table("blockchain_wallets")
