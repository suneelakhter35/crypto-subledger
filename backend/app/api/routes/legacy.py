from typing import Annotated

from fastapi import APIRouter, Depends, File, HTTPException, UploadFile, status
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.accounting.service import get_organization
from app.auth.dependencies import OrgAdmin
from app.db import get_db
from app.legacy.apna import ApnaBackupError, import_backup
from app.schemas import ApnaImportResult

router = APIRouter(prefix="/organizations/{organization_id}", tags=["legacy import"])
DB = Annotated[Session, Depends(get_db)]
MAX_BACKUP_BYTES = 50 * 1024 * 1024


@router.post("/apna-backup", response_model=ApnaImportResult, status_code=status.HTTP_201_CREATED)
def import_apna_backup(
    organization_id: str,
    access: OrgAdmin,
    db: DB,
    file: Annotated[UploadFile, File(description="apna-subledger-backup.json from Import / Export > Download JSON backup")],
):
    """Import an Apna SubLedger browser backup. The whole file imports, or nothing does."""
    organization = get_organization(db, organization_id)
    content = file.file.read(MAX_BACKUP_BYTES + 1)
    if len(content) > MAX_BACKUP_BYTES:
        raise HTTPException(status_code=413, detail=f"File is larger than {MAX_BACKUP_BYTES // (1024 * 1024)} MB")
    if not content.strip():
        raise HTTPException(status_code=422, detail="The file is empty")
    try:
        run, account = import_backup(db, organization, content, file.filename, access.user.id)
    except ApnaBackupError as exc:
        db.rollback()
        raise HTTPException(status_code=422, detail=str(exc))
    try:
        db.commit()
    except IntegrityError:
        db.rollback()
        raise HTTPException(
            status_code=409,
            detail="Another import or change in this organization conflicted with the backup import. Retry; "
                   "anything already imported is skipped.",
        )
    db.refresh(run)
    db.refresh(account)
    return {"exchange_account": account, "import_run": run}
