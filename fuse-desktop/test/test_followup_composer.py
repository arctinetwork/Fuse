"""Exercise the isolated-world composer against a local, synthetic Fuse UI."""
import json
import unittest
from pathlib import Path

from playwright.sync_api import sync_playwright


SOURCE = (Path(__file__).resolve().parents[1] / 'voice-runtime' / 'desktop' / 'composer.js').read_text()
URL = 'https://chat.invalid/chat?t=alpha'
OLD, NEW = '0123abcd', '9876fedc'
PROMPT = f'One more thing.\n\n[Voice call {NEW}] End {NEW}. Voice {NEW}:'
CHAT = '''<!doctype html><title>Fake chat</title>
<nav><button data-chat-id="alpha" aria-selected="true">Alpha</button></nav>
<div data-chat-log></div>
<form data-chat-form>
  <div data-chat-queue hidden></div>
  <textarea data-chat-input aria-label="Message"></textarea>
  <button data-chat-send aria-label="Send" type="submit" disabled>Send</button>
</form>
<script>
const field = document.querySelector('textarea'), submit = document.querySelector('[data-chat-send]');
const queue = document.querySelector('[data-chat-queue]');
const clicks = [];
let delay = 0, queueDelay = 0, render = true, customize = () => {};
function mode(stop) {
  submit.classList.toggle('is-stop', stop);
  submit.ariaLabel = submit.innerText = stop ? 'Stop' : 'Send';
  submit.title = stop ? 'Stop (Esc twice)' : 'Send';
  submit.disabled = !stop && !field.value;
}
function enqueue(text) {
  queue.hidden = false;
  queue.innerHTML = `<div class="chat-qrow"><span class="chat-qrow-text"></span>
    <button type="button" class="chat-qrow-btn is-send" data-queue-send="item" aria-label="Send now"
      title="Stop the current reply and send this message now">Send now</button></div>`;
  const row = queue.firstChild, label = row.firstChild, send = row.querySelector('button');
  label.title = text;
  label.textContent = text.replaceAll('\\n', ' ');
  customize(row, label, send);
}
field.oninput = () => setTimeout(() => mode(false), delay);
window.addEventListener('click', event => {
  event.preventDefault();
  const button = event.target.closest('button');
  clicks.push(button?.ariaLabel || 'unknown');
  if (button !== submit || button.ariaLabel !== 'Send') return;
  const text = field.value;
  field.value = '';
  mode(true);
  if (clicks.length === 2 && render) setTimeout(() => enqueue(text), queueDelay);
});
</script>'''


class Followup(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        pw = sync_playwright().start()
        cls.addClassCleanup(pw.stop)
        cls.browser = pw.chromium.launch(channel='chromium')
        cls.addClassCleanup(cls.browser.close)

    def setUp(self):
        ctx = self.browser.new_context(service_workers='block')
        self.addCleanup(ctx.close)
        self.page = ctx.new_page()
        ctx.route('**/*', lambda route: route.fulfill(content_type='text/html', body=CHAT)
                  if route.request.url == URL else route.abort())
        self.cdp = ctx.new_cdp_session(self.page)

    def isolated(self, expression):
        result = self.cdp.send('Runtime.evaluate', dict(expression=expression, contextId=self.world,
                                                        awaitPromise=True, returnByValue=True))
        self.assertNotIn('exceptionDetails', result)
        return result['result']['value']

    def call(self, action='followup', pending=False, **kwargs):
        data = dict(action=action, token='link', url=URL, previousTag=OLD, tag=NEW, text=PROMPT)
        code = f'({SOURCE})({json.dumps({**data, **kwargs})})'
        if pending:
            return self.isolated('window.pending = ' + code + '; true')
        return self.isolated(code)

    def open(self, first=True):
        self.page.goto(URL)
        frame = self.cdp.send('Page.getFrameTree')['frameTree']['frame']['id']
        self.world = self.cdp.send('Page.createIsolatedWorld', dict(frameId=frame, worldName='voice'))['executionContextId']
        self.assertEqual(self.call('link')['status'], 'linked')
        if first:
            self.assertEqual(self.call('send', tag=OLD, text='First')['status'], 'sent')

    def clicks(self, *expected):
        self.assertEqual(self.page.evaluate('clicks'), list(expected))

    def test_delayed_controls_and_reply(self):
        self.open()
        self.assertEqual(self.call('send')['status'], 'blocked')
        self.page.evaluate('''delay = 260; queueDelay = 240;
          customize = (row, label, send) => {
            send.disabled = true;
            setTimeout(() => send.disabled = false, 180);
          }; true''')
        self.assertEqual(self.call(), {'status': 'sent', 'delivery': 'forced'})
        self.assertEqual(self.call()['status'], 'blocked')
        self.assertEqual(self.call('check', tag=OLD)['status'], 'blocked')
        self.assertEqual(self.call('check')['status'], 'waiting')
        self.page.evaluate(f'''queue.remove(); mode(false); document.querySelector('[data-chat-log]').innerHTML = `
          <p class="chat-assistant">Voice {OLD}: stale. End {OLD}</p>
          <p class="chat-assistant">Voice {NEW}: current. End {NEW}</p>`''')
        self.assertEqual(self.call('check'), {'status': 'done', 'summary': 'current.'})
        self.assertEqual(self.call(previousTag=NEW, tag=OLD, text=OLD)['status'], 'blocked')
        self.clicks('Send', 'Send', 'Send now')

    def test_short_title(self):
        self.open()
        self.page.evaluate("customize = (r, l, s) => s.title = 'Send this message now'; true")
        self.assertEqual(self.call()['delivery'], 'forced')
        self.clicks('Send', 'Send', 'Send now')

    def test_finished_and_no_queue(self):
        for finished in (True, False):
            self.open()
            self.page.evaluate('render = false')
            if finished:
                self.page.evaluate('mode(false)')
            self.assertEqual(self.call(), {'status': 'sent', 'delivery': 'sent'})
            self.clicks('Send', 'Send')

    def test_identity_and_tag(self):
        self.open(first=False)
        self.assertEqual(self.call()['status'], 'blocked')
        self.assertEqual(self.call('send', tag=OLD, text='First')['status'], 'sent')
        for override in [dict(token='bad'), dict(url=URL + 'x'), dict(previousTag=NEW), dict(tag=OLD, text=OLD),
                         dict(tag='ACDC0000', text='ACDC0000'), dict(text='x' + NEW), dict(tag='abcd', text='abcd')]:
            self.assertEqual(self.call(**override)['status'], 'blocked')
        self.page.evaluate("document.querySelector('nav button').dataset.chatId = 'beta'")
        self.assertEqual(self.call()['status'], 'blocked')
        self.clicks('Send')

    def test_preflight(self):
        for change in ["field.value='My draft'", "field.placeholder='Search'", "field.removeAttribute('data-chat-input')",
                       "field.form.removeAttribute('data-chat-form')", "field.setAttribute('form', 'wrong')",
                       "submit.title='Stop'", "submit.ariaLabel='Approve'", "submit.after(submit.cloneNode(true))",
                       "field.form.setAttribute('aria-busy', 'true')", "enqueue('Existing')",
                       "field.after(Object.assign(document.createElement('button'), {innerText:'Stop generation'}))",
                       "document.body.appendChild(document.createElement('dialog')).showModal()",
                       "field.form.insertAdjacentHTML('beforeend','<div data-chat-attach-list>file</div>')",
                       "document.body.insertAdjacentHTML('beforeend','<div data-perm-queue>Approve?</div>')",
                       "field.form.insertAdjacentHTML('beforeend','<button class=chat-ask>Approve</button>')"]:
            with self.subTest(change=change):
                self.open()
                self.page.evaluate(change)
                before = self.page.input_value('textarea')
                self.assertEqual(self.call()['status'], 'blocked')
                self.assertEqual(self.page.input_value('textarea'), before)
                self.clicks('Send')

    def test_changes_during_input(self):
        for change in ["submit.ariaLabel='Approve'", "mode(true)", "field.value='Other'", "field.replaceWith(field.cloneNode())",
                       "history.pushState({}, '', '/other')", "enqueue('Other')",
                       "field.form.insertAdjacentHTML('beforeend','<div data-perm-queue>Approve?</div>')"]:
            with self.subTest(change=change):
                self.open()
                self.page.evaluate('field.oninput = () => { mode(false); ' + change + ' }; true')
                self.assertEqual(self.call()['status'], 'blocked')
                self.clicks('Send')

    def test_never_force_ambiguous_or_unsupported_rows(self):
        for change in ["label.title += ' extra'", "label.textContent = 'Other ' + label.textContent",
                       "row.after(row.cloneNode(true))", "row.classList.add('is-held')", "send.title='Send now'",
                       "send.ariaLabel='Approve'", "send.innerText='Approve'", "send.removeAttribute('data-queue-send')",
                       "send.after(send.cloneNode(true))", "send.disabled=true", "send.hidden=true",
                       "history.pushState({}, '', '/other')", "field.value='Draft'",
                       "document.body.insertAdjacentHTML('beforeend','<button data-perm-queue>Approve?</button>')"]:
            with self.subTest(change=change):
                self.open()
                self.page.evaluate('customize = (row, label, send) => { ' + change + ' }; true')
                result = self.call()
                self.assertEqual(result['status'], 'sent')
                self.assertIn(result['delivery'], ('sent', 'queued'))
                if change.startswith(('send.', 'row.classList')):
                    self.assertEqual(result['delivery'], 'queued')
                self.clicks('Send', 'Send')

    def test_cancel(self):
        for after in (False, True):
            with self.subTest(after=after):
                self.open()
                self.page.evaluate('queueDelay=400; delay=250')
                self.call(pending=True)
                if after:
                    self.page.wait_for_function('clicks.length === 2')
                before = self.page.input_value('textarea')
                self.assertEqual(self.call('cancelFollowup', token='other')['status'], 'blocked')
                self.assertEqual(self.call('cancelFollowup')['status'], 'cancelled')
                self.assertEqual(self.page.input_value('textarea'), before)
                self.assertEqual(self.isolated('pending')['status'], 'sent' if after else 'blocked')
                self.assertEqual(self.page.evaluate('clicks'), ['Send'] * (2 if after else 1))


if __name__ == '__main__':
    unittest.main()
