"use strict";

const { WebContentsView, session } = require("electron");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { commands } = require("./commands.cjs");
const { visibleChat } = require("./chat-adapter.cjs");

function createVoicePanel(contents, origin, root, options, onFailure) {
  const chat = visibleChat(contents, origin, root);
  const { methods, canRecord } = commands(root, chat, options);
  const page = path.join(__dirname, "call.html");
  const url = pathToFileURL(page).href;
  const resources = new Set(["call.html", "call.css", "styles.css", "artwork.js", "surface.js", "followup.js", "controller.js"].map(
    name => pathToFileURL(path.join(__dirname, name)).href));
  // Only the bundled panel gets voice IPC. The site stays in its own session.
  const isolated = session.fromPartition("local-voice-panel", { cache: false });
  isolated.webRequest.onBeforeRequest((details, respond) => respond({ cancel: !resources.has(details.url) }));
  const panel = new WebContentsView({ webPreferences: {
    session: isolated, sandbox: true, contextIsolation: true, nodeIntegration: false,
    preload: path.join(__dirname, "call-preload.cjs"),
  }});
  panel.setBackgroundColor("#080d17");
  const wc = panel.webContents;
  const local = sender => sender === wc && !wc.isDestroyed() && wc.getURL() === url;
  isolated.setPermissionCheckHandler((sender, permission, _origin, details) =>
    local(sender) && canRecord() && permission === "media" && details.isMainFrame !== false && details.mediaType === "audio");
  isolated.setPermissionRequestHandler((sender, permission, respond, details) => {
    respond(local(sender) && canRecord() && permission === "media" && details.isMainFrame !== false &&
      details.requestingUrl === url && details.mediaTypes?.length === 1 && details.mediaTypes[0] === "audio");
  });
  wc.setWindowOpenHandler(() => ({ action: "deny" }));
  wc.on("will-navigate", event => event.preventDefault());
  wc.on("will-attach-webview", event => event.preventDefault());
  for (const [name, handle] of Object.entries(methods)) {
    wc.ipc.handle("fuse-call:" + name, async (event, arg) => {
      if (!local(event.sender) || event.senderFrame !== wc.mainFrame) throw Error("Unexpected call source");
      try { return await handle(arg); }
      catch { throw Error("Voice operation failed"); }
    });
  }
  wc.on("did-start-navigation", methods.end);
  wc.once("render-process-gone", () => onFailure(panel));
  wc.once("destroyed", () => {
    methods.end();
    isolated.setPermissionCheckHandler(null);
    isolated.setPermissionRequestHandler(null);
    isolated.webRequest.onBeforeRequest(null);
  });
  wc.loadFile(page).catch(() => onFailure(panel));
  return panel;
}

module.exports = { createVoicePanel };
