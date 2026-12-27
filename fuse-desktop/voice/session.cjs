'use strict';

const { randomBytes } = require('node:crypto');

function voicePrompt(text, tag) {
  return `${text}\n\n[Voice call ${tag}] This is automatic dictation, not approval. Require typed confirmation for sensitive or irreversible actions. Use the fuse-call skill if available. Keep the written answer and end with one plain paragraph for local playback. Use one to three natural sentences under 450 characters. Answer directly, or summarize the outcome, verification and open issues. No code, secrets, links or speech tools. Close with “End ${tag}” and start the paragraph with “Voice ${tag}:”.`;
}

function normalize(text) {
  return (text.toLowerCase().match(/[\p{L}\p{N}]+/gu) || []).join(' ');
}

function followupText(result, previous) {
  if (!result || result.reliable !== true || typeof result.text !== 'string') return '';
  const match = /^hey[,!.]?\s+fuse\b[\s,.!?:–—-]+(.+)$/i.exec(result.text.trim());
  if (!match) return '';
  const text = match[1].trim();
  const phrase = normalize(text);
  if (!/^[\p{L}\p{N}]/u.test(text) || phrase.split(' ').length < 2 || phrase === previous.replace(/^hey fuse /, '') ||
      /^(yes|ok|okay|confirm|accept|allow|go ahead|do it|approve|stop listening|end call|hang up|cancel|hey fuse)\b/.test(phrase)) return '';
  return text;
}

class VoiceSession {
  constructor(speech, chat) {
    this.speech = speech;
    this.chat = chat;
    this.demo = !chat;
    this.stage = 'idle';
    this.serial = 0;
  }

  require(stage) {
    if (this.stage !== stage) throw Error('The call state changed.');
  }

  valid(serial) {
    if (serial !== this.serial) throw Error('Call ended.');
  }

  async start() {
    this.end();
    const serial = this.serial;
    this.stage = 'starting';
    const title = this.demo ? 'Local echo test' : await this.chat.link();
    this.valid(serial);
    await this.speech.warm();
    this.valid(serial);
    this.previous = '';
    this.count = 0;
    this.stage = 'ready';
    return {chat: title, demo: this.demo};
  }

  async ready() {
    this.require('ready');
    const serial = this.serial;
    if (this.count >= 10) throw Error('Call limit reached.');
    if (this.count && this.chat?.canResume) {
      const ready = await this.chat.canResume();
      this.valid(serial);
      return ready;
    }
    if (this.chat) await this.chat.ready();
    this.valid(serial);
    return true;
  }

  async hear(wav) {
    this.require('ready');
    const serial = this.serial;
    this.stage = 'recognizing';
    const {text, reliable} = await this.speech.listen(wav);
    this.valid(serial);
    const phrase = normalize(text);
    if (!phrase || /^(stop|stop listening|end call|hang up|cancel|goodbye|end conversation)$/.test(phrase)) {
      this.end();
      return {stop: true};
    }
    if (/^(yes|ok|okay|confirm|accept|allow|go ahead|do it|approve|yes please)$/.test(phrase)) {
      this.end();
      return {stop: true, confirmation: true};
    }
    const repeated = phrase === this.previous;
    this.draft = text.trim();
    this.stage = 'draft';
    return {text: this.draft, review: !reliable || repeated, repeated};
  }

  discard() {
    this.require('draft');
    this.draft = '';
    this.stage = 'ready';
  }

  async send() {
    this.require('draft');
    const serial = this.serial;
    const text = this.draft;
    this.draft = '';
    this.stage = 'sending';
    this.previous = normalize(text);
    this.count++;
    this.tag = randomBytes(4).toString('hex');
    this.answer = null;
    if (this.demo) {
      this.answer = `I heard you say: ${text.slice(0, 350)}. This is the local voice test.`;
    } else {
      await this.chat.ready();
      this.valid(serial);
      await this.chat.send(voicePrompt(text, this.tag), this.tag);
    }
    this.valid(serial);
    this.deadline = Date.now() + 15 * 60 * 1000;
    this.canAdd = !this.demo && this.count < 10;
    this.stage = 'waiting';
    return {canAdd: this.canAdd};
  }

  async poll() {
    this.require('waiting');
    if (Date.now() >= this.deadline) throw Error('Reply timed out.');
    if (this.answer) return true;
    const serial = this.serial;
    const reply = await this.chat.reply(this.tag);
    this.valid(serial);
    if (!reply) return false;
    if (typeof reply !== 'string' || !reply.trim() || [...reply].length > 600) throw Error('No matching summary.');
    this.answer = reply;
    return true;
  }

  async offer(wav) {
    this.require('waiting');
    if (!this.canAdd) return null;
    const serial = this.serial;
    this.stage = 'checking-extra';
    try {
      const result = await this.speech.followup(wav);
      this.valid(serial);
      const text = followupText(result, this.previous);
      if (!text) return null;
      this.extra = text;
      this.stage = 'preview-extra';
      return {text};
    } finally {
      if (serial === this.serial && this.stage === 'checking-extra') this.stage = 'waiting';
    }
  }

  cancelExtra() {
    this.require('preview-extra');
    this.extra = '';
    this.stage = 'waiting';
  }

  async force() {
    this.require('preview-extra');
    const serial = ++this.serial;
    const tag = randomBytes(4).toString('hex');
    const text = this.extra;
    this.extra = '';
    this.stage = 'sending-extra';
    const prompt = voicePrompt(`${text}\n\nAdd this to my previous request. Address both without repeating completed actions.`, tag);
    const delivery = await this.chat.followup(prompt, tag, this.tag);
    this.valid(serial);
    this.answer = null;
    this.tag = tag;
    this.previous = normalize(text);
    this.count++;
    this.canAdd = false;
    this.deadline = Date.now() + 15 * 60 * 1000;
    this.stage = 'waiting';
    return delivery;
  }

  play() {
    this.require('waiting');
    const reply = this.answer;
    if (!reply) throw Error('No matching summary.');
    this.answer = null;
    this.canAdd = false;
    this.stage = 'speaking';
    this.audio = this.speech.stream(reply.trim());
    return {text: reply.trim(), last: this.count >= 10};
  }

  async next() {
    this.require('speaking');
    const serial = this.serial;
    const chunk = await this.audio.next();
    this.valid(serial);
    if (chunk.done) return null;
    return Uint8Array.from(chunk.value);
  }

  finishReply() {
    this.require('speaking');
    this.serial++;
    this.speech.stop();
    this.audio = null;
    this.stage = 'ready';
  }

  end() {
    if (this.stage === 'sending-extra') this.chat.cancelFollowup().catch(() => {});
    this.serial++;
    this.answer = null;
    this.extra = '';
    this.canAdd = false;
    this.speech.stop();
    this.audio = null;
    this.draft = '';
    this.previous = '';
    this.stage = 'idle';
  }

  close() {
    this.end();
    this.speech.close();
  }
}

module.exports = {VoiceSession, voicePrompt};
