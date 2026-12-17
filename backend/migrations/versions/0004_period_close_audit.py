"""Add journal entry dates, accounting periods, and the append-only audit log.

Existing journal entries get entry_date = the date of created_at.
"""
from alembic import op
import sqlalchemy as sa


revision = "0004_period_close_audit"
down_revision = "0003_auth_tenant_isolation"
branch_labels = None
depends_on = None

# Copied from app.models at the time of this revision; do not import them.
AUDIT_SQLITE_TRIGGERS = [
    "CREATE TRIGGER audit_events_no_update BEFORE UPDATE ON audit_events "
    "BEGIN SELECT RAISE(ABORT, 'audit_events is append-only'); END",
    "CREATE TRIGGER audit_events_no_delete BEFORE DELETE ON audit_events "
    "BEGIN SELECT RAISE(ABORT, 'audit_events is append-only'); END",
]
AUDIT_POSTGRES_TRIGGERS = [
    "CREATE OR REPLACE FUNCTION audit_events_append_only() RETURNS trigger AS $$ "
    "BEGIN RAISE EXCEPTION 'audit_events is append-only'; END; $$ LANGUAGE plpgsql",
    "CREATE TRIGGER audit_events_no_change BEFORE UPDATE OR DELETE ON audit_events "
    "FOR EACH ROW EXECUTE FUNCTION audit_events_append_only()",
    "CREATE TRIGGER audit_events_no_truncate BEFORE TRUNCATE ON audit_events "
    "FOR EACH STATEMENT EXECUTE FUNCTION audit_events_append_only()",
]


def upgrade() -> None:
    dialect = op.get_bind().dialect.name

    op.add_column("journal_entries", sa.Column("entry_date", sa.Date(), nullable=True))
    if dialect == "sqlite":
        op.execute("UPDATE journal_entries SET entry_date = date(created_at)")
    else:
        op.execute("UPDATE journal_entries SET entry_date = CAST(created_at AT TIME ZONE 'UTC' AS DATE)")
    with op.batch_alter_table("journal_entries") as batch:
        batch.alter_column("entry_date", existing_type=sa.Date(), nullable=False)
    op.create_index("ix_journal_entries_entry_date", "journal_entries", ["entry_date"])

    op.create_table(
        "accounting_periods",
        sa.Column("id", sa.String(36), primary_key=True),
        sa.Column("organization_id", sa.String(36), sa.ForeignKey("organizations.id"), nullable=False),
        sa.Column("name", sa.String(80), nullable=False),
        sa.Column("start_date", sa.Date(), nullable=False),
        sa.Column("end_date", sa.Date(), nullable=False),
        sa.Column("status", sa.String(8), nullable=False),
        sa.Column("closed_at", sa.DateTime(timezone=True)),
        sa.Column("closed_by_user_id", sa.String(36), sa.ForeignKey("users.id")),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.CheckConstraint("start_date <= end_date", name="ck_period_dates"),
        sa.CheckConstraint("status IN ('open', 'closed')", name="ck_period_status"),
    )
    op.create_index("ix_accounting_periods_organization_id", "accounting_periods", ["organization_id"])
    op.create_index(
        "ix_period_org_dates", "accounting_periods", ["organization_id", "start_date", "end_date"]
    )

    op.create_table(
        "audit_events",
        sa.Column("id", sa.String(36), primary_key=True),
        sa.Column("organization_id", sa.String(36), sa.ForeignKey("organizations.id"), nullable=False),
        sa.Column("actor_user_id", sa.String(36), sa.ForeignKey("users.id")),
        sa.Column("action", sa.String(64), nullable=False),
        sa.Column("entity_type", sa.String(40), nullable=False),
        sa.Column("entity_id", sa.String(64), nullable=False),
        sa.Column("details", sa.JSON(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
    )
    op.create_index("ix_audit_org_created", "audit_events", ["organization_id", "created_at"])
    op.create_index("ix_audit_entity", "audit_events", ["organization_id", "entity_type", "entity_id"])

    triggers = {"sqlite": AUDIT_SQLITE_TRIGGERS, "postgresql": AUDIT_POSTGRES_TRIGGERS}
    for statement in triggers.get(dialect, []):
        op.execute(statement)


def downgrade() -> None:
    dialect = op.get_bind().dialect.name
    op.drop_table("audit_events")  # drops its triggers too
    if dialect == "postgresql":
        op.execute("DROP FUNCTION IF EXISTS audit_events_append_only()")
    op.drop_table("accounting_periods")
    op.drop_index("ix_journal_entries_entry_date", table_name="journal_entries")
    with op.batch_alter_table("journal_entries") as batch:
        batch.drop_column("entry_date")
