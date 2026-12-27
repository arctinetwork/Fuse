'use strict';

const {LocalSpeech} = require('./local-speech.cjs');

// The phone relay accepts 30 seconds of mono PCM in a canonical WAV.
const MAX_WAV = 30 * 16000 * 2 + 44;
const MAX_BASE64 = Math.ceil(MAX_WAV / 3) * 4;

function attachProvider(wc, {origin, manager, busy, root}, env = process.env, Speech = LocalSpeech) {
  const host = env.FUSE_VOICE_HOST?.toLowerCase();
  const trusted = env.FUSE_VOICE_ORIGIN;
  if (!host || !/^[a-z0-9][a-z0-9_-]{0,39}$/.test(host) || ['local', 'localhost'].includes(host) ||
      !trusted || !URL.canParse(trusted) || new URL(trusted).origin !== trusted || !trusted.startsWith('https://')) return;

  let loaded = false;
  let generation = 0;
  let settings = null;
  let worker = null;
  let turn = null;
  const chat = url => {
    if (!URL.canParse(url)) return false;
    const page = new URL(url);
    return page.protocol === 'https:' && page.origin === trusted && !page.username && !page.password &&
      /^\/chat(?:\/|$)/.test(page.pathname);
  };
  const available = () => loaded && !wc.isDestroyed() && origin() === trusted && chat(wc.getURL()) &&
    manager.enabled && !busy();

  function release() {
    turn = null;
    worker?.speech.close();
    worker = null;
  }

  function suspend() {
    if (!settings) return;
    settings = null;
    release();
    if (!wc.isDestroyed() && !wc.isCrashed()) wc.send('voice-provider-state', null);
  }

  function refresh() {
    if (!available()) return suspend();
    if (settings) return;
    settings = manager.options();
    const {model, voice} = settings;
    wc.send('voice-provider-state', {host, model, voice, origin:trusted, generation:++generation});
  }

  // This channel belongs to the isolated preload only. Nothing from the socket
  // chooses a model, a file, a worker command or even an IPC channel name.
  wc.ipc.handle('voice-provider', async (event, version, op, id, input) => {
    if (!settings || version !== generation || !available() || event.sender !== wc ||
        !event.senderFrame || event.senderFrame !== wc.mainFrame || !chat(event.senderFrame.url)) return null;
    if (op === 'disconnect') {
      release();
      return null;
    }
    if (op === 'warm') {
      if (worker) return false;
      const speech = new Speech(root, settings);
      const session = worker = {speech, ready:speech.warm()};
      try {
        await session.ready;
        return session === worker;
      } catch {
        if (session === worker) release();
        return false;
      }
    }
    if (!worker || typeof id !== 'string' || !/^[0-9a-f]{32}$/i.test(id)) return null;
    const {speech, ready} = worker;
    if (op === 'cancel') {
      if (turn?.id === id) {
        if (turn.started) speech.stop();
        turn = null;
      }
      return null;
    }
    if (op === 'next') {
      if (turn?.id !== id || !turn.stream || turn.pulling) return null;
    } else {
      if (turn || !['listen', 'speak'].includes(op)) return {id, error:true};
      turn = {id};
    }
    const current = turn;
    current.pulling = true;
    try {
      // The first request may arrive before the warmup reply. Cancellation at
      // this point must not abort the warmup or affect a replacement request.
      await ready;
      if (current !== turn) return null;
      current.started = true;
      if (op === 'listen') {
        if (typeof input !== 'string' || !input || input.length > MAX_BASE64) throw Error();
        const wav = Buffer.from(input, 'base64');
        if (wav.length > MAX_WAV || wav.toString('base64') !== input) throw Error();
        const {text, reliable} = await speech.listen(wav);
        if (current !== turn) return null;
        turn = null;
        if (text.length > 8000 || [...text].length > 4000) return {id, error:true};
        return {id, text, reliable};
      }
      if (op === 'speak') {
        if (typeof input !== 'string' || input.length > 1200 || [...input].length > 600 ||
            !input.trim() || input.includes('\0')) throw Error();
        current.stream = speech.stream(input);
      }
      const chunk = await current.stream.next();
      if (current !== turn) return null;
      if (chunk.done) {
        turn = null;
        return {id, done:true};
      }
      if (!chunk.value.length || chunk.value.length > 3_000_000 || chunk.value.length % 2) throw Error();
      return {id, pcm:chunk.value.toString('base64')};
    } catch {
      if (current !== turn) return null;
      speech.stop();
      turn = null;
      return {id, error:true};
    } finally {
      current.pulling = false;
    }
  });

  function unload() {
    loaded = false;
    suspend();
  }
  wc.on('did-start-navigation', ({isMainFrame, isSameDocument, url}) => {
    if (!isMainFrame) return;
    if (!isSameDocument) unload();
    else if (url !== wc.getURL()) suspend();
  });
  wc.on('did-navigate-in-page', (_event, _url, main) => { if (main) refresh(); });
  wc.on('did-finish-load', () => { loaded = true; refresh(); });
  wc.on('render-process-gone', unload);
  const cookies = wc.session.cookies;
  const hostname = new URL(trusted).hostname;
  function cookieChanged(_event, cookie, cause, removed) {
    // Fuse refreshes its signed session on ordinary responses. Only deletion
    // (including an expired overwrite at logout) invalidates this document.
    if (removed && cause !== 'overwrite' && cookie.name === 'session' &&
        cookie.domain?.replace(/^\./, '') === hostname) unload();
  }
  cookies.on('changed', cookieChanged);
  wc.once('destroyed', () => {
    cookies.off('changed', cookieChanged);
    unload();
  });
  return {suspend, refresh};
}

module.exports = {attachProvider};
