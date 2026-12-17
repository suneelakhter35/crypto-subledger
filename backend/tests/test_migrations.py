"""Runs the real Alembic migrations against MIGRATION_TEST_DATABASE_URL.

Skipped unless that variable is set. Point it at an empty database used only for this
test (not the TEST_DATABASE_URL one): it migrates up and down from scratch.
"""
import os
from datetime import date, datetime, timezone
from pathlib import Path

import pytest
from alembic import command
from alembic.autogenerate import compare_metadata
from alembic.config import Config
from alembic.migration import MigrationContext
from sqlalchemy import create_engine, inspect, text

from app import models  # noqa: F401
from app.db import Base

URL = os.getenv("MIGRATION_TEST_DATABASE_URL")
BACKEND = Path(__file__).resolve().parents[1]

pytestmark = pytest.mark.skipif(not URL, reason="MIGRATION_TEST_DATABASE_URL not set")


@pytest.fixture()
def alembic_cfg(monkeypatch):
    monkeypatch.setenv("DATABASE_URL", URL)  # migrations/env.py reads this
    cfg = Config(str(BACKEND / "alembic.ini"))
    cfg.set_main_option("script_location", str(BACKEND / "migrations"))
    return cfg


@pytest.fixture()
def engine():
    eng = create_engine(URL)
    yield eng
    eng.dispose()


def test_migrations_upgrade_backfill_triggers_and_downgrade(alembic_cfg, engine):
    postgres = engine.dialect.name == "postgresql"
    command.downgrade(alembic_cfg, "base")
    command.upgrade(alembic_cfg, "0003_auth_tenant_isolation")

    if postgres:
        # A UTC+14 session timezone: a naive cast of 23:30 UTC would give the next day.
        with engine.begin() as conn:
            conn.execute(text(f'ALTER DATABASE "{engine.url.database}" SET timezone TO \'<+14>-14\''))
        engine.dispose()

    created = datetime(2024, 3, 5, 23, 30, tzinfo=timezone.utc)
    with engine.begin() as conn:
        conn.execute(text(
            "INSERT INTO organizations (id, name, functional_currency, created_at) "
            "VALUES ('org-1', 'Old books', 'USD', :ts)"), {"ts": created})
        conn.execute(text(
            "INSERT INTO journal_entries (id, organization_id, entry_number, description, "
            "source_ref, status, created_at) "
            "VALUES ('je-1', 'org-1', 'JE-1', 'Legacy', 'legacy:1', 'posted', :ts)"), {"ts": created})

    try:
        command.upgrade(alembic_cfg, "head")
        with engine.connect() as conn:
            entry_date = conn.execute(text("SELECT entry_date FROM journal_entries")).scalar_one()
        assert entry_date in (date(2024, 3, 5), "2024-03-05")

        with engine.begin() as conn:
            conn.execute(text(
                "INSERT INTO audit_events (id, organization_id, action, entity_type, entity_id, "
                "details, created_at) VALUES ('a-1', 'org-1', 'x', 'y', 'z', '{}', :ts)"),
                {"ts": created})
        blocked = ["UPDATE audit_events SET action = 'tampered'", "DELETE FROM audit_events"]
        if postgres:
            blocked.append("TRUNCATE audit_events")
        for statement in blocked:
            with pytest.raises(Exception, match="append-only"):
                with engine.begin() as conn:
                    conn.execute(text(statement))
        with engine.connect() as conn:
            assert conn.execute(text("SELECT action FROM audit_events")).scalar_one() == "x"
    finally:
        if postgres:
            with engine.begin() as conn:
                conn.execute(text(f'ALTER DATABASE "{engine.url.database}" RESET timezone'))
            engine.dispose()

    with engine.connect() as conn:
        drift = compare_metadata(MigrationContext.configure(conn, opts={"compare_type": True}), Base.metadata)
    assert drift == [], f"Migrations and models differ: {drift}"

    command.downgrade(alembic_cfg, "base")
    assert set(inspect(engine).get_table_names()) <= {"alembic_version"}
    command.upgrade(alembic_cfg, "head")
    command.downgrade(alembic_cfg, "base")
