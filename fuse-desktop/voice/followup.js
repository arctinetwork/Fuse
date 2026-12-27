// Local candidate capture only. A sound reaching this meter is never a send decision.
class FollowupMic {
  constructor(audio, level) {
    this.audio = audio;
    this.level = level;
    this.closed = false;
    this.recordingSpeech = false;
    this.clip = null;
    this.noise = .004;
  }

  async open() {
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: {channelCount: 1, echoCancellation: true, noiseSuppression: true}, video: false,
    });
    if (this.closed) {
      stream.getTracks().forEach(t => t.stop());
      return;
    }
    this.stream = stream;
    this.input = this.audio.createMediaStreamSource(stream);
    this.analyser = this.audio.createAnalyser();
    this.analyser.fftSize = 2048;
    this.input.connect(this.analyser);
    this.meter = new Float32Array(this.analyser.fftSize);
    this.record();
    this.clock = setInterval(() => this.tick(), 50);
  }

  record() {
    this.started = performance.now();
    this.voiced = this.quiet = 0;
    this.recordingSpeech = false;
    const recorder = this.recorder = new MediaRecorder(this.stream);
    const parts = [];
    recorder.ondataavailable = event => { if (event.data.size) parts.push(event.data); };
    recorder.onerror = () => this.stop();
    recorder.onstop = () => {
      if (this.closed || this.recorder !== recorder) return;
      if (!this.duration) return this.stop();
      this.clip = {data: new Blob(parts), duration: this.duration};
      this.release();
    };
    recorder.start();
  }

  tick() {
    if (this.closed || this.recorder.state !== 'recording') return;
    this.analyser.getFloatTimeDomainData(this.meter);
    let energy = 0;
    for (const sample of this.meter) energy += sample * sample;
    const rms = Math.sqrt(energy / this.meter.length);
    this.level(Math.min(1, rms * 10));
    const now = performance.now();
    if (!this.recordingSpeech) {
      if (rms > Math.max(.012, this.noise * 3.2)) this.voiced++;
      else {
        this.voiced = 0;
        this.noise = Math.min(.025, .85 * this.noise + .15 * rms);
      }
      if (this.voiced >= 5) {
        this.recordingSpeech = true;
        this.onset = now;
      }
    } else {
      this.quiet = rms < Math.max(.007, this.noise * 1.8) ? this.quiet + 1 : 0;
      if (this.quiet >= 16) {
        // Retain the initial syllable even though the energy detector takes 250 ms to arm.
        this.duration = (now - this.onset) / 1000 + .7;
        this.recorder.stop();
        return;
      }
    }
    // Bound memory for long tool runs. Discard sustained noise and overlong speech.
    if ((!this.voiced && now - this.started >= 20000) ||
        (this.recordingSpeech && now - this.onset >= 15000)) {
      this.recorder.stop();
      try { this.record(); } catch { this.stop(); }
    }
  }

  release() {
    clearInterval(this.clock);
    this.input?.disconnect();
    this.analyser?.disconnect();
    this.stream?.getTracks().forEach(track => track.stop());
    this.level(0);
  }

  stop() {
    this.closed = true;
    this.clip = null;
    this.recordingSpeech = false;
    if (this.recorder?.state === 'recording') this.recorder.stop();
    this.release();
  }
}
