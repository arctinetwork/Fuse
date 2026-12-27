"""Authenticated desktop uplink and same-origin phone speech requests."""
from __future__ import annotations

import asyncio
import base64
import hmac
import json
import re
import secrets
from collections import defaultdict
from contextlib import suppress

from fastapi import APIRouter, HTTPException, Request, WebSocket, WebSocketDisconnect
from fastapi.responses import StreamingResponse

from .. import accounts, desktop_voice as relay, speech
from ..config import settings
from ..host_events import _origin, _release, _reserve
from ..security import limiter
from .deps import _chat_auth

router = APIRouter()
ws_router = APIRouter()
_sockets = defaultdict(int)


async def _message(ws, limit):
    raw = await ws.receive_text()
    if len(raw) > limit:
        raise ValueError
    data = json.loads(raw)
    if not isinstance(data, dict):
        raise ValueError
    return data


@ws_router.websocket('/speech/desktop')
async def desktop(ws: WebSocket):
    uid = ws.session.get('uid')
    if (not settings.desktop_voice_enabled or ws.url.scheme != 'wss' or not uid
            or _origin(ws.headers.get('origin', '')) != _origin('https://' + ws.url.netloc)
            or not await asyncio.to_thread(accounts.session_user, ws.session)):
        await ws.close(code=4403)
        return
    if not _reserve(_sockets, uid, 6):
        await ws.close(code=4429)
        return
    provider = None
    try:
        await ws.accept()
        hello = await asyncio.wait_for(_message(ws, 1024), 10)
        token = ws.session.get('csrf')
        if not token or not hmac.compare_digest(str(hello.get('csrf', '')).encode(), token.encode()):
            return
        if not all(isinstance(hello.get(k), str) and re.fullmatch(r'[a-zA-Z0-9_.-]{1,64}', hello[k])
                   for k in ('host', 'model', 'voice')):
            return
        host = await asyncio.to_thread(relay.owned_host, uid, hello['host'])
        if not host or (uid, host['id']) in relay.providers:
            return
        provider = relay.Desktop(ws, uid, host['id'], host['alias'], hello['model'], hello['voice'])
        relay.providers[uid, provider.host_id] = provider
        await ws.send_json({'ready': True})
        while not provider.closed:
            try:
                async with asyncio.timeout(25):
                    while True:
                        provider.receive(await _message(ws, 4_001_024))
            except TimeoutError:
                if not await asyncio.to_thread(provider.authorized):
                    return
                await ws.send_json({'ping': True})
                async with asyncio.timeout(12):
                    while not (message := await _message(ws, 4_001_024)).get('pong'):
                        provider.receive(message)
    except (WebSocketDisconnect, TimeoutError, ValueError, RecursionError, RuntimeError, OSError, KeyError):
        pass
    finally:
        if provider:
            provider.disconnect()
            relay.providers.pop((uid, provider.host_id), None)
        _release(_sockets, uid)
        with suppress(WebSocketDisconnect, RuntimeError, OSError):
            await ws.close()


@router.post('/speech/desktop/{op}')
async def phone(request: Request, op: str, chat: str, provider: str = '', override: bool = False):
    if not settings.desktop_voice_enabled or request.url.scheme != 'https' or op not in ('hosts', 'listen', 'speak'):
        raise HTTPException(404)
    user, err = await asyncio.to_thread(_chat_auth, request)
    if err:
        return err
    uid = user['id']
    if not limiter.allow(f'desktop-voice:{uid}', 90, 60):
        raise HTTPException(429, 'Too many voice requests. Try again in a minute.')
    thread = await asyncio.to_thread(relay.assignment, uid, chat)
    if not thread:
        raise HTTPException(404, 'Open an existing chat first.')
    online = [p for (owner, _), p in relay.providers.items() if owner == uid and not p.closed]
    if op == 'hosts':
        return {'hosts': [dict(key=p.key, host=p.alias, model=p.model, voice=p.voice,
                               assigned=p.host_id == thread['host_id']) for p in online
                          if await asyncio.to_thread(p.authorized)]}
    target = next((p for p in online if p.key == provider), None)
    if (not target or (not override and target.host_id != thread['host_id'])
            or not await asyncio.to_thread(target.authorized)):
        raise HTTPException(409, 'Desktop unavailable or changed. Reconnect to choose a machine.')
    data = await request.body()
    if op == 'listen':
        try:
            speech.check_wav(data)
        except ValueError as exc:
            raise HTTPException(400, str(exc)) from None
        samples = len(data) - 44
        if (not 0 < samples <= 30 * 16000 * 2 or samples % 2 or data[36:40] != b'data'
                or int.from_bytes(data[24:28], 'little') != 16000
                or int.from_bytes(data[40:44], 'little') != samples
                or int.from_bytes(data[4:8], 'little') != len(data) - 8):
            raise HTTPException(400, 'Send a 16 kHz recording up to 30 seconds.')
    else:
        text = data.decode('utf-8', 'replace').strip()
        if not text or '\0' in text or len(text) > 600:
            raise HTTPException(400, 'Send 1–600 characters.')
    if target.active:
        raise HTTPException(409, 'Desktop busy. Try again in a moment.')
    if op == 'listen':
        target.active = secrets.token_hex(16)
        complete = False
        try:
            result = await target.exchange('listen', wav=base64.b64encode(data).decode('ascii'))
            transcript = result.get('text')
            if not isinstance(transcript, str) or len(transcript) > 4000:
                raise relay.Offline
            complete = True
            return {'text': transcript, 'reliable': result.get('reliable') is True}
        except (relay.Offline, WebSocketDisconnect):
            raise HTTPException(503, 'Transcription failed. Check the desktop.') from None
        finally:
            await target.finish(not complete)

    async def stream():
        if target.active:
            yield b'{"error":true}\n'
            return
        target.active = secrets.token_hex(16)
        complete = False
        try:
            async for pcm in target.audio(text):
                yield json.dumps({'pcm': pcm}) + '\n'
            complete = True
            yield b'{"done":true}\n'
        except (relay.Offline, WebSocketDisconnect):
            yield b'{"error":true}\n'
        finally:
            await target.finish(not complete)

    # Don't let compression or the reverse proxy buffer one phrase behind the next.
    return StreamingResponse(stream(), media_type='application/x-ndjson', headers={
        'Cache-Control': 'no-store, no-transform', 'X-Accel-Buffering': 'no', 'Content-Encoding': 'identity',
    })
