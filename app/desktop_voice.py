"""One ordered speech exchange per connected desktop, in Fuse's single chat worker."""
from __future__ import annotations

import asyncio
import base64
import secrets
from dataclasses import dataclass, field

from . import accounts, db


def owned_host(uid, alias):
    return db.fetchone(
        "SELECT id, alias FROM user_hosts WHERE user_id=? AND alias=? AND disabled=0", (uid, alias)
    )


def assignment(uid, chat):
    return db.fetchone(
        "SELECT host_id FROM chat_threads WHERE public_id=? AND user_id=? AND archived=0", (chat, uid)
    )


class Offline(Exception):
    pass


@dataclass
class Desktop:
    ws: object
    uid: int
    host_id: int
    alias: str
    model: str
    voice: str
    # Pin both halves of a turn to the exact registration shown on the phone.
    key: str = field(default_factory=lambda: secrets.token_hex(16))
    active: str | None = None
    pending: asyncio.Future | None = None
    closed: bool = False

    def authorized(self):
        host = owned_host(self.uid, self.alias)
        return host and host['id'] == self.host_id and accounts.session_user(self.ws.session)

    def disconnect(self):
        self.closed = True
        if self.pending and not self.pending.done():
            self.pending.set_result(None)

    def receive(self, message):
        if self.pending and not self.pending.done() and message.get('id') == self.active:
            self.pending.set_result(message)

    async def exchange(self, op, **payload):
        if self.closed:
            raise Offline
        self.pending = asyncio.get_running_loop().create_future()
        try:
            async with asyncio.timeout(60):
                await self.ws.send_json({'id': self.active, 'op': op, **payload})
                result = await self.pending
            if not result or result.get('error'):
                raise Offline
            return result
        except (RuntimeError, OSError, TimeoutError) as exc:
            raise Offline from exc
        finally:
            self.pending = None

    async def finish(self, cancel):
        try:
            if cancel and not self.closed:
                await asyncio.wait_for(self.ws.send_json({'id': self.active, 'op': 'cancel'}), 2)
        except (RuntimeError, OSError, TimeoutError):
            self.disconnect()
        finally:
            self.active = None

    async def audio(self, text):
        result = await self.exchange('speak', text=text)
        remaining = 24000 * 2 * 180
        while result.get('done') is not True:
            pcm = result.get('pcm')
            if not isinstance(pcm, str) or not 0 < len(pcm) <= 4_000_000:
                raise Offline
            try:
                size = len(base64.b64decode(pcm, validate=True))
            except ValueError as exc:
                raise Offline from exc
            remaining -= size
            if not size or size % 2 or remaining < 0:
                raise Offline
            yield pcm
            result = await self.exchange('next')


providers: dict[tuple[int, int], Desktop] = {}
