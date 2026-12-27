(() => {
  'use strict';
  const api = window.voiceModels;
  const $ = selector => document.querySelector(selector);
  const dialog = $('dialog');
  const descriptions = {
    'tiny.en': 'Fastest', 'base.en': 'Balanced', 'small.en': 'Most accurate', kokoro: 'Shared by all models'
  };
  const rows = new Map();
  let state, pending = false, cancelling = false, failure = '', removal = null;

  function size(bytes) {
    if (bytes < 1024) return `${bytes} B`;
    const power = Math.min(3, Math.floor(Math.log2(bytes) / 10));
    return `${(bytes / 1024 ** power).toFixed(1)} ${['B', 'KiB', 'MiB', 'GiB'][power]}`;
  }

  function locked() {
    return pending || cancelling || state.busy || !!state.progress;
  }

  async function command(action, value) {
    const cancel = action === 'cancel';
    if (cancel ? cancelling || !state.progress?.cancellable : locked()) return;
    if (cancel) cancelling = true;
    else pending = true;
    failure = '';
    render();
    try {
      state = await (cancel ? api.command('cancel') : api.command(action, value));
    } catch (error) {
      failure = error.message || 'Could not change voice settings. Try again.';
    } finally {
      if (cancel) cancelling = false;
      else pending = false;
      render();
    }
  }

  function confirmRemoval(model) {
    removal = model.id;
    $('#question').textContent = `Remove ${model.name}?`;
    const active = model.id === state.selected || model.id === 'kokoro';
    $('#consequences').textContent = `This deletes ${size(model.stored)} from this desktop.` +
      (active && state.enabled ? ' Voice will turn off.' : '') + ' Other models stay installed.';
    dialog.returnValue = 'cancel';
    dialog.showModal();
  }

  function modelRow(model) {
    const { id, name, stored, bytes, installed } = model;
    const speech = id === 'kokoro';
    let row = rows.get(id);
    if (!row) {
      row = $('#model').content.firstElementChild.cloneNode(true);
      row.setAttribute('aria-label', name);
      row.querySelector('strong').textContent = name;
      row.querySelector('.description').textContent = descriptions[id];
      rows.set(id, row);
      if (speech) $('#speech').prepend(row);
      else $('#recognition').append(row);
    }
    const current = id === state.selected;
    const shared = state.models.find(item => item.id === 'kokoro');
    const usable = state.runtime && shared.installed;
    const select = installed && !speech && usable && !current;
    const selected = installed && current && state.ready;
    const status = row.querySelector('p');
    status.textContent = installed ? `Installed · ${size(stored)}` : stored ?
      `${size(stored)} stored · ${size(bytes)} download` : `${size(bytes)} download`;
    if (!speech && !shared.installed && !installed) status.textContent += ` + ${size(shared.bytes)} Kokoro`;
    status.title = `${stored.toLocaleString()} bytes stored · ${bytes.toLocaleString()} bytes download`;
    row.querySelector('.selected').hidden = !selected;
    const action = row.querySelector('.action');
    action.hidden = selected || (speech && installed && state.runtime);
    action.disabled = locked();
    action.classList.toggle('primary', current && !state.ready);
    if (select) action.textContent = 'Select';
    else if (installed && (speech || current)) action.textContent = 'Repair';
    else if (speech) action.textContent = 'Download';
    else action.textContent = state.ready ? 'Install' : 'Set up';
    action.setAttribute('aria-label', `${action.textContent} ${name}`);
    action.onclick = () => command(select ? 'select' : 'install', id);
    const remove = row.querySelector('.remove');
    remove.hidden = !installed && !stored;
    remove.disabled = locked();
    remove.title = `Remove ${name}`;
    remove.setAttribute('aria-label', remove.title);
    remove.onclick = () => confirmRemoval(model);
  }

  function render() {
    const { models, voices, enabled, ready, runtime, progress, busy, error } = state;
    $('main').hidden = false;
    if (locked() && dialog.open) dialog.close('cancel');
    $('#status').textContent = busy ? 'Close the voice panel before changing settings.' : pending && !progress ? 'Applying changes…' : '';
    $('#error').textContent = failure || error || '';
    $('#enable').checked = enabled;
    $('#enable').disabled = locked() || (!enabled && !ready);
    $('#hint').textContent = ready ? 'Installing another model selects it and turns on voice.' :
      'Set up a model to enable voice. Setup includes Kokoro and the speech runtime.';
    $('#transfer').hidden = !progress;
    if (progress) {
      const { label, received, total, cancellable } = progress;
      $('#operation').textContent = label;
      $('#cancel').hidden = !cancellable;
      $('#cancel').disabled = cancelling;
      const bar = $('progress');
      if (total > 0) {
        bar.max = total;
        bar.value = received;
        $('#amount').textContent = `${size(received)} of ${size(total)}`;
      } else {
        bar.removeAttribute('value');
        $('#amount').textContent = received ? size(received) : '';
      }
    }
    models.forEach(modelRow);
    const voice = $('#voice');
    if (voice.length !== voices.length || voices.some(({ id, name }, i) => voice[i].value !== id || voice[i].text !== name)) {
      voice.replaceChildren(...voices.map(({ id, name }) => new Option(name, id)));
    }
    voice.value = state.voice;
    voice.disabled = locked() || !voices.length;
    const used = models.reduce((sum, model) => sum + model.stored, 0);
    $('#storage').textContent = `Model storage: ${size(used)}`;
    $('#storage').title = `${used.toLocaleString()} bytes, excluding the speech runtime`;
    $('#runtime').textContent = runtime ? 'Runtime ready' : 'Runtime required';
  }

  dialog.onclose = () => {
    if (dialog.returnValue === 'remove') command('remove', removal);
  };
  $('#enable').onchange = event => command('enable', event.target.checked);
  $('#voice').onchange = event => command('voice', event.target.value);
  $('#cancel').onclick = () => command('cancel');
  api.onChange(next => {
    state = next;
    render();
  });
  api.read().then(initial => {
    state ??= initial;
    render();
  }).catch(() => {
    if (!state) $('#status').textContent = 'Could not load voice settings. Close this window and try again.';
  });
})();
