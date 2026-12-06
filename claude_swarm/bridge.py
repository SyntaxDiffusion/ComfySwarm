"""Round-trips graph operations to the user's ComfyUI tab."""

from __future__ import annotations

import asyncio
import uuid
from typing import Callable

Send = Callable[[str, dict, "str | None"], None]


class BridgeError(Exception):
    """The browser could not perform an op; the message is written for Claude."""


class BrowserBridge:
    def __init__(self, send: Send, timeout: float = 30.0):
        self._send = send
        self._timeout = timeout
        self._pending: dict[str, asyncio.Future] = {}
        self.client_id: str | None = None

    def attach(self, client_id: str) -> None:
        self.client_id = client_id

    async def call(self, agent: dict, op: str, args: dict) -> dict:
        if not self.client_id:
            raise BridgeError("No ComfyUI tab is connected. Open ComfyUI and the Claude panel, then retry.")
        op_id = uuid.uuid4().hex
        fut = asyncio.get_running_loop().create_future()
        self._pending[op_id] = fut
        self._send("claude.op", {"op_id": op_id, "agent": agent, "op": op, "args": args}, self.client_id)
        try:
            return await asyncio.wait_for(fut, self._timeout)
        except asyncio.TimeoutError:
            raise BridgeError(f"The ComfyUI tab did not answer '{op}' within {self._timeout:g}s.") from None
        finally:
            self._pending.pop(op_id, None)

    def resolve(self, op_id: str, ok: bool, result: dict | None = None, error: str | None = None) -> bool:
        fut = self._pending.get(op_id)
        if fut is None or fut.done():
            return False
        if ok:
            fut.set_result(result if result is not None else {})
        else:
            fut.set_exception(BridgeError(error or "Unknown error in the ComfyUI tab."))
        return True

    def cancel_all(self, reason: str = "Stopped") -> None:
        for fut in list(self._pending.values()):
            if not fut.done():
                fut.set_exception(BridgeError(reason))
        self._pending.clear()
