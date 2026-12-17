from fastapi import FastAPI

from app import audit as _audit  # noqa: F401  (registers append-only guards)
from app.api.routes.audit import router as audit_router
from app.api.routes.auth import router as auth_router
from app.api.routes.health import router as health_router
from app.api.routes.organizations import router as organizations_router
from app.api.routes.periods import router as periods_router
from app.api.routes.ledger import router as ledger_router
from app.api.routes.blockchain import router as blockchain_router
from app.api.routes.exchange import router as exchange_router
from app.api.routes.legacy import router as legacy_router
from app.api.routes.pricing import router as pricing_router

app = FastAPI(title="Crypto SubLedger API", version="0.5.0", description="Auditable crypto accounting subledger and tax platform API.")
app.include_router(health_router)
app.include_router(auth_router)
app.include_router(organizations_router)
app.include_router(ledger_router)
app.include_router(blockchain_router)
app.include_router(exchange_router)
app.include_router(legacy_router)
app.include_router(pricing_router)
app.include_router(periods_router)
app.include_router(audit_router)

@app.get("/", tags=["meta"])
def root() -> dict[str, str]:
    return {"name": "Crypto SubLedger API", "version": "0.5.0", "status": "period-close-audit"}
