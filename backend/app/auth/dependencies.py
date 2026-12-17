"""Request authentication and organization-scoped authorization."""
from dataclasses import dataclass
from datetime import datetime, timezone
from typing import Annotated

from fastapi import Depends, HTTPException, Path, status
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.auth.security import as_utc, hash_token
from app.db import get_db
from app.models import ApiToken, OrganizationMembership, User

ROLE_RANK = {"viewer": 0, "accountant": 1, "admin": 2, "owner": 3}

_bearer = HTTPBearer(auto_error=False)


def _unauthorized() -> HTTPException:
    return HTTPException(
        status_code=status.HTTP_401_UNAUTHORIZED,
        detail="Not authenticated",
        headers={"WWW-Authenticate": "Bearer"},
    )


def get_current_token(
    credentials: Annotated[HTTPAuthorizationCredentials | None, Depends(_bearer)],
    db: Annotated[Session, Depends(get_db)],
) -> ApiToken:
    if credentials is None or credentials.scheme.lower() != "bearer":
        raise _unauthorized()
    token = db.scalar(select(ApiToken).where(ApiToken.token_hash == hash_token(credentials.credentials)))
    if (
        token is None
        or token.revoked_at is not None
        or as_utc(token.expires_at) <= datetime.now(timezone.utc)
        or not token.user.is_active
    ):
        raise _unauthorized()
    return token


def get_current_user(token: Annotated[ApiToken, Depends(get_current_token)]) -> User:
    return token.user


CurrentUser = Annotated[User, Depends(get_current_user)]


@dataclass(frozen=True)
class OrgAccess:
    organization_id: str
    user: User
    role: str


def require_role(minimum: str):
    """Dependency factory: caller must belong to the path organization with at least `minimum`.

    Non-members get 404, the same response as a missing organization, so organization
    IDs cannot be probed across tenants.
    """
    min_rank = ROLE_RANK[minimum]

    def dependency(
        organization_id: Annotated[str, Path()],
        user: CurrentUser,
        db: Annotated[Session, Depends(get_db)],
    ) -> OrgAccess:
        membership = db.scalar(
            select(OrganizationMembership).where(
                OrganizationMembership.organization_id == organization_id,
                OrganizationMembership.user_id == user.id,
            )
        )
        if membership is None:
            raise HTTPException(status_code=404, detail="Organization not found")
        if ROLE_RANK[membership.role] < min_rank:
            raise HTTPException(status_code=403, detail=f"Requires {minimum} role or higher")
        return OrgAccess(organization_id=organization_id, user=user, role=membership.role)

    return dependency


OrgViewer = Annotated[OrgAccess, Depends(require_role("viewer"))]
OrgAccountant = Annotated[OrgAccess, Depends(require_role("accountant"))]
OrgAdmin = Annotated[OrgAccess, Depends(require_role("admin"))]
