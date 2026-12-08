"""Shared WebSocket plumbing: tolerant subprotocol acceptance and the dead-connection sweep, used by both the notification and tracking hubs."""

import logging
from collections.abc import Awaitable, Callable, Iterable
from typing import TypeVar

from fastapi import WebSocket

logger = logging.getLogger(__name__)
Connection = TypeVar("Connection")


def offered_subprotocols(websocket: WebSocket) -> set[str]:
    """The subprotocols the client offered, normalised to lower case."""
    return {
        part.strip().lower()
        for part in websocket.headers.get("sec-websocket-protocol", "").split(",")
        if part.strip()
    }


async def accept_connection(
    websocket: WebSocket, subprotocol: str | None = None
) -> None:
    """Echo subprotocol only when the client offered it; Starlette rejects otherwise, which broke Flutter clients."""
    if subprotocol and subprotocol.lower() in offered_subprotocols(websocket):
        await websocket.accept(subprotocol=subprotocol)
    else:
        await websocket.accept()


async def fan_out(
    entries: Iterable[Connection], send: Callable[[Connection], Awaitable[None]]
) -> list[Connection]:
    """Return entries whose send raised, so the caller drops dead connections without aborting the broadcast."""
    failed: list[Connection] = []
    for entry in entries:
        try:
            await send(entry)
        except Exception:
            logger.debug("WebSocket delivery failed", exc_info=True)
            failed.append(entry)
    return failed
