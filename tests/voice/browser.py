"""Offline Chromium smoke test. Only the chat model, account and Electron window are simulated."""
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import subprocess
import sys
from threading import Thread
from urllib.parse import urlsplit

from jinja2 import Template
from playwright.sync_api import sync_playwright, expect

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))
from test_desktop_voice import VoiceTest


async_script = r'''
import { S } from '/static/chat/state.js';
import { installDesktopVoice } from '/static/chat/desktop-voice.js';
Object.assign(S, { currentId:'here', modelId:'test', input:{value:''}, pendingAttachments:[], queuedTurns:[], messages:[] });
installDesktopVoice({traces:{runIsActive:() => false}, turns:{async completeTurn(prompt, files, options) {
  if (options.origin !== 'here' || files.length) throw Error('Wrong chat');
  const tag = prompt.match(/Voice call (\w{8})/)[1];
  S.messages = [{role:'user', content:prompt}, {role:'assistant', content:`Written answer.\nVoice ${tag}: The build passed. End ${tag}`}];
  return true;
}}});
'''


class StaticHandler(SimpleHTTPRequestHandler):
    def do_GET(self):
        if not self.path.startswith('/static/'):
            return self.send_error(404)
        self.path = self.path[len('/static'):]
        super().do_GET()


def run(case, ws, proc):
    server = ThreadingHTTPServer(('127.0.0.1', 0), partial(StaticHandler, directory=ROOT / 'static'))
    Thread(target=server.serve_forever, daemon=True).start()
    case.addCleanup(server.server_close)
    case.addCleanup(server.shutdown)

    def worker():
        while True:
            job = ws.receive_json()
            if job.get('ping'):
                ws.send_json({'pong': True})
                continue
            proc.stdin.write(json.dumps(job) + '\n')
            proc.stdin.flush()
            if job['op'] != 'cancel':
                reply = json.loads(proc.stdout.readline())
                ws.send_json(reply)
                if reply.get('done'):
                    return

    thread = Thread(target=worker, daemon=True)
    thread.start()
    def html(theme):
        assert theme in ('console', 'tail', 'desktop')
        composer = Template((ROOT / f'templates/themes/{theme}/_composer.html').read_text())
        markup = composer.render(chat_config={'speech': True, 'desktop_voice': True})
        return (f'<!doctype html><html data-chat-view="{theme}" data-chat-console="{str(theme == "console").lower()}">'
                '<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">'
                f'<meta name="csrf-token" content="{case.token}"><link rel="stylesheet" href="/static/desktop-voice.css">'
                f'<link rel="stylesheet" href="/static/themes/{theme}/theme.css">'
                f'<link rel="stylesheet" href="/static/themes/{theme}/styles/design.css">'
                '<style>*{box-sizing:border-box}body{margin:0} [hidden]{display:none!important}</style>'
                f'<body class="is-chat"><div class="chat" data-view="{theme}">{markup}</div>'
                + (ROOT / 'templates/_desktop_voice.html').read_text() + f'<script type="module">{async_script}</script>')

    def handle(route):
        req = route.request
        url = urlsplit(req.url)
        if url.path == '/test-chat':
            return route.fulfill(body=html(url.query), content_type='text/html')
        if url.path.startswith('/static/'):
            return route.continue_()
        if url.path.startswith('/speech/desktop/'):
            response = case.client.post(url.path + '?' + url.query, content=req.post_data_buffer or b'',
                                        headers={'X-CSRF-Token': req.headers['x-csrf-token']})
            assert response.is_success, response.status_code
            return route.fulfill(body=response.content, content_type=response.headers['content-type'])
        route.abort()

    with sync_playwright() as playwright:
        browser = playwright.chromium.launch(channel='chrome', chromium_sandbox=True, args=[
            '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream',
            '--use-file-for-fake-audio-capture=' + str(Path(os.environ['FUSE_TEST_WAV']).resolve()),
        ])
        page = browser.new_page(viewport={'width': 360, 'height': 720}, has_touch=True, is_mobile=True)
        page.on('pageerror', lambda exc: print('Browser:', exc, flush=True))
        page.route('**/*', handle)
        for theme in ('console', 'tail', 'desktop'):
            page.goto(f'http://127.0.0.1:{server.server_port}/test-chat?{theme}')
            for width in (1024, 360):
                page.set_viewport_size({'width': width, 'height': 720})
                button = page.locator('[data-desktop-voice]')
                button.tap(trial=True, timeout=3000)
                box = button.bounding_box()
                assert box['x'] >= 0 and box['x'] + box['width'] <= width, (theme, box)
                for selector in ('[data-chat-mic]', '[data-chat-send]'):
                    other = page.locator(selector).bounding_box()
                    assert box['x'] + box['width'] <= other['x'] or box['x'] >= other['x'] + other['width'], (theme, box, other)
        page.locator('[data-desktop-voice]').tap()
        phase = page.locator('[data-phase]')
        expect(phase).to_have_text('Ready to talk')
        expect(page.locator('[data-model]')).to_contain_text('Assigned · small.en · af_heart')
        panel = page.locator('dialog')
        assert panel.evaluate('(el) => el.scrollWidth <= el.clientWidth')
        page.locator('[data-primary]').tap()
        page.wait_for_function("['Review', 'Call paused', 'No speech heard'].includes(document.querySelector('[data-phase]').textContent)", timeout=45000)
        assert phase.inner_text() == 'Review', panel.inner_text()
        assert 'build' in panel.locator('[data-review]').input_value().lower()
        page.locator('[data-primary]').tap()
        expect(phase).to_have_text('Speaking')
        expect(page.locator('[data-detail]')).to_have_text('The build passed.')
        expect(phase).to_have_text('Your turn', timeout=30000)
        page.set_viewport_size({'width': 1024, 'height': 768})
        assert panel.evaluate('(el) => el.scrollWidth <= el.clientWidth')
        page.locator('[data-primary]').click()
        expect(phase).to_have_text('Listening')
        page.locator('[data-secondary]').click()
        expect(phase).to_have_text('Muted')
        page.locator('[data-end]').click()
        expect(panel).not_to_be_visible()
        browser.close()
    thread.join(3)
    assert not thread.is_alive()
    print('Passed: synthetic mic, transcription, reviewed send, tagged audio playback, mute and end.')


if __name__ == '__main__':
    case = VoiceTest()
    case.setUp()
    try:
        with subprocess.Popen([os.environ.get('NODE', 'node'), str(ROOT / 'tests/voice/worker.cjs')],
                              text=True, stdin=subprocess.PIPE, stdout=subprocess.PIPE) as proc:
            ready = json.loads(proc.stdout.readline())
            with case.desktop(ready['host']) as ws:
                run(case, ws, proc)
    finally:
        case.doCleanups()
