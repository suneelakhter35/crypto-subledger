"""Injectable Binance client factory so tests can replace the HTTP transport."""
from collections.abc import Callable

from fastapi import Depends

from app.pricing.binance import BinanceClient, BinanceSettings


def get_binance_settings() -> BinanceSettings:
    return BinanceSettings.from_env()


def get_binance_client_factory(
    settings: BinanceSettings = Depends(get_binance_settings),
) -> Callable[[], BinanceClient]:
    return lambda: BinanceClient(settings)
