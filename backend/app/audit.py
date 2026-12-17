"""Audit trail helpers. Call `record` before the commit that makes the change, so the
change and its audit event succeed or fail together."""
from datetime import date, datetime
from decimal import Decimal

from sqlalchemy import event
from sqlalchemy.orm import ORMExecuteState, Session

from app.models import AuditEvent


def _jsonable(value):
    if isinstance(value, dict):
        return {k: _jsonable(v) for k, v in value.items()}
    if isinstance(value, (list, tuple)):
        return [_jsonable(v) for v in value]
    if isinstance(value, (Decimal, date, datetime)):
        return str(value) if isinstance(value, Decimal) else value.isoformat()
    return value


def record(
    db: Session,
    *,
    organization_id: str,
    actor_user_id: str | None,
    action: str,
    entity_type: str,
    entity_id: str,
    details: dict | None = None,
) -> AuditEvent:
    audit_event = AuditEvent(
        organization_id=organization_id,
        actor_user_id=actor_user_id,
        action=action,
        entity_type=entity_type,
        entity_id=entity_id,
        details=_jsonable(details or {}),
    )
    db.add(audit_event)
    return audit_event


class AuditImmutableError(RuntimeError):
    pass


@event.listens_for(Session, "before_flush")
def _block_audit_changes(session: Session, flush_context, instances) -> None:
    for obj in list(session.deleted) + [o for o in session.dirty if session.is_modified(o)]:
        if isinstance(obj, AuditEvent):
            raise AuditImmutableError("Audit events are append-only")


@event.listens_for(Session, "do_orm_execute")
def _block_bulk_audit_changes(state: ORMExecuteState) -> None:
    if (state.is_update or state.is_delete) and any(
        m.class_ is AuditEvent for m in state.all_mappers
    ):
        raise AuditImmutableError("Audit events are append-only")
