from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.audit import record
from app.auth.dependencies import ROLE_RANK, CurrentUser, OrgAdmin, OrgViewer
from app.db import get_db
from app.models import Organization, OrganizationMembership, User
from app.schemas import (
    MembershipCreate, MembershipRead, MembershipUpdate, OrganizationCreate,
    OrganizationMembershipSummary, OrganizationRead,
)

router = APIRouter(prefix="/organizations", tags=["organizations"])
DB = Annotated[Session, Depends(get_db)]


def _membership_read(m: OrganizationMembership) -> MembershipRead:
    return MembershipRead(
        id=m.id, organization_id=m.organization_id, user_id=m.user_id, role=m.role, email=m.user.email
    )


@router.post("", response_model=OrganizationRead, status_code=status.HTTP_201_CREATED)
def create_organization(payload: OrganizationCreate, user: CurrentUser, db: DB):
    organization = Organization(name=payload.name, functional_currency=payload.functional_currency)
    db.add(organization)
    db.flush()
    db.add(OrganizationMembership(organization_id=organization.id, user_id=user.id, role="owner"))
    record(
        db, organization_id=organization.id, actor_user_id=user.id,
        action="organization.created", entity_type="organization", entity_id=organization.id,
        details=payload.model_dump(),
    )
    db.commit()
    db.refresh(organization)
    return organization


@router.get("", response_model=list[OrganizationMembershipSummary])
def list_my_organizations(user: CurrentUser, db: DB):
    rows = db.execute(
        select(Organization, OrganizationMembership.role)
        .join(OrganizationMembership, OrganizationMembership.organization_id == Organization.id)
        .where(OrganizationMembership.user_id == user.id)
        .order_by(Organization.name)
    ).all()
    return [
        OrganizationMembershipSummary(
            id=o.id, name=o.name, functional_currency=o.functional_currency, role=role
        )
        for o, role in rows
    ]


@router.get("/{organization_id}", response_model=OrganizationMembershipSummary)
def get_organization(access: OrgViewer, db: DB):
    o = db.get(Organization, access.organization_id)
    return OrganizationMembershipSummary(
        id=o.id, name=o.name, functional_currency=o.functional_currency, role=access.role
    )


@router.get("/{organization_id}/members", response_model=list[MembershipRead])
def list_members(access: OrgViewer, db: DB):
    members = db.scalars(
        select(OrganizationMembership)
        .where(OrganizationMembership.organization_id == access.organization_id)
        .order_by(OrganizationMembership.created_at)
    ).all()
    return [_membership_read(m) for m in members]


def _check_can_assign(actor_role: str, role: str) -> None:
    if ROLE_RANK[role] > ROLE_RANK[actor_role]:
        raise HTTPException(status_code=403, detail="Cannot grant a role higher than your own")


def _get_member(db: Session, organization_id: str, membership_id: str) -> OrganizationMembership:
    m = db.scalar(
        select(OrganizationMembership).where(
            OrganizationMembership.id == membership_id,
            OrganizationMembership.organization_id == organization_id,
        )
    )
    if m is None:
        raise HTTPException(status_code=404, detail="Member not found")
    return m


def _ensure_other_owner(db: Session, organization_id: str, member: OrganizationMembership) -> None:
    if member.role != "owner":
        return
    owners = db.scalar(
        select(func.count()).select_from(OrganizationMembership).where(
            OrganizationMembership.organization_id == organization_id,
            OrganizationMembership.role == "owner",
        )
    )
    if owners <= 1:
        raise HTTPException(status_code=409, detail="An organization must keep at least one owner")


@router.post("/{organization_id}/members", response_model=MembershipRead, status_code=201)
def add_member(payload: MembershipCreate, access: OrgAdmin, db: DB):
    _check_can_assign(access.role, payload.role)
    user = db.scalar(select(User).where(User.email == payload.email, User.is_active.is_(True)))
    if user is None:
        raise HTTPException(status_code=404, detail="No active user with this email; ask them to register first")
    exists = db.scalar(
        select(OrganizationMembership.id).where(
            OrganizationMembership.organization_id == access.organization_id,
            OrganizationMembership.user_id == user.id,
        )
    )
    if exists:
        raise HTTPException(status_code=409, detail="User is already a member")
    m = OrganizationMembership(organization_id=access.organization_id, user_id=user.id, role=payload.role)
    db.add(m)
    db.flush()
    record(
        db, organization_id=access.organization_id, actor_user_id=access.user.id,
        action="member.added", entity_type="membership", entity_id=m.id,
        details={"user_id": user.id, "email": user.email, "role": payload.role},
    )
    db.commit()
    db.refresh(m)
    return _membership_read(m)


@router.patch("/{organization_id}/members/{membership_id}", response_model=MembershipRead)
def update_member(membership_id: str, payload: MembershipUpdate, access: OrgAdmin, db: DB):
    m = _get_member(db, access.organization_id, membership_id)
    _check_can_assign(access.role, m.role)
    _check_can_assign(access.role, payload.role)
    if payload.role != "owner":
        _ensure_other_owner(db, access.organization_id, m)
    previous_role = m.role
    m.role = payload.role
    record(
        db, organization_id=access.organization_id, actor_user_id=access.user.id,
        action="member.role_changed", entity_type="membership", entity_id=m.id,
        details={"user_id": m.user_id, "from": previous_role, "to": payload.role},
    )
    db.commit()
    db.refresh(m)
    return _membership_read(m)


@router.delete("/{organization_id}/members/{membership_id}", status_code=204)
def remove_member(membership_id: str, access: OrgAdmin, db: DB):
    m = _get_member(db, access.organization_id, membership_id)
    _check_can_assign(access.role, m.role)
    _ensure_other_owner(db, access.organization_id, m)
    record(
        db, organization_id=access.organization_id, actor_user_id=access.user.id,
        action="member.removed", entity_type="membership", entity_id=m.id,
        details={"user_id": m.user_id, "email": m.user.email, "role": m.role},
    )
    db.delete(m)
    db.commit()
