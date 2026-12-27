'use strict';

const {LocalSpeech} = require('./local-speech.cjs');
const {VoiceSession} = require('./session.cjs');

// The renderer can request a turn, not choose a destination or supply a prompt.
function commands(root, chat, options) {
  let call = null;
  const end = () => {
    call?.close();
    call = null;
  };
  return {
    canRecord: () => call?.stage === 'ready' || (call?.stage === 'waiting' && call.canAdd),
    methods: Object.freeze({
      info: () => ({demo: !chat}),
      start: async () => {
        end();
        call = new VoiceSession(new LocalSpeech(root, options), chat);
        return call.start();
      },
      ready: () => call.ready(),
      hear: wav => call.hear(wav),
      send: () => call.send(),
      poll: () => call.poll(),
      play: () => call.play(),
      offer: wav => call.offer(wav),
      cancelExtra: () => call.cancelExtra(),
      force: () => call.force(),
      discard: () => call.discard(),
      next: () => call.next(),
      finishReply: () => call.finishReply(),
      end,
    }),
  };
}
module.exports = {commands};
