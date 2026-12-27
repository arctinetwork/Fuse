(() => {
  'use strict';

  const byId = id => document.getElementById(id);
  const titles = {
    idle: 'Ready to talk', starting: 'Starting AI Voice', listening: 'Listening',
    transcribing: 'Transcribing', review: 'Review your message', preview: 'Sending shortly',
    thinking: 'Thinking', followup: 'Send now?', speaking: 'Fuse is speaking', paused: 'Paused',
    error: 'Voice interrupted', ended: 'Voice ended'
  };
  const canvas = document.querySelector('canvas');
  const ctx = canvas.getContext('2d');
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  let state = 'idle';
  let muted = false;
  let target = 0;
  let volume = 0;
  let phase = 0;
  let lastFrame = 0;
  let pending = false;
  let strength = .72;

  const picker = byId('appearance');
  const api = window.fuseCall;
  function applyStyle(style) {
    if (![...picker.options].some(option => option.value === style)) return;
    document.body.dataset.theme = style;
    picker.value = style;
    picker.title = 'Voice popup appearance: ' + style;
    paint();
    requestFrame();
  }
  if (api?.appearance) {
    api.onAppearance(applyStyle);
    api.appearance().then(pref => {
      if (!pref) return;
      picker.replaceChildren(...pref.styles.map(name => new Option(name, name)));
      picker.disabled = false;
      applyStyle(pref.style);
    });
    picker.addEventListener('change', async () => {
      const result = await api.appearance(picker.value).catch(() => null);
      applyStyle(result?.style || document.body.dataset.theme);
      if (!result || result.error) picker.title = 'Could not save the voice style.';
    });
  }

  function draw(time) {
    pending = false;
    if (document.hidden) return;
    if (!reduced.matches) requestFrame();
    const elapsed = time - lastFrame;
    if (!reduced.matches && elapsed < 32) return;
    lastFrame = time;
    const dt = Math.min(elapsed / 1000, .1);
    const busy = ['thinking', 'transcribing', 'starting'].includes(state);
    const active = state === 'speaking' || (['listening', 'thinking'].includes(state) && !muted);
    volume += ((active ? target : 0) - volume) * (1 - Math.exp(-dt * (target > volume ? 18 : 6)));
    if (reduced.matches) volume = 0;
    else phase += dt * ((busy ? 1.35 : active ? .88 : .42) + volume * 2);

    const quiet = muted || state === 'paused' || state === 'ended' || state === 'error';
    strength = quiet ? .1 : active ? .42 + volume * .78 : busy ? .48 : .72;
    paint();
  }

  function paint() {
    const width = canvas.clientWidth;
    const height = canvas.clientHeight;
    if (!width || !height || !canvas.width || !canvas.height) return;
    ctx.setTransform(canvas.width / width, 0, 0, canvas.height / height, 0, 0);
    ctx.clearRect(0, 0, width, height);
    window.drawVoiceArtwork(ctx, width, height, document.body.dataset.theme, phase, strength);
  }

  function requestFrame() {
    if (pending || document.hidden) return;
    pending = true;
    requestAnimationFrame(draw);
  }

  new ResizeObserver(() => {
    const ratio = Math.min(devicePixelRatio, 2);
    canvas.width = Math.round(canvas.clientWidth * ratio);
    canvas.height = Math.round(canvas.clientHeight * ratio);
    paint();
    requestFrame();
  }).observe(canvas);
  document.addEventListener('visibilitychange', requestFrame);
  reduced.addEventListener('change', requestFrame);

  function level(value) {
    target = Number.isFinite(value) ? Math.max(0, Math.min(1, value)) : 0;
  }

  function text(node, value) {
    if (node.textContent !== value) node.textContent = value;
  }

  function render(view) {
    state = view.state;
    muted = Boolean(view.muted);
    level(view.level);
    document.body.dataset.state = state;
    document.body.dataset.muted = String(muted);
    byId('demo').hidden = !view.demo;
    text(byId('privacy'), view.demo ? 'In live calls, text goes to the current chat.' : 'Text goes to the current chat.');
    byId('destination').hidden = !view.chat;
    text(byId('chat'), view.chat || '');
    byId('chat').title = view.chat || '';
    const micOff = muted && (state === 'paused' || state === 'listening');
    text(byId('status'), micOff ? 'Mic muted' : titles[state]);
    byId('detail').hidden = !view.detail;
    text(byId('detail'), view.detail || '');
    byId('transcript').hidden = !view.caption;
    text(byId('speaker'), view.speaker || '');
    byId('speaker').dataset.fuse = String(view.speaker === 'Fuse');
    if (byId('caption').textContent !== view.caption) byId('caption').scrollTop = 0;
    text(byId('caption'), view.caption || '');

    const ready = ['idle', 'error', 'ended'].includes(state);
    byId('start').hidden = !ready;
    text(byId('start').querySelector('span'), state === 'idle' ? 'Start AI Voice' : 'Restart AI Voice');
    byId('end').hidden = ready;
    byId('mute').hidden = !['listening', 'paused', 'speaking', 'thinking'].includes(state);
    byId('mute').setAttribute('aria-pressed', String(muted));
    text(byId('mute').querySelector('span'), muted ? 'Unmute' : 'Mute');
    byId('interrupt').hidden = state !== 'speaking';
    byId('send').hidden = state !== 'review';
    byId('retry').hidden = !['review', 'preview', 'followup'].includes(state);
    text(byId('retry').querySelector('span'), state === 'review' ? 'Try again' : 'Cancel');
    requestFrame();
  }

  window.callSurface = { render, level };
  render({state: 'idle'});
})();
