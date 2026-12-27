// The microphone and playback live only in this trusted local window.
(() => {
  'use strict';
  const api = window.fuseCall;
  const ui = window.callSurface;
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
  let view = {state:'idle', muted:false, detail:'Auto-send after preview. While waiting, say “Hey Fuse” to add a request.'};
  let generation = 0, mic = null, analyser = null, audio = null, sampleClock, preview, safety;
  const playing = new Set();
  let extraMic = null, cancelExtra = null;
  function stopWatch() {
    extraMic?.stop();
    extraMic = null;
  }
  const render = (state, detail='', caption='', speaker='') => {
    view = {...view, state, detail, caption, speaker};
    ui.render(view);
  };
  const fail = (id, detail) => {
    if (generation === id) end(detail, 'error');
  };
  const safely = (id, promise) => promise.catch(() => fail(id, 'Check your microphone, speech engine and chat. Nothing is retried.'));
  function closeMic() {
    clearInterval(sampleClock);
    mic?.getTracks().forEach(track => track.stop());
    mic = null;
    analyser?.disconnect();
    analyser = null;
    ui.level(0);
  }
  function silence() {
    clearInterval(sampleClock);
    analyser?.disconnect();
    analyser = null;
    for (const node of playing) node.stop();
    playing.clear();
    ui.level(0);
  }
  function end(detail = 'Listening stopped. Sent messages stay in the chat.', state = 'ended') {
    generation++;
    clearTimeout(preview);
    clearTimeout(safety);
    stopWatch();
    cancelExtra?.();
    closeMic();
    silence();
    audio?.close().catch(() => {});
    audio = null;
    api?.end().catch(() => {});
    view.muted = false;
    view.chat = '';
    render(state, detail);
  }
  function wav(samples) {
    const result = new Uint8Array(44 + samples.length * 2);
    const v = new DataView(result.buffer);
    for (const [i,s] of [[0,'RIFF'],[8,'WAVEfmt '],[36,'data']]) {
      result.set(new TextEncoder().encode(s),i);
    }
    for (const [i,n] of [[4,result.length-8],[16,16],[24,16000],[28,32000],[40,result.length-44]]) v.setUint32(i,n,true);
    for (const [i,n] of [[20,1],[22,1],[32,2],[34,16]]) v.setUint16(i,n,true);
    samples.forEach((value,i) => v.setInt16(44 + i*2,Math.max(-1,Math.min(1,value))*32767,true));
    return result;
  }
  async function transcribe(id, parts) {
    const decoder = new OfflineAudioContext(1, 1, 16000);
    const recording = await decoder.decodeAudioData(await new Blob(parts).arrayBuffer());
    if (id !== generation) return;
    if (recording.duration > 55) return end('Recording too long. Please use a shorter prompt.');
    const result = await api.hear(wav(recording.getChannelData(0)));
    if (id !== generation) return;
    if (result.stop) return end(result.confirmation ? 'Confirm actions by typing in Fuse.' : 'Stopped listening.');
    if (result.review) {
      render('review',result.repeated ? 'Repeated prompt. Send it again?' : 'Check what I heard before sending.',result.text,'You');
    } else {
      render('preview',view.demo ? 'Playing this back locally in 2 seconds.' : 'Sending in 2 seconds. Cancel to retry.',result.text,'You');
      preview = setTimeout(() => safely(id, submit(id)),2000);
    }
  }
  async function listen(id) {
    if (id !== generation) return;
    if (view.muted) return render('paused','Unmute to continue.');
    try {
      const deadline = performance.now() + 6000;
      while (id === generation && !(await api.ready())) {
        if (id !== generation) return;
        if (performance.now() >= deadline) {
          view.muted = true;
          return render('paused','Chat still busy. Unmute when ready.');
        }
        render('starting','Waiting for chat to finish syncing…');
        await wait(350);
      }
    } catch { return fail(id,'Check the selected chat, open dialogs and unsent drafts.'); }
    if (id !== generation) return;
    let stream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({audio:{channelCount:1, echoCancellation:true, noiseSuppression:true},video:false});
    } catch { return fail(id,'Allow microphone access for AI Voice, then try again.'); }
    if (id !== generation) { stream.getTracks().forEach(t => t.stop()); return; }
    mic = stream;
    const input = audio.createMediaStreamSource(stream);
    analyser = audio.createAnalyser();
    analyser.fftSize = 2048;
    input.connect(analyser);
    const meter = new Float32Array(analyser.fftSize);
    const recorder = new MediaRecorder(stream);
    const parts = [];
    let voiced = 0, quiet = 0, noise = .004, finished = false;
    const startTime = performance.now();
    recorder.ondataavailable = event => { if (event.data.size) parts.push(event.data); };
    recorder.onstop = () => {
      if (generation !== id) return;
      if (!finished) return fail(id,'Microphone disconnected.');
      safely(id, transcribe(id, parts));
    };
    recorder.onerror = () => fail(id,'Recording failed. Check your microphone.');
    recorder.start();
    render('listening','Pause when you finish speaking.');
    sampleClock = setInterval(() => {
      if (generation !== id || mic !== stream) return;
      analyser.getFloatTimeDomainData(meter);
      let energy = 0;
      for (const sample of meter) energy += sample * sample;
      const rms = Math.sqrt(energy / meter.length);
      ui.level(Math.min(1, rms * 10));
      if (voiced < 4) {
        if (rms > Math.max(.009,noise*3)) voiced++;
        else { voiced=0; noise=.85*noise + .15*rms; }
      } else quiet = rms < Math.max(.006,noise*1.8) ? quiet+1 : 0;
      const elapsed = performance.now()-startTime;
      if (elapsed > 54000 || (elapsed > 20000 && voiced<4)) return end('Listening timed out. No text was sent.');
      if (quiet >= 16) {
        finished = true;
        recorder.stop();
        closeMic();
        render('transcribing','On this device');
      }
    },50);
  }
  async function finish(id) {
    if (id !== generation) return;
    const last = view.last;
    const next = ++generation;
    silence();
    render('starting','Preparing the next turn…');
    try { await api.finishReply(); }
    catch { return fail(next,'Could not finish playback. Check the local voice engine.'); }
    if (generation !== next) return;
    if (last) return end('Ten turns complete. Restart AI Voice to continue.');
    await wait(280);
    safely(next,listen(next));
  }
  function previewExtra(text) {
    render('followup', 'Replaces the current reply in 2 seconds.', text, 'You');
    return new Promise(resolve => {
      const timeout = setTimeout(() => { cancelExtra = null; resolve(true); }, 2000);
      cancelExtra = () => { clearTimeout(timeout); cancelExtra = null; resolve(false); };
    });
  }

  async function awaitReply(id, request) {
    let {canAdd} = await request;
    let prompt = view.caption;
    let notice = 'Waiting for your selected model…';
    let arrived = false, nextPoll = 0, finishBy = 0;
    while (generation === id) {
      if (!arrived && performance.now() >= nextPoll) {
        arrived = await api.poll();
        if (generation !== id) return;
        nextPoll = performance.now() + 650;
        if (arrived) finishBy = performance.now() + 4000;
      }
      // Never play an answer into an open microphone. If a phrase already
      // started, allow it to finish without letting noise stall playback.
      if (arrived && (!extraMic?.recordingSpeech || performance.now() >= finishBy)) {
        stopWatch();
        return api.play();
      }
      if (canAdd && !view.muted && !extraMic && !arrived) {
        const watch = extraMic = new FollowupMic(audio, ui.level);
        try {
          await watch.open();
          if (generation !== id) return;
          if (watch === extraMic) render('thinking', 'Mic on · Say “Hey Fuse,” then add a request.', prompt, 'You');
        } catch { watch.stop(); }
      }
      if (extraMic?.closed) {
        stopWatch();
        canAdd = false;
        render('thinking', 'Follow-up mic unavailable. Waiting for reply.', prompt, 'You');
      }
      if (extraMic?.clip) {
        const watch = extraMic;
        const {data, duration} = watch.clip;
        watch.stop();
        render('thinking', 'Checking speech locally…', prompt, 'You');
        let offer;
        try {
          const ctx = new OfflineAudioContext(1, 1, 16000);
          const decoded = await ctx.decodeAudioData(await data.arrayBuffer());
          if (generation !== id) return;
          if (watch === extraMic) {
            const samples = decoded.getChannelData(0).subarray(-Math.ceil(duration * 16000));
            offer = await api.offer(wav(samples));
          }
        } catch { canAdd = false; }
        if (generation !== id) return;
        const discarded = watch !== extraMic || view.muted;
        stopWatch();
        if (offer) {
          const send = !discarded && await previewExtra(offer.text);
          if (generation !== id) return;
          if (!send) {
            await api.cancelExtra();
            notice = 'Follow-up cancelled. Waiting for reply.';
          } else {
            prompt = offer.text;
            render('thinking', 'Sending follow-up…', prompt, 'You');
            const delivery = await api.force();
            notice = delivery === 'queued' ? 'Follow-up queued. Check Fuse for Send now.' : 'Follow-up sent. Waiting for reply.';
            canAdd = false;
            arrived = false;
          }
        }
        if (generation !== id) return;
        render('thinking', view.muted ? 'Mic muted. Waiting for reply.' : notice, prompt, 'You');
        nextPoll = 0;
      }
      await wait(100);
    }
  }

  async function submit(id) {
    if (id !== generation || !['preview','review'].includes(view.state)) return;
    clearTimeout(preview);
    render('thinking',view.demo ? 'Local speech test' : 'Waiting for your selected model…',view.caption,'You');
    let reply;
    try { reply = await awaitReply(id, api.send()); }
    catch {
      if (generation === id) stopWatch();
      return fail(id,'Check the chat, draft or pending approval. No automatic retry.');
    }
    if (id !== generation) return;
    view.last = reply.last;
    render('speaking','',reply.text,'Fuse');
    analyser = audio.createAnalyser();
    analyser.connect(audio.destination);
    const meter = new Float32Array(analyser.fftSize);
    sampleClock = setInterval(() => {
      if (id !== generation || !analyser) return;
      analyser.getFloatTimeDomainData(meter);
      let power = 0;
      for (const sample of meter) power += sample*sample;
      ui.level(Math.min(1, Math.sqrt(power/meter.length)*6));
    },50);
    let at = audio.currentTime;
    while (id === generation) {
      const data = await api.next();
      if (id !== generation) return;
      if (!data) break;
      const pcm = new Int16Array(data.buffer, data.byteOffset, data.byteLength/2);
      const buffer = audio.createBuffer(1,pcm.length,24000);
      const samples = buffer.getChannelData(0);
      for (let i=0;i<pcm.length;i++) samples[i]=pcm[i]/32768;
      const node = audio.createBufferSource();
      node.buffer = buffer;
      node.connect(analyser);
      playing.add(node);
      node.onended = () => playing.delete(node);
      at = Math.max(at,audio.currentTime+.02);
      node.start(at);
      at += buffer.duration;
      if (at-audio.currentTime>7) await wait((at-audio.currentTime-4)*1000);
    }
    while (id === generation && playing.size) await wait(40);
    if (generation === id) safely(id,finish(id));
  }
  async function start(id) {
    render('starting','Preparing local speech…');
    audio = new AudioContext();
    await audio.resume();
    if (id !== generation) return;
    let info;
    try { info = await api.start(); }
    catch { return fail(id,'Open an idle chat with an empty draft and check the local speech setup.'); }
    if (id !== generation) return;
    Object.assign(view, info);
    safety = setTimeout(() => end('Voice time limit reached.'), 30*60*1000);
    await listen(id);
  }
  const click = (name, handler) => { document.getElementById(name).onclick = handler; };
  click('start', () => {
    if (!api || !['idle','error','ended'].includes(view.state)) return;
    const id = ++generation;
    safely(id,start(id));
  });
  click('retry', () => {
    if (view.state === 'followup') return cancelExtra?.();
    clearTimeout(preview);
    const id = ++generation;
    render('starting','Draft discarded');
    safely(id,api.discard().then(() => listen(id)));
  });
  click('send', () => safely(generation,submit(generation)));
  click('interrupt', () => { if (view.state==='speaking') safely(generation,finish(generation)); });
  click('end', () => end());
  click('mute', () => {
    view.muted = !view.muted;
    if (view.state==='thinking') {
      if (view.muted) stopWatch();
      render('thinking', view.muted ? 'Mic muted. Waiting for reply.' : 'Waiting for reply…', view.caption, 'You');
    } else if (view.state==='speaking') {
      ui.render({...view,detail:view.muted ? 'Mic will stay muted.' : ''});
    } else if (view.muted) {
      generation++;
      closeMic();
      render('paused','Unmute to continue.');
    } else {
      render('starting','Getting ready…');
      safely(generation,listen(generation));
    }
  });
  window.addEventListener('pagehide', () => end());
  window.addEventListener('keydown', e => {
    if (e.key === 'Escape' && !['idle','ended','error'].includes(view.state)) end();
    if (e.key === ' ' && view.state === 'speaking' && e.target === document.body) {
      e.preventDefault(); document.getElementById('interrupt').click();
    }
  });
  if (api) api.info().then(({demo}) => {
    view.demo = demo;
    if (view.state === 'idle') render('idle',demo ? 'Local echo test. Nothing is sent to a chat.' : view.detail);
  });
  else render('error','Open this panel from Fuse Desktop, not a browser tab.');
})();
