# Opt-in desktop voice calls (Linux x86-64 preview)

Talk to the current conversation with local speech recognition and spoken summaries. By default, calls stay on this device. For opt-in sharing with your phone, see [desktop-backed web calls](../docs/desktop-voice.md). The feature is off by default. No model weights, Python environment or new npm runtime dependencies are included in the app.

## Voice model manager

Open **Appearance → Voice models → Manage voice models** from the settings page or the chat Appearance sheet. This is the only management UI. The Voice panel's dropdown changes visuals only. Close the voice panel before changing models. The manager changes only this desktop’s speech models, not the chat LLM or account-wide settings. If you explicitly enable web calls, that desktop also uses its selected models for those calls.

Choose **Set up** for Tiny (fastest), Base (balanced), or Small (recommended for accuracy). Initial setup provisions a private Python 3.12 runtime, dependencies, the chosen English Faster-Whisper model and the shared Kokoro voice pack. Network access is required for setup only. Model files are verified with pinned SHA-256 checksums. Watch progress, cancel a transfer, switch installed recognition models, pick a reply voice, or disable voice without removing downloads. Removing the active recognition model or shared Kokoro turns local voice off. The storage total counts managed model files, excluding the runtime.

The manager uses the desktop profile's voice-models folder by default. Existing installations with an absolute FUSE_VOICE_DATA directory can reuse it. Keep that directory trusted and private. The live voice panel receives a fixed model selection at launch, never installation permissions.

## Try it from source

Use Node 22+ and npm in a sandbox-capable Linux x86-64 desktop environment. The packaged setup flow requires curl and tar. No system Python installation is needed.

```sh
cd fuse-desktop
npm ci
npm start
```

Use the Appearance manager above to opt in. The legacy install script is provided for developers and offline test fixtures, not required for desktop setup.

1. In an existing chat with an empty draft, click **Voice** or press **Ctrl+Shift+Space**, then **Start AI Voice**. The microphone opens only after you start. Pick the model in Fuse as usual.
2. Pause after speaking. Confident English transcripts are sent after a two-second cancel window. Uncertain transcripts require review. Do not use voice as approval; confirm sensitive changes by typing.
3. The full answer stays in the chat. The panel speaks a short tagged reply, then resumes listening. Use Mute, Skip reply or End voice. Closing the panel does not recall sent messages or cancel work on the server.
4. While the panel shows **Mic on** during Thinking, say “Hey Fuse” followed by a short additional request. This can interrupt the current generation via the matching queue row's **Send now** action after preview. The wake phrase is not speaker identification. Use a quiet room or headset. No listening over playback or outside the call.
5. Change styles via **Appearance → Voice popup** or the panel's dropdown. The style stays on this device. Facet is the default.

## Scope and tradeoffs

The sandboxed local panel has narrow voice-only IPC; the remote website does not receive that bridge. The main process uses private pipes to a local Python worker. In desktop-only mode, raw audio stays local; normal transcripts and instructions for the spoken paragraph are submitted to the selected model and become part of chat history. Desktop-only calls require no server changes. Optional web calls relay recordings and spoken responses through the Fuse server over HTTPS/WSS.

The prototype uses the visible chat composer and per-turn summary markers rather than a new server protocol. It stops or waits on ambiguous controls, a changed conversation, drafts or missing markers. The optional `skill/fuse-call/SKILL.md` only describes the response format. Before general release, review the UI adapter, the interrupt policy, platform installers, dependency and model licensing, and replacing visible tags with a dedicated response field.

Model sources: [Faster-Whisper small.en](https://huggingface.co/Systran/faster-whisper-small.en/tree/d1d751a5f8271d482d14ca55d9e2deeebbae577f) and [Kokoro ONNX](https://github.com/thewh1teagle/kokoro-onnx/releases/tag/model-files-v1.0). See [isolated test instructions](test/README.md).
