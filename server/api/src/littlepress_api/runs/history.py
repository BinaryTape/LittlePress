"""The hourly sweep that keeps the run store bounded while the service is idle.

A new run applies the bound itself (`GenerationStore.evict_finished_runs`); this sweep makes a
finished run go once it is past `FINISHED_RUN_TTL` even when no new run arrives
(docs/architecture/generation-history.md).
"""

from __future__ import annotations

import asyncio
import logging
from collections.abc import Awaitable, Callable

logger = logging.getLogger(__name__)

PURGE_INTERVAL_SECONDS = 3600


async def purge_loop(
    evict: Callable[[], Awaitable[int]],
    stop: asyncio.Event,
    *,
    interval: float = PURGE_INTERVAL_SECONDS,
) -> None:
    """Run `evict` now and then every `interval` seconds until `stop` is set.

    A failed sweep is logged and retried at the next interval; it never stops the service.
    """
    while not stop.is_set():
        try:
            evicted = await evict()
            if evicted:
                logger.info("Evicted %d finished runs from the run store.", evicted)
        except Exception as exc:  # noqa: BLE001 - logged, then the loop carries on
            logger.warning("Run store sweep failed: %s", type(exc).__name__)
        try:
            await asyncio.wait_for(stop.wait(), timeout=interval)
        except TimeoutError:
            continue
