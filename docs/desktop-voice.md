# Voice calls from a phone using a desktop

Requires the modified Fuse web server **and** matching Fuse Desktop. The existing Home Screen web app is the phone client. No extension, phone model installation, or open desktop port is needed. This is separate from hosted dictation and Read aloud. Those controls are unchanged.

## Enable

1. Run the updated server, templates and static assets together. Set `DESKTOP_VOICE_ENABLED=true` in the server environment (default off). Use HTTPS. Forward `/speech/desktop` as a WebSocket and `/speech/desktop/*` as unbuffered HTTP to the same Fuse worker. Preserve the host and HTTPS scheme. No database migration. Do not expose the legacy loopback voice service.
2. In this Linux x64 Electron build, sign in to the same account and enable an installed recognition model and reply voice under **Appearance → Voice models**. Use the existing `FUSE_VOICE_DATA` path if your models live outside the default profile. Verify the machine alias in Fuse. Quit the app completely before launching it with these settings, for example from `fuse-desktop/`:

   ```sh
   FUSE_VOICE_ORIGIN=https://your-fuse.example FUSE_VOICE_HOST=studio-pc npm start
   ```

   Substitute the exact trusted server origin (no path or trailing slash) and the alias of this machine. Keep the app signed in and open on `/chat`. The isolated preload makes an outbound connection. One worker stays warm while connected. Opening the local voice panel or model manager takes priority and drops the remote connection. Close the panel and reconnect on the phone after changing models. Quit and launch without the two sharing variables to stop sharing.
3. Refresh Fuse on the phone. On iPhone use Safari → Share → Add to Home Screen → Open as Web App. On Android use Chrome → Install and create shortcut → Install, or use a normal browser tab. An existing shortcut should work without reinstalling.
4. Open an existing, idle chat with a selected chat model. Tap the waveform **Voice call** button. Check the displayed machine, recognition model and speaker. A connected assigned machine is selected automatically; otherwise choose an online machine explicitly. An override changes speech only, never the project or chat model. A chat switch ends the call.
5. Tap **Start call** and allow the mic. Pause to finish or tap **Finish** (30 seconds maximum). Review and send, or opt into hands-free sending of reliable transcripts after two seconds. Focus the transcript to stop the countdown. **Interrupt** stops playback and starts listening. **Mute** releases the microphone. **End call** does not cancel work submitted to the chat. Use typing for sensitive approvals. Keep the web app visible; hiding it ends capture and playback.

## Trust and limits

The phone sends each completed English utterance as mono 16 kHz WAV to Fuse. Fuse forwards it to the selected desktop and relays the transcript back. The phone submits the transcript with a per-turn playback marker via the normal chat flow. Only the matching short reply goes to Kokoro, which returns streamed 24 kHz PCM. If no marker is returned, read the written reply. Audio is not sent to a fallback speech service. The relay holds messages in memory, not on disk. Transcripts, instructions and replies are part of normal chat history.

HTTPS/WSS protects each connection, not end-to-end audio from the server. Use a trusted server. The desktop registers an owner-selected alias under a signed-in session, not hardware attestation by the machine connector. Only use trusted sessions on your account. One registration per enabled user-owned host and one speech operation per registration. Reconnection requires refreshing the machine selection; a new registration cannot silently inherit an active call. The web side uses the current chat user and CSRF protection; the desktop socket also checks the origin and rechecks session and host access.

## Offline checks

From the repository root with the server requirements, Node 22+, Google Chrome, Python Playwright, and a provisioned desktop model directory with `small.en` and Kokoro:

```sh
python -B -m unittest discover -s tests/voice -v
node --test fuse-desktop/test/provider.cjs
export FUSE_VOICE_DATA=/absolute/path/to/voice-data
scratch=$(mktemp -d)
export FUSE_TEST_WAV="$scratch/question.wav"
"$FUSE_VOICE_DATA/.venv/bin/python" -IB fuse-desktop/test/synthetic.py "$FUSE_TEST_WAV"
python -B tests/voice/browser.py
```

The browser test uses an isolated Chrome profile and synthetic mic. It checks all three composer layouts, then exercises real speech models with a simulated chat turn, account, and Electron window. It does not verify mobile Safari, Android hardware, a live reverse proxy or production sign-in.
