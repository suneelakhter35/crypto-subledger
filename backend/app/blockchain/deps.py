"""Injectable factories so tests can replace the database session and HTTP transport."""
from collections.abc import Callable

from fastapi import Depends
from sqlalchemy.orm import Session

from app.blockchain.etherscan import EtherscanClient, EtherscanSettings
from app.db import SessionLocal


def get_session_factory() -> Callable[[], Session]:
    return SessionLocal


def get_etherscan_settings() -> EtherscanSettings:
    return EtherscanSettings.from_env()


def get_etherscan_client_factory(
    settings: EtherscanSettings = Depends(get_etherscan_settings),
) -> Callable[[], EtherscanClient]:
    return lambda: EtherscanClient(settings)
