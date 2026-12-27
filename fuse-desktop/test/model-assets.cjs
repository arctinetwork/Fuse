'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } = require('node:fs/promises');
const { join } = require('node:path');
const { tmpdir } = require('node:os');
const { catalog, inspect, install, remove } = require('../voice/model-assets.cjs');

async function scratch(t) {
  const dir = await mkdtemp(join(tmpdir(), 'fuse-models-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

test('inspection is offline, read-only and rejects unknown model ids', async t => {
  const dir = await scratch(t);
  const fetch = t.mock.method(globalThis, 'fetch', () => assert.fail('unexpected download'));
  assert.deepEqual(catalog.map(m => m.id), ['tiny.en', 'base.en', 'small.en', 'kokoro']);
  const state = await inspect(dir);
  for (const { id, name, bytes } of catalog) {
    assert.ok(name && Number.isSafeInteger(bytes) && bytes > 0);
    assert.deepEqual(state[id], { installed: false, bytes: 0 });
  }
  await assert.rejects(install(dir, '../outside'), /Unknown/);
  await assert.rejects(remove(dir, '__proto__'), /Unknown/);
  await assert.rejects(install(dir, 'base.en', null, AbortSignal.abort()), { name: 'AbortError' });
  assert.equal(fetch.mock.callCount(), 0);
  assert.deepEqual(await readdir(dir), []);
});

test('missing or corrupt download never replaces a previous file', async t => {
  const dir = await scratch(t);
  const target = join(dir, 'models/tiny.en');
  await mkdir(target, { recursive: true });
  await writeFile(join(target, 'config.json'), 'old');
  const fetch = t.mock.method(globalThis, 'fetch', url => {
    assert.match(url.href, /^https:\/\/huggingface\.co\/Systran\/faster-whisper-tiny\.en\/resolve\/[a-f0-9]{40}\/config\.json$/);
    return new Response(Buffer.alloc(2317));
  });
  await assert.rejects(install(dir, 'tiny.en'), /verification failed/);
  fetch.mock.mockImplementation(() => new Response(Buffer.alloc(2318)));
  await assert.rejects(install(dir, 'tiny.en'), /exceeds/);
  fetch.mock.mockImplementation(() => new Response(null, { status: 404 }));
  await assert.rejects(install(dir, 'tiny.en'), /404/);
  fetch.mock.mockImplementation(() => Response.redirect('https://example.org/other'));
  await assert.rejects(install(dir, 'tiny.en'), /redirect/);
  assert.equal(fetch.mock.callCount(), 4);
  assert.deepEqual(await readdir(target), ['config.json']);
  assert.equal(await readFile(join(target, 'config.json'), 'utf8'), 'old');
});

test('cancelling a stream removes partial data and stops the next request', async t => {
  const dir = await scratch(t);
  const controller = new AbortController();
  const fetch = t.mock.method(globalThis, 'fetch', (url, { signal }) => {
    assert.equal(url.hostname, 'github.com');
    assert.equal(signal, controller.signal);
    return { status: 200, body: (async function* () {
      yield Buffer.alloc(64);
      controller.abort();
      yield Buffer.alloc(64);
    })() };
  });
  const updates = [];
  await assert.rejects(install(dir, 'kokoro', value => updates.push(value), controller.signal), { name: 'AbortError' });
  assert.deepEqual(updates[0], { received: 0, total: 120575669 });
  assert.equal(fetch.mock.callCount(), 1);
  assert.deepEqual(await readdir(join(dir, 'models')), []);
});

test('removal preserves unrelated files, other models, runtime and symlinks', async t => {
  const dir = await scratch(t);
  const target = join(dir, 'models/small.en');
  const outside = join(dir, '.venv');
  await mkdir(target, { recursive: true });
  await mkdir(outside);
  await writeFile(join(outside, 'config.json'), 'runtime');
  await writeFile(join(target, 'model.bin'), 'incomplete');
  await writeFile(join(target, 'notes'), 'keep');
  await writeFile(join(dir, 'models/voices-v1.0.bin'), 'other model');
  await symlink(join(outside, 'config.json'), join(target, 'config.json'));
  await symlink(outside, join(dir, 'models/base.en'));
  await assert.rejects(install(dir, 'small.en'), /Unsafe/);
  await assert.rejects(install(dir, 'base.en'), { code: 'ENOTDIR' });
  await remove(dir, 'small.en');
  await remove(dir, 'base.en');
  assert.deepEqual((await readdir(target)).sort(), ['config.json', 'notes']);
  assert.equal(await readFile(join(target, 'config.json'), 'utf8'), 'runtime');
  assert.equal(await readFile(join(dir, 'models/voices-v1.0.bin'), 'utf8'), 'other model');
  assert.equal((await inspect(dir))['small.en'].installed, false);
});
