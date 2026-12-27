"""Run from the repository root with python -m unittest discover -s tests/voice."""
import base64
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
import json
import os
import secrets
import sqlite3
import unittest
from unittest.mock import patch

from fastapi import Depends, FastAPI, WebSocketDisconnect
from fastapi.testclient import TestClient

os.environ['APP_SECRET'] = secrets.token_urlsafe(40)
from app import desktop_voice as relay, speech
from app.security import csrf_guard
from app.web import desktop_voice as api


class VoiceTest(unittest.TestCase):
    def setUp(self):
        db = sqlite3.connect(':memory:', check_same_thread=False)
        self.addCleanup(db.close)
        db.row_factory = sqlite3.Row
        db.executescript('''
            CREATE TABLE user_hosts (id INTEGER, alias TEXT, user_id INTEGER, disabled INTEGER);
            INSERT INTO user_hosts VALUES (1,'main',1,0),(2,'other',1,0),(3,'off',1,1),(4,'private',2,0);
            CREATE TABLE chat_threads (public_id TEXT, user_id INTEGER, host_id INTEGER, archived INTEGER);
            INSERT INTO chat_threads VALUES ('here',1,1,0),('there',1,2,0),('hidden',2,4,0),('old',1,1,1);
        ''')
        self.db = db
        self.enterContext(patch.object(relay.db, 'fetchone', lambda sql, args: db.execute(sql, args).fetchone()))
        self.enterContext(patch.object(api.settings, 'desktop_voice_enabled', True))
        self.auth = self.enterContext(patch.object(api.accounts, 'session_user', return_value={'id': 1}))
        self.enterContext(patch.object(api, '_chat_auth', return_value=({'id': 1}, None)))
        self.token = secrets.token_hex(32)
        app = FastAPI()
        app.include_router(api.router, dependencies=[Depends(csrf_guard)])
        app.include_router(api.ws_router)

        async def test_session(scope, receive, send):
            scope['session'] = {'uid': 1, 'csrf': self.token}
            await app(scope, receive, send)

        self.client = self.enterContext(TestClient(test_session, base_url='https://testserver'))
        self.pool = self.enterContext(ThreadPoolExecutor(max_workers=2))

    def post(self, op='hosts', chat='here', provider='', body=b'', override=False):
        return self.client.post('/speech/desktop/' + op, content=body,
                                params=dict(chat=chat, provider=provider, override=override),
                                headers={'X-CSRF-Token': self.token})

    @contextmanager
    def desktop(self, alias='main', token=None, origin='https://testserver'):
        with self.client.websocket_connect('wss://testserver/speech/desktop', headers={'origin': origin}) as ws:
            ws.send_json(dict(host=alias, csrf=token or self.token, model='small.en', voice='af_heart'))
            self.assertEqual(ws.receive_json(), {'ready': True})
            yield ws

    def test_permissions(self):
        self.assertEqual(self.client.post('/speech/desktop/hosts?chat=here').status_code, 403)
        for options in ({'alias': 'off'}, {'alias': 'private'}, {'origin': 'https://other.invalid'}, {'token': 'wrong'}):
            with self.assertRaises(WebSocketDisconnect), self.desktop(**options):
                self.fail('Unexpected provider')
        for chat in ('hidden', 'old', 'absent'):
            self.assertEqual(self.post(chat=chat).status_code, 404)
        with patch.object(api.settings, 'desktop_voice_enabled', False):
            self.assertEqual(self.post().status_code, 404)
            with self.assertRaises(WebSocketDisconnect), self.desktop():
                self.fail('Feature disabled')

    def test_assignment_and_revocation(self):
        with self.desktop():
            with self.assertRaises(WebSocketDisconnect), self.desktop():
                self.fail('Registration replaced')
            host, = self.post().json()['hosts']
            self.assertEqual((host['assigned'], host['host'], host['voice']), (True, 'main', 'af_heart'))
            key = host['key']
            self.assertEqual(self.post('listen', 'there', key).status_code, 409)
            self.assertEqual(self.post('listen', 'there', key, override=True).status_code, 400)
            self.assertEqual(self.post('speak', provider=key, body=b'x'*601).status_code, 400)
            self.auth.return_value = None
            self.assertEqual(self.post('speak', provider=key, body=b'hello').status_code, 409)
            self.auth.return_value = {'id': 1}
            self.db.execute('UPDATE user_hosts SET disabled=1 WHERE id=1')
            self.assertEqual(self.post().json()['hosts'], [])
            self.db.execute('UPDATE user_hosts SET disabled=0 WHERE id=1')
        with self.desktop():
            self.assertEqual(self.post('listen', provider=key).status_code, 409)

    def test_listen_busy_stale_reply_and_stream(self):
        with self.desktop() as ws:
            key = self.post().json()['hosts'][0]['key']
            wav = speech.silence_wav()
            future = self.pool.submit(self.post, 'listen', 'here', key, wav)
            job = ws.receive_json()
            self.assertEqual(job['op'], 'listen')
            self.assertEqual(base64.b64decode(job['wav']), wav)
            self.assertEqual(self.post('listen', 'here', key, wav).status_code, 409)
            ws.send_json({'id': 'stale', 'text': 'ignored'})
            ws.send_json({'id': job['id'], 'text': 'hello', 'reliable': True})
            self.assertEqual(future.result(5).json(), {'text': 'hello', 'reliable': True})
            future = self.pool.submit(self.post, 'speak', 'there', key, b'hello', True)
            job = ws.receive_json()
            self.assertEqual((job['op'], job['text']), ('speak', 'hello'))
            for pcm in ('AQI=', 'AwQ='):
                ws.send_json({'id': job['id'], 'pcm': pcm})
                self.assertEqual(ws.receive_json(), {'id': job['id'], 'op': 'next'})
            ws.send_json({'id': job['id'], 'done': True})
            self.assertEqual([json.loads(line) for line in future.result(5).iter_lines()],
                             [{'pcm': 'AQI='}, {'pcm': 'AwQ='}, {'done': True}])

    def test_invalid_audio_stops_stream_and_releases_machine(self):
        with self.desktop() as ws:
            key = self.post().json()['hosts'][0]['key']
            for invalid in (speech.silence_wav(rate=8000), speech.silence_wav()[:-2], speech.silence_wav(31)):
                self.assertEqual(self.post('listen', 'here', key, invalid).status_code, 400)
            future = self.pool.submit(self.post, 'speak', 'here', key, b'hello')
            job = ws.receive_json()
            ws.send_json({'id': job['id'], 'pcm': 'broken'})
            self.assertEqual(ws.receive_json(), {'id': job['id'], 'op': 'cancel'})
            self.assertEqual(future.result(5).json(), {'error': True})
            self.assertIsNone(relay.providers[1, 1].active)

    def test_disconnect_releases_waiter(self):
        with self.desktop() as ws:
            key = self.post().json()['hosts'][0]['key']
            future = self.pool.submit(self.post, 'listen', 'here', key, speech.silence_wav())
            self.assertEqual(ws.receive_json()['op'], 'listen')
            ws.close()
            self.assertEqual(future.result(5).status_code, 503)
        self.assertEqual(self.post().json()['hosts'], [])
