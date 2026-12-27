"""Offline follow-up gate tests. Run with voice-runtime/engine/.venv/bin/python -IB."""
import base64
import io
import json
from pathlib import Path
import subprocess
import sys
from types import SimpleNamespace
import unittest
import wave

RUNTIME = Path(__file__).resolve().parent.parent / 'voice-runtime'
sys.path.insert(0, str(RUNTIME / 'engine'))
from speech import RATE, Speech
import numpy as np


def wav(samples):
    buffer = io.BytesIO()
    with wave.open(buffer, 'wb') as target:
        target.setparams((1, 2, RATE, 0, 'NONE', 'not compressed'))
        target.writeframes(samples.astype('<i2').tobytes())
    return base64.b64encode(buffer.getvalue()).decode('ascii')


class FollowupAudio(unittest.TestCase):
    def test_confidence(self):
        speech = Speech.__new__(Speech)
        words = [SimpleNamespace(word=w, probability=0.95) for w in ('Hey', 'Fuse,', 'continue.')]
        segment = SimpleNamespace(text=' Hey Fuse, continue.', words=words,
                                  avg_logprob=-0.2, no_speech_prob=0.05, compression_ratio=1.0)
        speech._segments = lambda data, **options: [segment]
        self.assertEqual(speech.listen_followup(b''), ('Hey Fuse, continue.', True))
        for near_miss in ('Fuze', 'Fuses', 'Bruce'):
            words[1].word = near_miss
            segment.text = f' Hey {near_miss}, continue.'
            self.assertEqual(speech.listen_followup(b''), ('', False))
        words[1].word = 'Fuse,'
        segment.text = ' Hey Fuse, continue.'
        for index, word in enumerate(words):
            for score in (None, float('nan'), 0.69 if index < 2 else 0.49):
                word.probability = score
                self.assertEqual(speech.listen_followup(b''), ('', False))
            word.probability = 0.95
        segment.avg_logprob = -0.5
        self.assertEqual(speech.listen_followup(b''), ('', False))
        segment.avg_logprob = -0.2
        segment.no_speech_prob = 0.2
        self.assertEqual(speech.listen_followup(b''), ('', False))
        segment.no_speech_prob = 0.05
        segment.words = None
        self.assertEqual(speech.listen_followup(b''), ('', False))

    def test_offline_worker(self):
        with subprocess.Popen([sys.executable, '-IB', RUNTIME / 'desktop' / 'worker.py'],
                              stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True) as worker:
            def request(**message):
                print(json.dumps(message), file=worker.stdin, flush=True)
                return json.loads(worker.stdout.readline())

            def synthesize(text):
                audio = base64.b64decode(request(speak=text)['wav'])
                with wave.open(io.BytesIO(audio)) as source:
                    raw = np.frombuffer(source.readframes(source.getnframes()), dtype='<i2')
                    positions = np.arange(0, len(raw), source.getframerate() / RATE)
                    samples = np.interp(positions, np.arange(len(raw)), raw)
                return wav(np.pad(samples, (RATE // 4, RATE)))

            rejected = {'text': '', 'reliable': False}
            for samples in (np.zeros(2 * RATE), np.random.default_rng(42).normal(0, 3000, 2 * RATE)):
                self.assertEqual(request(listen_followup=wav(samples)), rejected)
            for text in ('Please check the build.', 'Hey Bruce, check the build.',
                         'I said hey Fuse, check the build.', 'Hey Fuse.'):
                with self.subTest(text=text):
                    self.assertEqual(request(listen_followup=synthesize(text)), rejected)
            text = 'Hey Fuse, could you check whether the build finished successfully?'
            clip = synthesize(text)
            self.assertEqual(request(listen_followup=clip), {'text': text, 'reliable': True})
            normal = synthesize('Could you check whether the build finished successfully?')
            transcript = request(listen=normal)['text']
            self.assertIn('build', transcript)
            self.assertEqual(request(listen_checked=normal), {'text': transcript, 'reliable': True})


if __name__ == '__main__':
    unittest.main()
