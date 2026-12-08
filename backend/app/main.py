from fastapi import FastAPI
from app.api.routes.health import router as health_router

app = FastAPI(
    title="Crypto SubLedger API",
    version="0.1.0",
    description="Auditable crypto accounting subledger and tax platform API.",
)
app.include_router(health_router)


@app.get("/", tags=["meta"])
def root() -> dict[str, str]:
    return {"name": "Crypto SubLedger API", "version": "0.1.0", "status": "scaffold"}
