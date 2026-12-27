const { ipcRenderer } = require("electron");

// The site's accent lives in <html>'s inline style and data attributes; only
// the background reaches <meta name="theme-color">. Watching <html> lets the
// title bar and window icon follow an accent, wallpaper or light/dark change
// the moment it happens.
// Nothing is exposed to the page.
let timer = 0;
window.addEventListener("DOMContentLoaded", () => {
  for (const el of document.querySelectorAll("[data-desktop-only]")) el.hidden = false;
  new MutationObserver(() => {
    clearTimeout(timer);
    timer = setTimeout(() => ipcRenderer.send("site-theme"), 80);
  }).observe(document.documentElement, { attributes: true, attributeFilter: ["style", "data-chat-theme", "data-chat-backdrop", "data-chat-scheme"] });
});

// Add a local-only choice to both the Appearance sheet and Settings tab.
const voicePickers = [];
function showVoiceStyle(style) {
  for (const picker of voicePickers) picker.value = style;
}

async function placeVoiceStyle() {
  const templates = document.querySelectorAll('template[data-desktop-gpu]');
  const anchors = templates.length ? templates : document.querySelectorAll('.ap-section:has([data-chat-theme-swatches])');
  if (!anchors.length) return;
  const sections = Array.from(anchors, anchor => {
    const section = document.createElement('section');
    section.className = 'ap-section';
    section.dataset.search = 'voice popup animation microphone';
    section.hidden = true;
    anchor.before(section);
    return section;
  });
  const pref = await ipcRenderer.invoke('voice-appearance').catch(() => null);
  if (!pref) {
    for (const section of sections) section.remove();
    return;
  }
  for (const section of sections) {
    const intro = document.createElement('div');
    intro.className = 'ap-intro';
    const heading = document.createElement('h2');
    heading.textContent = 'Voice popup';
    const note = document.createElement('p');
    const description = 'Applies immediately on this computer only.';
    note.textContent = description;
    intro.append(heading, note);
    const body = document.createElement('div');
    body.className = 'ap-body';
    const picker = document.createElement('select');
    picker.setAttribute('aria-label', 'Voice popup');
    picker.dataset.voiceAppearance = '';
    for (const name of pref.styles) picker.add(new Option(name, name));
    picker.value = pref.style;
    voicePickers.push(picker);
    picker.addEventListener('change', async event => {
      if (!event.isTrusted || !pref.styles.includes(picker.value)) return;
      const saved = await ipcRenderer.invoke('voice-appearance', picker.value).catch(() => null);
      note.textContent = saved && !saved.error ? description : 'Could not save the voice style.';
      if (saved) showVoiceStyle(saved.style);
    });
    body.append(picker);
    section.append(intro, body);
    section.hidden = false;

    const models = document.createElement('section');
    models.className = 'ap-section';
    models.dataset.search = 'voice models speech recognition whisper kokoro download storage';
    const info = document.createElement('div');
    info.className = 'ap-intro';
    const title = document.createElement('h2');
    title.textContent = 'Voice models';
    const hint = document.createElement('p');
    hint.textContent = 'Set up speech recognition and spoken replies on this computer.';
    info.append(title, hint);
    const controls = document.createElement('div');
    controls.className = 'ap-body';
    const group = document.createElement('div');
    group.className = 'ap-filters';
    const manage = document.createElement('button');
    manage.type = 'button';
    manage.dataset.voiceModels = '';
    manage.textContent = 'Manage voice models';
    manage.setAttribute('aria-haspopup', 'dialog');
    manage.addEventListener('click', event => {
      if (event.isTrusted && manage.isConnected && models.contains(manage) && section.parentNode === models.parentNode &&
          manage.checkVisibility({visibilityProperty:true, opacityProperty:true})) {
        ipcRenderer.send('open-voice-models');
      }
    });
    group.append(manage);
    controls.append(group);
    models.append(info, controls);
    section.after(models);
  }
}
window.addEventListener('DOMContentLoaded', placeVoiceStyle);
ipcRenderer.on('voice-appearance-changed', (_event, style) => showVoiceStyle(style));

// Appearance › Use hardware acceleration (templates/_appearance_body.html), a
// template a browser never draws. main.js saves it and offers the restart.
async function placeGpuToggle() {
  const templates = document.querySelectorAll("template[data-desktop-gpu]");
  if (!templates.length) return;
  const state = await ipcRenderer.invoke("site-gpu-state").catch(() => null);
  if (!state) return;
  for (const template of templates) template.replaceWith(template.content.cloneNode(true));
  showGpuState(state);
}

function showGpuState({ on, forced }) {
  for (const input of document.querySelectorAll("[data-desktop-gpu-toggle]")) {
    input.checked = on;
    input.disabled = forced;
  }
  if (!forced) return;
  for (const note of document.querySelectorAll("[data-desktop-gpu-note]")) {
    note.textContent = "Off for this launch: Fuse was started with FUSE_DISABLE_GPU=1 or --disable-gpu.";
  }
}

window.addEventListener("DOMContentLoaded", placeGpuToggle);
ipcRenderer.on("gpu-state", (_event, state) => showGpuState(state));
document.addEventListener("change", (event) => {
  if (event.isTrusted && event.target.matches && event.target.matches("[data-desktop-gpu-toggle]")) ipcRenderer.send("site-gpu", event.target.checked);
});

// A clicked alert asks for the window: the page's window.focus() neither
// restores a minimized Electron window nor raises it over other apps.
window.addEventListener("fuse:raise", () => ipcRenderer.send("site-raise"));

// Tell main.js while a chat terminal has focus, so it lets the terminal
// have Ctrl+R, Alt+arrows and the menu's shortcuts.
let inTerminal = false;
function terminalFocus() {
  const el = document.activeElement;
  const now = Boolean(el && el.closest && el.closest("[data-terminal]"));
  if (now === inTerminal) return;
  inTerminal = now;
  ipcRenderer.send("site-terminal-focus", now);
}
document.addEventListener("focusin", terminalFocus);
document.addEventListener("focusout", () => setTimeout(terminalFocus, 0));

// The update toast's Restart button; main ignores it until an update is downloaded.
window.addEventListener("fuse:restart", () => {
  if (navigator.userActivation.isActive) ipcRenderer.send("site-restart");
});

// Change server (the site's sign-in page, load-error.html) and the connect
// page's form. [data-desktop-only] stays hidden in a browser.
document.addEventListener("click", (event) => {
  if (!event.isTrusted || !event.target.closest || !event.target.closest("[data-desktop-change-server]")) return;
  event.preventDefault();
  ipcRenderer.send("site-change-server");
});
document.addEventListener("submit", (event) => {
  if (!event.isTrusted || !navigator.userActivation.isActive) return;
  const form = event.target.closest("[data-desktop-connect]");
  if (!form) return;
  event.preventDefault();
  ipcRenderer.send("site-connect", form.elements.server.value);
});
