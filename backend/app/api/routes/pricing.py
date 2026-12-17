from collections import defaultdict
from collections.abc import Callable
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, HTTPException, Query, Response, status
from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.accounting.service import get_organization
from app.audit import record as record_audit
from app.auth.dependencies import OrgAccountant, OrgViewer
from app.db import get_db
from app.models import BlockchainTransaction, EventValuation, ExchangeEvent, PriceMapping, new_id
from app.pricing.binance import BinanceClient
from app.pricing.deps import get_binance_client_factory
from app.pricing.service import (
    SUPPORTED_CURRENCIES, PricingError, add_mappings, apna_mappings, clear_valuation, fetch_missing_prices,
    live_prices, normalize_asset_key, normalize_market_symbol, set_manual_valuation, unpriced_candidates,
    valuations_for,
)
from app.schemas import (
    ApnaMappingResult, EventValuationRead, FetchPricesResult, LivePricesResult, ManualValuation,
    PriceMappingCreate, PriceMappingRead, PricingStatus,
)

router = APIRouter(prefix="/organizations/{organization_id}", tags=["pricing"])
DB = Annotated[Session, Depends(get_db)]
ClientFactory = Annotated[Callable[[], BinanceClient], Depends(get_binance_client_factory)]
EventKind = Literal["blockchain", "exchange"]


def _currency(db: Session, organization_id: str):
    organization = get_organization(db, organization_id)
    return organization, organization.functional_currency


@router.get("/pricing/status", response_model=PricingStatus)
def pricing_status(organization_id: str, _: OrgViewer, db: DB):
    organization, currency = _currency(db, organization_id)
    groups: dict[str, dict] = {}
    candidates = unpriced_candidates(db, organization_id, currency)
    for c in candidates:
        g = groups.setdefault(c.asset_key, {"asset": c.label, "asset_key": c.asset_key, "events": 0,
                                            "first_date": c.day, "last_date": c.day})
        g["events"] += 1
        g["first_date"] = min(g["first_date"], c.day)
        g["last_date"] = max(g["last_date"], c.day)
    valued = defaultdict(int)
    for method, count in db.execute(select(EventValuation.method, func.count()).where(
        EventValuation.organization_id == organization_id, EventValuation.currency == currency,
    ).group_by(EventValuation.method)):
        valued[method] = count
    return {
        "currency": currency, "supported": currency in SUPPORTED_CURRENCIES,
        "supported_currencies": list(SUPPORTED_CURRENCIES), "unpriced_events": len(candidates),
        "unpriced_assets": sorted(groups.values(), key=lambda g: (-g["events"], g["asset"]))[:100],
        "valued": dict(valued),
    }


@router.post("/pricing/fetch-missing", response_model=FetchPricesResult)
def fetch_missing(
    organization_id: str, access: OrgAccountant, db: DB, client_factory: ClientFactory,
    max_assets: int = Query(default=20, ge=1, le=100),
):
    """Value unpriced events from Binance daily closes. Call again while assets_remaining > 0."""
    organization, _ = _currency(db, organization_id)
    client = client_factory()
    try:
        summary = fetch_missing_prices(db, organization, client, access.user.id, max_assets=max_assets)
    except PricingError as exc:
        db.rollback()
        raise HTTPException(status_code=422, detail=str(exc))
    finally:
        client.close()
    try:
        db.commit()
    except IntegrityError:
        db.rollback()
        raise HTTPException(status_code=409, detail="Prices were being fetched at the same time. Retry.")
    return summary


@router.get("/pricing/live", response_model=LivePricesResult)
def live(
    organization_id: str, _: OrgViewer, db: DB, client_factory: ClientFactory,
    assets: str | None = Query(default=None, max_length=1000, description="Comma-separated tickers"),
):
    """Current Binance prices, not stored. Defaults to the tickers seen in this organization."""
    organization, _currency_code = _currency(db, organization_id)
    if assets:
        wanted = [a.strip() for a in assets.split(",") if a.strip()][:50]
    else:
        tickers = set(db.scalars(select(ExchangeEvent.asset).where(
            ExchangeEvent.organization_id == organization_id).distinct()))
        tickers |= set(db.scalars(select(BlockchainTransaction.asset_symbol).where(
            BlockchainTransaction.organization_id == organization_id,
            BlockchainTransaction.asset_contract.is_(None)).distinct()))
        wanted = sorted(tickers)[:50]
    client = client_factory()
    try:
        return live_prices(db, organization, client, wanted)
    except PricingError as exc:
        raise HTTPException(status_code=422, detail=str(exc))
    finally:
        client.close()


# --- mappings -----------------------------------------------------------------------------------

@router.get("/pricing/mappings", response_model=list[PriceMappingRead])
def list_mappings(organization_id: str, _: OrgViewer, db: DB):
    return db.scalars(select(PriceMapping).where(PriceMapping.organization_id == organization_id)
                      .order_by(PriceMapping.asset)).all()


@router.post("/pricing/mappings", response_model=PriceMappingRead, status_code=status.HTTP_201_CREATED)
def create_mapping(organization_id: str, payload: PriceMappingCreate, access: OrgAccountant, db: DB):
    try:
        asset, symbol = normalize_asset_key(payload.asset), normalize_market_symbol(payload.market_symbol)
    except PricingError as exc:
        raise HTTPException(status_code=422, detail=str(exc))
    mapping = PriceMapping(id=new_id(), organization_id=organization_id, asset=asset, market_symbol=symbol,
                           created_by_user_id=access.user.id)
    db.add(mapping)
    record_audit(db, organization_id=organization_id, actor_user_id=access.user.id,
                 action="price_mapping.created", entity_type="price_mapping", entity_id=mapping.id,
                 details={"asset": asset, "market_symbol": symbol})
    try:
        db.commit()
    except IntegrityError:
        db.rollback()
        raise HTTPException(status_code=409, detail=f"{asset} already has a mapping. Delete it first to change it.")
    db.refresh(mapping)
    return mapping


@router.delete("/pricing/mappings/{mapping_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_mapping(organization_id: str, mapping_id: str, access: OrgAccountant, db: DB):
    mapping = db.scalar(select(PriceMapping).where(PriceMapping.id == mapping_id,
                                                   PriceMapping.organization_id == organization_id))
    if mapping is None:
        raise HTTPException(status_code=404, detail="Mapping not found")
    record_audit(db, organization_id=organization_id, actor_user_id=access.user.id,
                 action="price_mapping.deleted", entity_type="price_mapping", entity_id=mapping.id,
                 details={"asset": mapping.asset, "market_symbol": mapping.market_symbol})
    db.delete(mapping)
    db.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.post("/pricing/mappings/from-apna", response_model=ApnaMappingResult)
def mappings_from_apna(organization_id: str, access: OrgAccountant, db: DB):
    """Create the Binance symbol mappings kept from imported Apna SubLedger settings."""
    found = apna_mappings(db, organization_id)
    created, problems = add_mappings(db, organization_id, found, access.user.id)
    for mapping in created:
        record_audit(db, organization_id=organization_id, actor_user_id=access.user.id,
                     action="price_mapping.created", entity_type="price_mapping", entity_id=mapping.id,
                     details={"asset": mapping.asset, "market_symbol": mapping.market_symbol,
                              "source": "apna_backup"})
    db.commit()
    for mapping in created:
        db.refresh(mapping)
    return {"found": len(found), "created": created, "problems": problems}


# --- valuations ---------------------------------------------------------------------------------

def _event(db: Session, organization_id: str, kind: str, event_id: str):
    model = BlockchainTransaction if kind == "blockchain" else ExchangeEvent
    event = db.scalar(select(model).where(model.id == event_id, model.organization_id == organization_id))
    if event is None:
        raise HTTPException(status_code=404, detail="Event not found in this organization")
    return event


@router.put("/valuations/{kind}/{event_id}", response_model=EventValuationRead)
def set_valuation(organization_id: str, kind: EventKind, event_id: str, payload: ManualValuation,
                  access: OrgAccountant, db: DB):
    """Set the unit price of an event by hand, in the organization's currency."""
    _, currency = _currency(db, organization_id)
    event = _event(db, organization_id, kind, event_id)
    set_manual_valuation(db, organization_id, currency, kind, event_id, payload.unit_price, payload.note,
                         access.user.id)
    try:
        db.commit()
    except IntegrityError:
        db.rollback()
        raise HTTPException(status_code=409, detail="This event was valued at the same time. Retry.")
    return valuations_for(db, organization_id, currency, kind, [event])[event.id]


@router.delete("/valuations/{kind}/{event_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_valuation(organization_id: str, kind: EventKind, event_id: str, access: OrgAccountant, db: DB):
    """Remove a fetched or manual valuation so the event can be priced again."""
    _, currency = _currency(db, organization_id)
    _event(db, organization_id, kind, event_id)
    if not clear_valuation(db, organization_id, currency, kind, event_id, access.user.id):
        raise HTTPException(status_code=404, detail="This event has no stored valuation")
    db.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)
