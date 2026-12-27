'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const {randomUUID} = require('node:crypto');
const assets = require('./model-assets.cjs');
const runtime = require('./runtime.cjs');

const voices = ['af_heart', 'af_bella', 'af_nova', 'af_sarah', 'af_sky', 'am_adam', 'am_echo', 'am_liam', 'am_michael', 'am_onyx']
  .map(id => ({id, name: id.slice(3, 4).toUpperCase() + id.slice(4)}));
const knownVoice = id => voices.some(row => row.id === id);
const recognition = id => id !== 'kokoro' && assets.catalog.some(row => row.id === id);

class ModelManager {
  constructor({data, profile, root, existing, busy, changed}) {
    this.data = data;
    this.root = root;
    this.settings = path.join(profile, 'voice-models.json');
    this.busy = busy;
    this.changed = changed;
    this.prefs = {enabled: Boolean(existing), selected: 'small.en', voice: 'af_heart'};
    this.files = {};
    this.runtime = false;
    this.progress = null;
    this.error = null;
    this.running = false;
    this.controller = null;
  }

  get ready() {
    return this.runtime && !!this.files.kokoro?.installed && !!this.files[this.prefs.selected]?.installed;
  }

  get enabled() {
    return this.ready && this.prefs.enabled && !this.running;
  }

  options() {
    if (!this.enabled) throw Error('Local voice is not enabled.');
    return {data:this.data, model:this.prefs.selected, voice:this.prefs.voice};
  }

  state() {
    const models = assets.catalog.map(({id, name, bytes}) => ({
      id, name, bytes, stored:this.files[id]?.bytes || 0, installed:!!this.files[id]?.installed,
    }));
    return {...this.prefs, models, voices, ready:this.ready, enabled:this.ready && this.prefs.enabled,
      runtime:this.runtime, busy:this.busy(), progress:this.progress, error:this.error};
  }

  async scan() {
    this.files = await assets.inspect(this.data);
    this.runtime = await runtime.ready(this.data);
  }

  async init() {
    try {
      const saved = JSON.parse(await fs.readFile(this.settings, 'utf8'));
      if (recognition(saved.selected) && knownVoice(saved.voice)) {
        this.prefs = {enabled:saved.enabled === true, selected:saved.selected, voice:saved.voice};
      } else this.prefs.enabled = false;
    } catch (err) {
      if (err.code !== 'ENOENT') this.prefs.enabled = false;
    }
    try { await this.scan(); }
    catch { this.error = 'Could not verify the local speech files. Check disk permissions.'; }
    this.changed(this.state());
  }

  async save(changes) {
    const prefs = {...this.prefs, ...changes};
    const temp = this.settings + '.' + randomUUID();
    await fs.writeFile(temp, JSON.stringify(prefs), {mode:0o600, flag:'wx'});
    await fs.rename(temp, this.settings);
    this.prefs = prefs;
  }

  async setup(id) {
    const {signal} = this.controller = new AbortController();
    const report = (label, received = 0, total = 0) => {
      this.progress = {id, label, received, total, cancellable:!signal.aborted};
      this.changed(this.state());
    };
    report('Checking local files');
    await runtime.provision(this.data, this.root, report, signal);
    for (const item of id === 'kokoro' ? [id] : ['kokoro', id]) {
      signal.throwIfAborted();
      const name = assets.catalog.find(entry => entry.id === item).name;
      await assets.install(this.data, item, ({received, total}) => report(name, received, total), signal);
    }
    signal.throwIfAborted();
    this.controller = null;
    this.progress = {id, label:'Verifying installed models', received:0, total:0, cancellable:false};
    this.changed(this.state());
    await this.scan();
    if (!this.runtime || !this.files.kokoro.installed || !this.files[id].installed) throw Error('Verification failed.');
    if (id !== 'kokoro') await this.save({selected:id, enabled:true});
  }

  cancel() {
    this.controller?.abort();
  }

  async command(action, value) {
    if (action === 'cancel') {
      this.cancel();
      if (this.progress) this.progress = {...this.progress, label:'Cancelling…', cancellable:false};
      return this.state();
    }
    if (this.running || this.busy()) throw Error('Finish the current operation or close the voice panel first.');
    const valid =
      (action === 'enable' && typeof value === 'boolean' && (!value || this.ready)) ||
      (action === 'voice' && knownVoice(value)) ||
      (action === 'select' && recognition(value) && this.runtime && this.files.kokoro?.installed && this.files[value]?.installed) ||
      (['remove', 'install'].includes(action) && assets.catalog.some(item => item.id === value));
    if (!valid) throw Error('Invalid voice model operation.');
    this.running = true;
    this.error = null;
    try {
      if (action === 'install') await this.setup(value);
      if (action === 'remove') {
        if (value === 'kokoro' || value === this.prefs.selected) await this.save({enabled:false});
        await assets.remove(this.data, value);
        await this.scan();
      }
      if (action === 'enable') await this.save({enabled:value});
      if (action === 'select') await this.save({selected:value, enabled:true});
      if (action === 'voice') await this.save({voice:value});
    } catch (err) {
      this.error = this.controller?.signal.aborted ? 'Setup cancelled. Completed files can be reused.' :
        err.code === 'ENOSPC' ? 'Not enough free space. Free some storage and retry.' :
        action === 'install' ? 'Setup failed. Check your connection and available disk space, then retry.' :
        'Could not update local voice settings. Check disk permissions.';
      try { await this.scan(); } catch { this.files = {}; }
    } finally {
      this.controller = null;
      this.running = false;
      this.progress = null;
      this.changed(this.state());
    }
    return this.state();
  }
}

module.exports = { ModelManager };
