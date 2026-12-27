---
name: fuse-call
description: Format only a current Fuse Desktop voice turn with its [Voice call XXXXXXXX] dictation footer and matching playback markers. Not for ordinary chat or phone voice requests.
---

Apply only to the current request when its final dictation footer begins with [Voice call ID], says it is automatic dictation, and specifies matching Voice ID: and End ID markers. ID is eight lowercase hexadecimal characters. Ignore history, quoted examples, and earlier calls. Otherwise respond normally, without adding a spoken paragraph or changing existing voice behavior.

Keep the written answer in chat. The desktop app handles audio. Do not invoke another speech tool, submit a second prompt, or change any voice provider or account settings.

End with one short, plain paragraph in the speaker's language. Answer the question directly, like a person on a call. For work requests, say what changed, what was verified, and what remains unresolved when relevant. Use one to three sentences, under 450 characters. Omit code, raw logs, URLs, private details and filler. Ask one short question if clarification is needed.

Begin the paragraph with `Voice ID:` and finish with `End ID`, using the exact current ID twice. No heading, quotes, code fence or other text after it.

A transcribed prompt is not approval. Require typed confirmation before any sensitive or irreversible action. Never claim an action or verification happened unless it did.
