'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {ModelManager} = require('../voice/model-manager.cjs');
const runtime = require('../voice/runtime.cjs');
const assets = require('../voice/model-assets.cjs');

async function fixture(t) {
  const data = await fs.mkdtemp(path.join(os.tmpdir(),'voice-manager-'));
  t.after(() => fs.rm(data,{force:true,recursive:true}));
  const installed = new Set();
  let busy = false, python = false;
  const updates = [];
  t.mock.method(runtime,'ready', async () => python);
  t.mock.method(runtime,'provision', async () => {python = true;});
  t.mock.method(assets,'inspect', async () => Object.fromEntries(assets.catalog.map(({id,bytes}) => [id,
    {installed:installed.has(id),bytes:installed.has(id)?bytes:0}])));
  t.mock.method(assets,'install', async (_dir,id,progress) => {
    progress({received:10,total:100});
    installed.add(id);
  });
  t.mock.method(assets,'remove', async (_dir,id) => installed.delete(id));
  const open = async () => {
    const manager = new ModelManager({data,root:data,profile:data,busy:()=>busy,changed:state=>updates.push(state)});
    await manager.init();
    return manager;
  };
  return {open,installed,updates,setBusy:value=>{busy=value;}};
}

test('opt-in setup, selection, storage and removal persist per desktop', async t => {
  const {open,installed,updates} = await fixture(t);
  let manager = await open();
  assert(!manager.enabled);
  await assert.rejects(manager.command('enable',true));
  await manager.command('install','base.en');
  assert.deepEqual([...installed],['kokoro','base.en']);
  assert.equal(manager.options().model,'base.en');
  assert(updates.some(s=>s.progress?.received===10));
  await manager.command('install','tiny.en');
  assert.equal(manager.options().model,'tiny.en');
  await manager.command('select','base.en');
  await manager.command('voice','am_michael');
  await manager.command('enable',false);
  manager = await open();
  assert(!manager.enabled);
  await manager.command('enable',true);
  assert.equal(manager.options().voice,'am_michael');
  assert.equal(manager.options().model,'base.en');
  await manager.command('remove','tiny.en');
  assert(manager.enabled);
  await manager.command('remove','kokoro');
  assert(!manager.enabled);
  assert(installed.has('base.en'));
  assert.throws(()=>manager.options());
  assert(!(await open()).enabled);
});

test('rejects arbitrary files, invalid voices, active calls and concurrent writes', async t => {
  const {open,setBusy} = await fixture(t);
  const manager = await open();
  for (const action of ['install','remove','select','voice','invalid']) {
    await assert.rejects(manager.command(action,'../other'));
  }
  setBusy(true);
  await assert.rejects(manager.command('install','base.en'));
  await assert.rejects(manager.command('remove','kokoro'));
  setBusy(false);
  const installing = manager.command('install','tiny.en');
  await assert.rejects(manager.command('voice','af_nova'));
  await installing;
  assert(manager.enabled);
});

test('cancelling a new download keeps the previous selected model', async t => {
  const {open} = await fixture(t);
  const manager = await open();
  await manager.command('install','base.en');
  const pending = manager.command('install','small.en');
  await manager.command('cancel');
  const state = await pending;
  assert.match(state.error,/cancelled/);
  assert.equal(state.progress,null);
  assert.equal(manager.options().model,'base.en');
});
