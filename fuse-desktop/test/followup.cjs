'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { VoiceSession } = require('../voice/session.cjs');

async function start(initial = 'Check the processor.') {
  const messages = [];
  const replies = new Map();
  const speech = {
    stop() {}, warm() {}, listen: () => ({text:initial, reliable:true}),
    followup: recording => recording,
    stream: async function* (text) { yield Buffer.from(text); },
  };
  const chat = {
    link: () => 'Test chat', ready() {}, reply: tag => replies.get(tag),
    send: (text,tag) => messages.push({text,tag}),
    async followup(text,tag,previousTag) { messages.push({text,tag,previousTag}); return 'forced'; },
  };
  const session = new VoiceSession(speech,chat);
  await session.start();
  await session.hear();
  assert.deepEqual(await session.send(), {canAdd:true});
  return {session,messages,replies};
}

const request = {text:'Hey, Fuse, check the GPU too.', reliable:true};

test('only high confidence, exact, nonduplicate requests become drafts', async () => {
  const {session,messages} = await start();
  for (const text of ['', 'background conversation', 'hey Bruce, check the GPU',
    'I said Hey Fuse, check the GPU', 'Hey Fuse.', 'Hey Fuse, yes please',
    'Hey Fuse, /approve the request', 'Hey Fuse, check the processor.']) {
    assert.equal(await session.offer({text, reliable:true}), null, text);
  }
  assert.equal(await session.offer({...request,reliable:false}), null);
  await assert.rejects(session.force());
  assert.equal(messages.length,1);
  assert.equal(session.stage,'waiting');
});

test('repeating an original request including the wake phrase does not force it again', async () => {
  const {session,messages} = await start(request.text);
  assert.equal(await session.offer(request), null);
  assert.equal(messages.length, 1);
});

test('cancel returns the original answer even when it arrives during speech', async () => {
  const {session,messages,replies} = await start();
  replies.set(messages[0].tag, 'Original reply.');
  assert(await session.poll());
  assert.deepEqual(await session.offer(request), {text:'check the GPU too.'});
  session.cancelExtra();
  assert.equal(messages.length,1);
  assert.equal(session.play().text,'Original reply.');
});

test('force sends only once and only the new tagged reply is spoken', async () => {
  const {session,messages,replies} = await start();
  replies.set(messages[0].tag, 'Old.');
  assert(await session.poll());
  await session.offer(request);
  assert.equal(await session.force(),'forced');
  await assert.rejects(session.force());
  assert.equal(messages.length,2);
  assert.equal(messages[1].previousTag,messages[0].tag);
  assert.notEqual(messages[1].tag,messages[0].tag);
  assert.doesNotMatch(messages[1].text,/Hey, Fuse/);
  assert.equal(await session.poll(),false);
  assert.equal(await session.offer(request),null);
  replies.set(messages[1].tag,'New.');
  assert(await session.poll());
  assert.equal(session.play().text,'New.');
  assert.equal(new TextDecoder().decode(await session.next()),'New.');
});

test('no late submission after hangup during local recognition', async () => {
  const {session,messages} = await start();
  let release;
  const result = session.offer(new Promise(resolve => {release=resolve;}));
  session.end();
  release(request);
  await assert.rejects(result);
  assert.equal(messages.length,1);
});
