"""Market prices (shared cache of closed daily candles), per-organization price mappings,
and event valuations in the organization's currency."""
from alembic import op
import sqlalchemy as sa

revision = "0008_pricing"
down_revision = "0007_apna_backup_import"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "market_prices",
        sa.Column("id", sa.String(36), primary_key=True),
        sa.Column("source", sa.String(16), nullable=False),
        sa.Column("symbol", sa.String(32), nullable=False),
        sa.Column("kind", sa.String(16), nullable=False),
        sa.Column("price_date", sa.Date(), nullable=False),
        sa.Column("price", sa.Numeric(38, 18), nullable=False),
        sa.Column("fetched_at", sa.DateTime(timezone=True), nullable=False),
        sa.UniqueConstraint("source", "symbol", "kind", "price_date", name="uq_market_price"),
        sa.CheckConstraint("price > 0", name="ck_market_price_positive"),
    )
    op.create_table(
        "price_mappings",
        sa.Column("id", sa.String(36), primary_key=True),
        sa.Column("organization_id", sa.String(36), sa.ForeignKey("organizations.id"), nullable=False),
        sa.Column("asset", sa.String(120), nullable=False),
        sa.Column("market_symbol", sa.String(20), nullable=False),
        sa.Column("created_by_user_id", sa.String(36), sa.ForeignKey("users.id")),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.UniqueConstraint("organization_id", "asset", name="uq_price_mapping_asset"),
    )
    op.create_index("ix_price_mappings_organization_id", "price_mappings", ["organization_id"])
    op.create_table(
        "event_valuations",
        sa.Column("id", sa.String(36), primary_key=True),
        sa.Column("organization_id", sa.String(36), sa.ForeignKey("organizations.id"), nullable=False),
        sa.Column("event_kind", sa.String(16), nullable=False),
        sa.Column("event_id", sa.String(36), nullable=False),
        sa.Column("currency", sa.String(3), nullable=False),
        sa.Column("unit_price", sa.Numeric(38, 18), nullable=False),
        sa.Column("method", sa.String(8), nullable=False),
        sa.Column("source_detail", sa.String(300), nullable=False),
        sa.Column("price_date", sa.Date()),
        sa.Column("note", sa.String(500)),
        sa.Column("valued_by_user_id", sa.String(36), sa.ForeignKey("users.id")),
        sa.Column("valued_at", sa.DateTime(timezone=True), nullable=False),
        sa.UniqueConstraint("event_kind", "event_id", "currency", name="uq_event_valuation"),
        sa.CheckConstraint("event_kind IN ('blockchain', 'exchange')", name="ck_valuation_event_kind"),
        sa.CheckConstraint("method IN ('market', 'manual')", name="ck_valuation_method"),
        sa.CheckConstraint("unit_price >= 0", name="ck_valuation_price_nonnegative"),
    )
    op.create_index("ix_event_valuations_org_kind", "event_valuations", ["organization_id", "event_kind"])


def downgrade() -> None:
    op.drop_index("ix_event_valuations_org_kind", table_name="event_valuations")
    op.drop_table("event_valuations")
    op.drop_index("ix_price_mappings_organization_id", table_name="price_mappings")
    op.drop_table("price_mappings")
    op.drop_table("market_prices")
