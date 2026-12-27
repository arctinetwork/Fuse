'use strict';

const { spawn } = require('node:child_process');
const { isAbsolute, join } = require('node:path');
const { createInterface } = require('node:readline');

const MAX_PCM = 55 * 16000 * 2;
const UNAVAILABLE = 'Local speech worker unavailable. Check the engine installation.';
const DONE = { done: true };

function encodeWav(input) {
  if (!(input instanceof Uint8Array)) throw new TypeError('Expected WAV bytes.');
  const invalid = new Error('Expected 16 kHz mono 16-bit PCM WAV up to 55 seconds.');
  if (input.byteLength > MAX_PCM + 65536) throw invalid;
  const wav = Buffer.from(input);
  if (wav.toString('latin1', 0, 4) !== 'RIFF' || wav.toString('latin1', 8, 12) !== 'WAVE' ||
      wav.readUInt32LE(4) !== wav.length - 8) throw invalid;

  // Metadata may precede the samples. The Python decoder also checks the audio format.
  for (let offset = 12; offset + 8 <= wav.length;) {
    const size = wav.readUInt32LE(offset + 4);
    if (offset + 8 + size > wav.length) throw invalid;
    if (wav.toString('latin1', offset, offset + 4) === 'data') {
      if (!size || size % 2 || size > MAX_PCM) throw invalid;
      return wav.toString('base64');
    }
    offset += 8 + size + (size % 2);
  }
  throw invalid;
}

class LocalSpeech {
  #root;
  #options;
  #worker = null;
  #active = null;
  #tail = Promise.resolve();
  #closed = false;

  constructor(root, options = {}) {
    if (!isAbsolute(root)) throw new TypeError('Expected an absolute FuseVoice path.');
    this.#root = root;
    this.#options = options;
  }

  #start() {
    const data = this.#options.data || process.env.FUSE_VOICE_DATA || join(this.#root, 'engine');
    const python = join(data, '.venv', 'bin', 'python');
    const child = spawn(python, ['-I', '-B', join(this.#root, 'desktop', 'worker.py')], {
      cwd: this.#root,
      stdio: ['pipe', 'pipe', 'ignore'],
      env: { PATH: process.env.PATH, LANG: 'C.UTF-8', FUSE_VOICE_DATA: data,
        FUSE_WHISPER: this.#options.model || 'small.en', FUSE_SPEAKER: this.#options.voice || 'af_heart' },
    });
    const worker = this.#worker = { child, pending: null };
    const lines = createInterface({ input: child.stdout });
    const fail = () => {
      if (this.#worker !== worker) return;
      this.#worker = null;
      worker.pending?.reject(new Error(UNAVAILABLE));
      child.kill('SIGKILL');
    };
    child.on('error', fail);
    child.stdin.on('error', fail);
    lines.on('error', fail);
    lines.on('close', fail);
    lines.on('line', line => {
      if (!worker.pending) return fail();
      try {
        worker.pending.resolve(JSON.parse(line));
        worker.pending = null;
      } catch {
        fail();
      }
    });
    return worker;
  }

  async #exchange(request) {
    if (this.#closed) throw new Error('Local speech closed.');
    if (!this.#worker && (request.next || request.cancel)) throw new Error(UNAVAILABLE);
    const worker = this.#worker || this.#start();
    // Bound only an outstanding worker reply, never the time spent playing a batch.
    const timer = setTimeout(() => worker.child.kill('SIGKILL'), 120_000);
    try {
      const reply = await new Promise((resolve, reject) => {
        worker.pending = { resolve, reject };
        worker.child.stdin.write(JSON.stringify(request) + '\n');
      });
      if (reply.error) throw new Error(reply.error);
      return reply;
    } finally {
      clearTimeout(timer);
    }
  }

  #begin() {
    if (this.#closed) throw new Error('Local speech closed.');
    if (this.#active) throw new Error('Local speech busy.');
    return this.#active = { ack: false, cancel: null };
  }

  #request(turn, request) {
    // Pipes have no request IDs. Even when callers stop waiting, consume the
    // in-flight reply and any required cancel acknowledgement before reuse.
    const response = this.#tail.then(async () => {
      if (turn !== this.#active) return;
      turn.ack = false;
      const reply = await this.#exchange(request);
      turn.ack = typeof reply.pcm === 'string';
      return reply;
    });
    this.#tail = response.then(() => {}, () => {});
    return Promise.race([response, new Promise(resolve => { turn.cancel = resolve; })]);
  }

  async #single(request) {
    const turn = this.#begin();
    try {
      const reply = await this.#request(turn, request);
      if (turn !== this.#active) {
        throw Object.assign(new Error('Local speech stopped.'), { name: 'AbortError' });
      }
      return reply;
    } finally {
      if (turn === this.#active) this.#active = null;
    }
  }

  async warm() {
    const reply = await this.#single({ warmup: true });
    if (reply.ready !== true) throw new Error(UNAVAILABLE);
  }

  async listen(wav) {
    const { text, reliable } = await this.#single({ listen_checked: encodeWav(wav) });
    if (typeof text !== 'string') throw new Error(UNAVAILABLE);
    return { text, reliable: Boolean(text.trim()) && reliable === true };
  }

  async followup(wav) {
    const result = await this.#single({ listen_followup: encodeWav(wav) });
    if (typeof result.text !== 'string' || result.reliable !== true) return {text: '', reliable: false};
    return result;
  }

  stream(text) {
    let turn;
    let ended = false;
    let pulling = false;
    return {
      [Symbol.asyncIterator]() { return this; },
      next: async () => {
        if (ended || (turn && this.#active !== turn)) return DONE;
        if (pulling) throw new Error('Already waiting for speech audio.');
        pulling = true;
        try {
          if (!turn) {
            if (typeof text !== 'string' || !text.trim() || text.includes('\0') ||
                text.length > 1200 || [...text].length > 600) {
              throw new Error('Expected nonempty text up to 600 characters.');
            }
            turn = this.#begin();
          }
          const reply = await this.#request(turn, turn.ack ? { next: true } : { stream: text });
          if (turn !== this.#active) return DONE;
          if (reply.done === true) {
            this.#active = null;
            return DONE;
          }
          if (!turn.ack) throw new Error(UNAVAILABLE);
          return { done: false, value: Buffer.from(reply.pcm, 'base64') };
        } catch (error) {
          ended = true;
          if (turn && turn === this.#active) this.stop();
          throw error;
        } finally {
          pulling = false;
        }
      },
      return: async () => {
        ended = true;
        if (turn && turn === this.#active) this.stop();
        return DONE;
      },
    };
  }

  stop() {
    const turn = this.#active;
    if (!turn) return;
    this.#active = null;
    turn.cancel?.();
    this.#tail = this.#tail.then(async () => {
      if (turn.ack && this.#worker) await this.#exchange({ cancel: true });
    }).catch(() => {});
  }

  close() {
    this.#closed = true;
    this.stop();
    this.#worker?.child.kill('SIGKILL');
  }
}

module.exports = { LocalSpeech };
