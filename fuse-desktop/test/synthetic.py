"""Build one offline smoke-test recording with enough silence for endpoint detection."""
import io
from pathlib import Path
import sys
import wave

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / 'voice-runtime' / 'engine'))
from speech import Speech

prompt = sys.argv[2] if len(sys.argv) > 2 else 'Could you check whether the build finished successfully?'
sound = Speech().speak(prompt.encode('utf-8'))
with wave.open(io.BytesIO(sound)) as source, wave.open(sys.argv[1], 'wb') as target:
    target.setparams(source.getparams())
    target.writeframes(bytes(24000) + source.readframes(source.getnframes()) + bytes(120000))
