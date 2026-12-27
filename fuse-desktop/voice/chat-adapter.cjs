'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { setTimeout: delay } = require('node:timers/promises');

// Optional integration for a host that only exposes the visible chat composer.
// A first-party host can instead implement link/ready/send/reply via its own UI commands.
function visibleChat(contents, trustedOrigin, root) {
  const origin = new URL(trustedOrigin);
  if (origin.protocol !== 'https:' || origin.origin !== trustedOrigin) throw Error('Expected a trusted HTTPS origin.');
  const source = fs.readFileSync(path.join(root, 'desktop', 'composer.js'), 'utf8');
  let url, token;

  async function run(action, options = {}) {
    if (!url || contents.isDestroyed() || contents.getURL() !== url) throw Error('Chat changed.');
    const data = JSON.stringify({action, url, token, ...options});
    const pending = contents.executeJavaScriptInIsolatedWorld(1187, [{code: `(${source})(${data})`}]);
    const stop = new AbortController();
    let result;
    try {
      result = await Promise.race([pending, delay(8000, null, {signal: stop.signal})]);
    } finally {
      stop.abort();
    }
    if (contents.isDestroyed() || contents.getURL() !== url || !result || result.status === 'blocked') {
      throw Error('Check the selected conversation, approvals or existing draft.');
    }
    return result;
  }

  return {
    async link() {
      url = contents.getURL();
      const parsed = new URL(url);
      if (parsed.origin !== origin.origin || parsed.username || parsed.password || !/^\/chat(?:\/|$)/.test(parsed.pathname)) {
        throw Error('Open an existing chat on the configured Fuse site.');
      }
      token = randomUUID();
      const result = await run('link');
      if (result.status !== 'linked') throw Error('Unable to link.');
      return result.title || 'Current chat';
    },
    async ready() {
      if ((await run('ready')).status !== 'ready') throw Error('Chat not ready.');
    },
    async canResume() {
      return (await run('resume')).status === 'ready';
    },
    async send(text, tag) {
      if ((await run('send', {text, tag})).status !== 'sent') throw Error('Send not confirmed.');
    },
    async followup(text, tag, previousTag) {
      const result = await run('followup', {text, tag, previousTag});
      if (result.status !== 'sent') throw Error('Follow-up not confirmed.');
      return result.delivery;
    },
    async cancelFollowup() {
      await run('cancelFollowup');
    },
    async reply(tag) {
      const result = await run('check', {tag});
      if (result.status === 'waiting') return null;
      if (result.status !== 'done') throw Error('Reply not confirmed.');
      return result.summary;
    },
  };
}

module.exports = {visibleChat};
