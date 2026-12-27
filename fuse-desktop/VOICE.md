# Opt-in desktop voice calls (Linux x86-64 preview)

Talk to the current conversation with local speech recognition and spoken summaries. The app doesn't switch models or act as a voice provider for the account. Mobile and web voice stay unchanged. The feature is off by default. No model weights, Python environment or new npm runtime dependencies are included in the app.

## Try it from source

Use a sandbox-capable Linux x86-64 desktop with Node 22+, npm, Python 3 with pip, Bash, curl and sha256sum. From `fuse-desktop/`:

```sh
npm ci
export FUSE_VOICE_DATA="${XDG_DATA_HOME:-$HOME/.local/share}/fuse-voice"
bash voice-runtime/engine/install-models.sh
npm start
```

Use a dedicated, trusted directory owned by your user. The installer downloads a managed Python runtime, pinned Python packages and about 579 MiB of models. It verifies model files against `voice-runtime/engine/models.sha256`. Keep the virtual environment on the machine that created it. The opt-in path must be absolute and contain `.venv/bin/python`. Quit Fuse and unset `FUSE_VOICE_DATA` before starting normally to turn off the preview. Voice mode requires Chromium sandbox support. Do not disable it.

1. In an existing chat with an empty draft, click **Voice** or press **Ctrl+Shift+Space**, then **Start AI Voice**. The microphone opens only after you start. Pick the model in Fuse as usual.
2. Pause after speaking. Confident English transcripts are sent after a two-second cancel window. Uncertain transcripts require review. Do not use voice as approval; confirm sensitive changes by typing.
3. The full answer stays in the chat. The panel speaks a short tagged reply, then resumes listening. Use Mute, Skip reply or End voice. Closing the panel does not recall sent messages or cancel work on the server.
4. While the panel shows **Mic on** during Thinking, say “Hey Fuse” followed by a short additional request. This can interrupt the current generation via the matching queue row's **Send now** action after preview. The wake phrase is not speaker identification. Use a quiet room or headset. No listening over playback or outside the call.
5. Change styles via **Appearance → Voice popup** or the panel's dropdown. The style stays on this device. Facet is the default.

## Scope and tradeoffs

The sandboxed local panel has narrow voice-only IPC; the remote website does not receive that bridge. The main process uses private pipes to a local Python worker. Raw audio stays local; normal transcripts and instructions for the spoken paragraph are submitted to the selected model and become part of chat history. No new server endpoint, database migration, account setting or hosted audio service is required.

The prototype uses the visible chat composer and per-turn summary markers rather than a new server protocol. It stops or waits on ambiguous controls, a changed conversation, drafts or missing markers. The optional `skill/fuse-call/SKILL.md` only describes the response format. Before general release, review the UI adapter, the interrupt policy, platform installers, dependency and model licensing, and replacing visible tags with a dedicated response field.

Model sources: [Faster-Whisper small.en](https://huggingface.co/Systran/faster-whisper-small.en/tree/d1d751a5f8271d482d14ca55d9e2deeebbae577f) and [Kokoro ONNX](https://github.com/thewh1teagle/kokoro-onnx/releases/tag/model-files-v1.0). See [isolated test instructions](test/README.md).
