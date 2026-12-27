"""Local CPU speech models for the desktop worker."""

from contextlib import aclosing
import io
import logging
import os
import wave
from pathlib import Path

ROOT = Path(__file__).resolve().parent
MODELS = Path(os.environ.get('FUSE_VOICE_DATA', ROOT)) / 'models'
RATE = 16000
MAX_FRAMES = RATE * 60
MAX_CHARS = 600
os.environ.update(HF_HUB_OFFLINE='1', HF_HUB_DISABLE_TELEMETRY='1',
                  OMP_NUM_THREADS='4', OPENBLAS_NUM_THREADS='1')
logging.disable(logging.CRITICAL)


class BadInput(Exception):
    pass


class Speech:
    def __init__(self):
        import onnxruntime as ort
        from faster_whisper import WhisperModel
        from kokoro_onnx import Kokoro

        options = ort.SessionOptions()
        options.intra_op_num_threads = 4
        options.inter_op_num_threads = 1
        options.enable_cpu_mem_arena = False
        options.log_severity_level = 3
        session = ort.InferenceSession(str(MODELS / 'kokoro-v1.0.int8.onnx'),
                                       options, providers=['CPUExecutionProvider'])
        self.tts = Kokoro.from_session(session, str(MODELS / 'voices-v1.0.bin'))
        model = os.environ.get('FUSE_WHISPER', 'small.en')
        self.voice = os.environ.get('FUSE_SPEAKER', 'af_heart')
        if model not in ('tiny.en', 'base.en', 'small.en') or self.voice not in self.tts.get_voices():
            raise ValueError('Unknown local voice model or speaker')
        self.stt = WhisperModel(str(MODELS / model), device='cpu',
                                compute_type='int8', cpu_threads=4, local_files_only=True)

    @staticmethod
    def _text(data):
        try:
            text = data.decode('utf-8')
        except UnicodeDecodeError:
            raise BadInput('Expected UTF-8 text') from None
        if not text.strip() or len(text) > MAX_CHARS or '\x00' in text:
            raise BadInput('Expected nonempty text up to 600 characters')
        return text

    @staticmethod
    def _pcm(samples):
        import numpy as np

        return (np.clip(samples, -1, 1) * 32767).astype('<i2').tobytes()

    async def stream(self, data):
        text = self._text(data)
        chunks = self.tts.create_stream(text, voice=self.voice, lang='en-us',
                                        max_phoneme_length=80)
        try:
            async with aclosing(chunks):
                async for samples, rate in chunks:
                    if rate != 24000:
                        raise RuntimeError('Unexpected synthesis sample rate')
                    yield self._pcm(samples)
        except ValueError:
            raise BadInput('Unable to pronounce text') from None

    def speak(self, data):
        text = self._text(data)
        try:
            samples, rate = self.tts.create(text, voice=self.voice, lang='en-us')
        except ValueError:
            raise BadInput('Unable to pronounce text') from None
        buffer = io.BytesIO()
        with wave.open(buffer, 'wb') as wav:
            wav.setparams((1, 2, rate, 0, 'NONE', 'not compressed'))
            wav.writeframes(self._pcm(samples))
        return buffer.getvalue()

    def _segments(self, data, **options):
        import numpy as np

        try:
            with wave.open(io.BytesIO(data), 'rb') as wav:
                count = wav.getnframes()
                if (wav.getparams()[:3] != (1, 2, RATE) or not 0 < count <= MAX_FRAMES
                        or wav.getcomptype() != 'NONE'):
                    raise BadInput('Expected 16 kHz mono 16-bit PCM WAV up to 60 seconds')
                pcm = wav.readframes(count + 1)
                if len(pcm) != count * 2:
                    raise BadInput('Incomplete WAV data')
        except (wave.Error, EOFError, ValueError, RuntimeError):
            raise BadInput('Invalid WAV file') from None
        audio = np.frombuffer(pcm, dtype='<i2').astype(np.float32) / 32768
        segments, _ = self.stt.transcribe(audio, language='en', beam_size=1, temperature=0.0,
                                          vad_filter=True, condition_on_previous_text=False,
                                          **options)
        return segments

    def listen(self, data):
        return ''.join(s.text for s in self._segments(data)).strip()

    @staticmethod
    def _reliable(segment):
        # Stricter than Whisper's decoding thresholds: one suspect segment
        # requires review of the whole prompt, not deletion of that segment.
        score = getattr(segment, 'avg_logprob', None)
        silence = getattr(segment, 'no_speech_prob', None)
        ratio = getattr(segment, 'compression_ratio', None)
        return (all(type(value) in (int, float) for value in (score, silence, ratio))
                and -0.55 <= score <= 0 and 0 <= silence <= 0.25 and 0 < ratio <= 2.0)

    def listen_checked(self, data):
        segments = list(self._segments(data))
        text = ''.join(s.text for s in segments).strip()
        return text, any(c.isalnum() for c in text) and all(self._reliable(s) for s in segments)

    def listen_followup(self, data):
        # Decode without a prompt: never suggest the wake phrase to Whisper.
        segments = list(self._segments(data, word_timestamps=True, vad_parameters={
            'threshold': 0.7, 'min_speech_duration_ms': 320,
            'min_silence_duration_ms': 600, 'speech_pad_ms': 250,
        }))
        words = []
        for segment in segments:
            if (not self._reliable(segment) or segment.avg_logprob < -0.45
                    or segment.no_speech_prob > 0.15 or not getattr(segment, 'words', None)):
                return '', False
            for word in segment.words:
                score = getattr(word, 'probability', None)
                minimum = 0.70 if len(words) < 2 else 0.50
                if (not isinstance(score, (int, float)) or isinstance(score, bool)
                        or not minimum <= score <= 1):
                    return '', False
                words.append(word.word.strip().lower().rstrip('.,!?;:'))

        text = ''.join(s.text for s in segments).strip()
        prefix = [part.lower().rstrip('.,!?;:') for part in text.split(maxsplit=2)[:2]]
        if (prefix != ['hey', 'fuse'] or words[:2] != prefix
                or not any(c.isalnum() for word in words[2:] for c in word)):
            return '', False
        return text, True
