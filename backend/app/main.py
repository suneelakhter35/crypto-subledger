from fastapi import FastAPI
from app.api.routes.health import router as health_router
from app.api.routes.ledger import router as ledger_router
from app.api.routes.blockchain import router as blockchain_router

app = FastAPI(title="Crypto SubLedger API", version="0.3.0", description="Auditable crypto accounting subledger and tax platform API.")
app.include_router(health_router)
app.include_router(ledger_router)
app.include_router(blockchain_router)

@app.get("/", tags=["meta"])
def root() -> dict[str, str]:
    return {"name": "Crypto SubLedger API", "version": "0.3.0", "status": "blockchain-ingestion"}
