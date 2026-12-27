# Desktop voice smoke test

Run from `fuse-desktop/` in a disposable, sandboxed Linux Xvfb session after provisioning the runtime and exporting `FUSE_VOICE_DATA` as in [VOICE.md](../VOICE.md). Use the unpackaged app's Electron binary. Do not disable the sandbox.

```sh
scratch=$(mktemp -d /tmp/fuse-voice.XXXXXXXX)
XDG_CONFIG_HOME="$scratch" \
FUSE_TEST_WAV=/absolute/path/to/synthetic-sentence.wav \
FUSE_TEST_OUTPUT="$scratch/screenshots" \
  ./node_modules/electron/dist/electron test/electron.cjs
```

Set `XDG_CONFIG_HOME` **before** launching Electron. The test requires a directory under `/tmp` and creates a fresh profile inside it. Use a synthetic PCM WAV with one clear English question, a short lead-in and at least two seconds of trailing silence. Avoid stop or confirmation phrases. Omit `FUSE_TEST_OUTPUT` to skip `titlebar.png`, `listening.png` and `speaking.png`.

For the appearance suite, use a fresh `scratch` directory and run `test/appearance.cjs` instead of `test/electron.cjs` in the same isolated environment (no WAV needed). Repeat with `FUSE_TEST_RESTART=1` and the same `XDG_CONFIG_HOME`. This checks the Facet default, switching via both native Appearance sections and the popup, 10 rendered themes, minimum window geometry, closure and restart persistence.

Set `FUSE_TEST_TRANSIENT=1` for the two-turn regression: switch from Facet to Glide during capture; both replies start with a pending queue and a disabled editor. The test verifies playback, microphone recovery, no duplicate sends, preserved drafts, the compact popup bounds and the interruption/restart labels. It deliberately attempts a restart with a draft present to test the blocked state.

For the Send now regression, generate two distinct WAVs from the repository root:

```sh
py="$FUSE_VOICE_DATA/.venv/bin/python"
"$py" -IB test/synthetic.py "$scratch/first.wav" 'The quick brown fox jumps over the lazy dog.'
"$py" -IB test/synthetic.py "$scratch/add.wav" 'Hey Fuse, could you check whether the build finished successfully?'
"$py" -IB test/followup_audio.py -v
node --test test/followup.cjs
# With Playwright and its Chromium installed in a separate test environment:
python3 test/test_followup_composer.py -v
```

Use `FUSE_TEST_WAV="$scratch/first.wav"` and `FUSE_FOLLOWUP_WAV="$scratch/add.wav"` with the isolated Electron test. It checks one extra submission, one matching Send now action, zero direct Stop clicks, reply playback and rearming. Repeat with `FUSE_TEST_CANCEL=1` to check cancellation. Do not combine this scenario with `FUSE_TEST_TRANSIENT=1`.

The default test opens the real titlebar and call panel. The chat is a local HTTPS fixture; no server, account or real microphone is needed. Playback runs muted. A confident transcript sends automatically; if the panel requests review, the test presses Send. It verifies the tagged reply's spoken caption, resumed listening, hangup, panel close, a single submission matching the transcript, and an unchanged model. The watchdog fails after 120 seconds. Keep the temporary directory only as long as needed for inspection.

## Voice models

Run the Node asset and manager tests with Node 22+ and --test. Use the same isolated Xvfb environment as the Electron tests to run test/manager.cjs. Without FUSE_VOICE_DATA, this verifies the first-run controls; with a provisioned test directory, it verifies selection, enable/disable, both Appearance entry points and the in-call lockout. To verify persistence use FUSE_TEST_RESTART=1 on the same isolated profile. Optional FUSE_TEST_DOWNLOAD=1 (no FUSE_VOICE_DATA and a new scratch directory) downloads a real runtime, Tiny and Kokoro and removes the test copy of Tiny after confirmation.
