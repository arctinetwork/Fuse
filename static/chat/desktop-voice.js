import { S } from './state.js';
import { csrfToken } from './net.js';
import { rms, wav } from './dictation-core.js';

function promptFor(text, tag) {
  return `${text}\n\n[Voice call ${tag}] This is dictation, not approval. Require typed confirmation for sensitive or irreversible actions. Keep the written answer and end with one plain spoken paragraph under 450 characters. No code, secrets, links or speech tools. Start the paragraph with “Voice ${tag}:” and close with “End ${tag}”.`;
}

// Never read an unrelated message, a tool trace, or the entire answer aloud.
export function spokenReply(messages, prompt, tag) {
  const index = messages.findIndex(m => m.role === 'user' && m.content === prompt);
  if (index < 0) return '';
  const reply = messages[index + 1];
  if (reply?.role !== 'assistant' || typeof reply.content !== 'string') return '';
  const start = `Voice ${tag}:`;
  const end = `End ${tag}`;
  const text = reply.content.trim();
  if (!text.includes(start) || !text.endsWith(end)) return '';
  const summary = text.slice(text.lastIndexOf(start) + start.length, -end.length).trim();
  return summary.length <= 600 ? summary : '';
}

async function* audioChunks(response) {
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let newline;
      while ((newline = buffer.indexOf('\n')) !== -1) {
        const part = JSON.parse(buffer.slice(0, newline));
        buffer = buffer.slice(newline + 1);
        if (part.done) return;
        if (!part.pcm) throw Error('Desktop playback failed. Check the written reply.');
        yield atob(part.pcm);
      }
    }
    throw Error('Playback disconnected. Check the written reply.');
  } finally {
    await reader.cancel().catch(() => {});
  }
}

export function installDesktopVoice({ turns, traces, dictation }) {
  const dialog = document.getElementById('desktop-voice');
  const el = name => dialog.querySelector(`[data-${name}]`);
  const machine = el('machine'), review = el('review'), auto = el('auto');
  const bars = Array.from({ length: 33 }, (_, i) => {
    const bar = document.createElement('i');
    bar.style.setProperty('--tone', `hsl(${254 - i * 2.6} 78% 75%)`);
    el('wave').append(bar);
    return bar;
  });
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  function meter(level = 0) {
    bars.forEach((bar, i) => {
      const shape = Math.sin(Math.PI * i / 32) ** 2;
      bar.style.setProperty('--bar', `${4 + shape * (12 + 76 * level) * (.65 + .35 * Math.cos(1.9 * i))}%`);
    });
  }

  let chat, route, ctx, worklet, mic, controller, timer, deadline, capture, source;
  const playing = new Set();
  function releaseMic() {
    if (capture) {
      capture.port.onmessage = null;
      capture.disconnect();
      source.disconnect();
    }
    mic?.getTracks().forEach(track => track.stop());
    mic = capture = source = null;
  }
  function stop() {
    controller?.abort();
    clearTimeout(timer);
    clearTimeout(deadline);
    review.onfocus = review.oninput = auto.onchange = null;
    releaseMic();
    for (const sound of playing) sound.stop();
    playing.clear();
    meter();
  }
  function end() {
    stop();
    S.generationSignal.removeEventListener('abort', end);
    ctx?.close().catch(() => {});
    ctx = null;
    el('detail').textContent = '';
    review.value = '';
    auto.checked = false;
    dialog.close();
  }
  function current(signal) {
    return dialog.open && chat === S.currentId && !signal.aborted && !document.hidden;
  }
  function run(action) {
    stop();
    controller = new AbortController();
    const { signal } = controller;
    if (!current(signal)) return end();
    action(signal).catch(error => {
      if (!current(signal)) return;
      stop();
      const reason = error.name === 'NotAllowedError' ? 'Allow microphone and audio access, then try again.' : error.message;
      show('Call paused', reason || 'Check your connection.', 'Reconnect', connect);
    });
  }
  function show(title, detail, label, action, second, other) {
    el('phase').textContent = title;
    el('detail').textContent = detail;
    review.hidden = action !== send;
    machine.disabled = action !== listen && action !== connect;
    for (const [btn, text, fn] of [[el('primary'), label, action], [el('secondary'), second, other]]) {
      btn.hidden = !fn;
      btn.textContent = text || '';
      btn.onclick = fn ? () => run(fn) : null;
    }
  }
  async function request(op, body, signal) {
    const query = new URLSearchParams({ chat });
    if (op !== 'hosts') {
      query.set('provider', route.key);
      if (!route.assigned) query.set('override', 'true');
    }
    const response = await fetch(`/speech/desktop/${op}?${query}`, {
      method: 'POST', body, signal, redirect: 'error', cache: 'no-store',
      headers: { 'X-CSRF-Token': csrfToken(), 'Content-Type': op === 'listen' ? 'audio/wav' : 'text/plain' },
    });
    if (!response.ok) {
      const data = await response.json().catch(() => ({}));
      throw Error(data.detail || data.error?.message || 'Check your connection and sign-in.');
    }
    return response;
  }
  async function connect(signal) {
    machine.replaceChildren();
    el('model').textContent = '';
    route = null;
    show('Connecting…', 'Checking your assigned machine.');
    if (!chat) throw Error('Open an existing conversation first.');
    if (!window.isSecureContext || !window.AudioWorkletNode || !navigator.mediaDevices?.getUserMedia) {
      throw Error('Open Fuse over HTTPS in Safari or Chrome.');
    }
    const { hosts } = await (await request('hosts', undefined, signal)).json();
    if (!current(signal)) return;
    if (!hosts.some(item => item.assigned)) machine.add(new Option('Choose machine', ''));
    for (const item of hosts) machine.add(new Option(item.host, item.key, false, item.assigned));
    const choose = () => {
      route = hosts.find(item => item.key === machine.value);
      el('model').textContent = route ? `${route.assigned ? 'Assigned' : 'Override'} · ${route.model} · ${route.voice}` : '';
      if (!route) show('No assigned voice', hosts.length ? 'Choose an available machine above.' : 'Open chat on your desktop with voice sharing enabled.', 'Refresh', connect);
      else show('Ready to talk', 'Audio goes through Fuse to this desktop. Keep this screen open.', 'Start call', listen);
    };
    machine.onchange = choose;
    choose();
  }
  function ensureIdle() {
    if (S.loading || S.sending || S.pendingTurn || traces.runIsActive(S.activeRun) || S.queuedTurns.length || dictation?.active) {
      throw Error('Finish the current turn or dictation first.');
    }
    if (!S.modelId) throw Error('Choose a chat model first.');
    if (S.input.value.trim() || S.pendingAttachments.length) throw Error('Send or clear your existing draft first.');
  }
  async function pause() {
    show('Muted', 'Microphone off.', 'Resume', listen);
  }
  async function listen(signal) {
    ensureIdle();
    review.value = '';
    show('Opening mic…', 'Allow microphone access when prompted.', 'Mute', pause);
    if (!ctx) {
      ctx = new AudioContext();
      worklet = ctx.audioWorklet.addModule(new URL('./dictation-worklet.js', import.meta.url));
    }
    const audio = ctx;
    try {
      await Promise.all([audio.resume(), worklet]);
    } catch (error) {
      if (ctx === audio) { ctx = null; await audio.close(); }
      throw error;
    }
    if (!current(signal)) return;
    const stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true } });
    if (!current(signal)) { stream.getTracks().forEach(track => track.stop()); return; }
    mic = stream;
    source = audio.createMediaStreamSource(mic);
    capture = new AudioWorkletNode(audio, 'dictation-capture');
    const chunks = [];
    let voiced = 0, quiet = 0;
    const finish = next => transcribe(next, chunks);
    show('Listening', 'Pause to finish. Up to 30 seconds.', 'Finish', finish, 'Mute', pause);
    capture.port.onmessage = ({ data }) => {
      if (!current(signal)) return;
      chunks.push(data);
      const volume = rms(data);
      if (!reduced.matches && chunks.length % 4 === 0) meter(Math.min(1, volume * 14));
      if (volume > .018) { voiced++; quiet = 0; } else quiet++;
      if (chunks.length >= 1500 || (voiced >= 8 && quiet >= 45)) run(finish);
    };
    source.connect(capture);
    capture.connect(audio.destination);
    deadline = setTimeout(() => run(chunks.length ? finish : pause), 31000);
  }
  async function transcribe(signal, chunks) {
    show('Transcribing…', route.host, 'Cancel', pause);
    if (!chunks.length) return pause();
    const result = await (await request('listen', wav(chunks), signal)).json();
    if (!current(signal)) return;
    review.value = result.text.trim();
    if (!review.value) return show('No speech heard', 'Try speaking closer to the microphone.', 'Try again', listen);
    const confirm = () => {
      clearTimeout(timer);
      show('Review', 'Check the transcript before sending.', 'Send', send, 'Discard', pause);
    };
    confirm();
    if (auto.checked && result.reliable) {
      show('Sending in 2s', 'Edit to stop automatic sending.', 'Send now', send, 'Discard', pause);
      timer = setTimeout(() => run(send), 2000);
    }
    review.onfocus = review.oninput = auto.onchange = confirm;
  }
  async function send(signal) {
    review.onfocus = review.oninput = auto.onchange = null;
    ensureIdle();
    const text = review.value.trim();
    if (!text) return pause();
    const tag = crypto.randomUUID().slice(0, 8);
    const prompt = promptFor(text, tag);
    show('Thinking…', 'Your microphone is off. Ending the call won’t cancel the chat.', 'Skip reply', pause);
    const accepted = await turns.completeTurn(prompt, [], { origin: chat });
    if (!current(signal)) return;
    if (!accepted) throw Error('Send not confirmed. Check your chat before trying again.');
    const until = Date.now() + 900000;
    const check = () => {
      if (!current(signal)) return;
      const reply = spokenReply(S.messages, prompt, tag);
      if (reply && !traces.runIsActive(S.activeRun)) return run(next => speak(next, reply));
      if (Date.now() >= until || (!traces.runIsActive(S.activeRun) && !S.sending && S.messages.some(m => m.content === prompt))) {
        show('Check your chat', 'No spoken summary was available.', 'Listen again', listen);
        return;
      }
      timer = setTimeout(check, 450);
    };
    check();
  }
  async function speak(signal, text) {
    show('Speaking', text, 'Interrupt', listen, 'Mute', pause);
    const audio = ctx;
    const response = await request('speak', text, signal);
    let next = 0;
    for await (const bytes of audioChunks(response)) {
      if (!current(signal)) return;
      const buffer = audio.createBuffer(1, bytes.length / 2, 24000);
      const samples = buffer.getChannelData(0);
      const pcm = new DataView(Uint8Array.from(bytes, ch => ch.charCodeAt(0)).buffer);
      for (let i = 0; i < samples.length; i++) samples[i] = pcm.getInt16(i * 2, true) / 32768;
      const sound = audio.createBufferSource();
      playing.add(sound);
      sound.onended = () => playing.delete(sound);
      sound.buffer = buffer;
      sound.connect(audio.destination);
      next = Math.max(next, audio.currentTime + .03);
      sound.start(next);
      next += buffer.duration;
    }
    if (!current(signal)) return;
    if (!next) throw Error('Desktop returned no audio.');
    const finish = () => {
      if (!current(signal)) return;
      if (playing.size) timer = setTimeout(finish, 100);
      else if (auto.checked) run(listen);
      else show('Your turn', 'Microphone off.', 'Talk again', listen);
    };
    finish();
  }
  document.querySelector('[data-desktop-voice]').onclick = () => {
    chat = S.currentId;
    window.FuseChatSpeak?.stop();
    dialog.showModal();
    S.generationSignal.addEventListener('abort', end, { once: true });
    run(connect);
  };
  el('end').onclick = end;
  dialog.oncancel = end;
  document.addEventListener('visibilitychange', () => { if (dialog.open && document.hidden) end(); });
  window.addEventListener('pagehide', end);
}
