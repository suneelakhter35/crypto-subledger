"""Classification and review of imported events, shared by blockchain and exchange events."""
from datetime import datetime, timezone

from fastapi import HTTPException
from sqlalchemy.orm import Session

from app.audit import record as record_audit
from app.schemas import EventReviewUpdate


def apply_review(
    db: Session, event, payload: EventReviewUpdate, *, organization_id: str, actor_user_id: str, entity_type: str
) -> None:
    """Apply a review change to `event` and audit it. Does not commit."""
    before = {"classification": event.classification, "review_status": event.review_status,
              "review_note": event.review_note}
    changes = payload.model_dump(exclude_none=True)
    classification = changes.get("classification", event.classification)
    review_status = changes.get("review_status", event.review_status)
    if review_status == "reviewed" and classification == "needs_review":
        raise HTTPException(status_code=422, detail="Classify the event before marking it reviewed")
    for key, value in changes.items():
        setattr(event, key, value)
    reviewed = review_status == "reviewed"
    event.reviewed_by_user_id = actor_user_id if reviewed else None
    event.reviewed_at = datetime.now(timezone.utc) if reviewed else None
    record_audit(
        db, organization_id=organization_id, actor_user_id=actor_user_id,
        action=f"{entity_type}.reviewed", entity_type=entity_type, entity_id=event.id,
        details={"before": before, "changes": changes},
    )
