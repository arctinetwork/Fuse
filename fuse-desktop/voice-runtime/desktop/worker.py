"""Run the existing speech models in their own Python environment over private pipes."""
import asyncio
import base64
from contextlib import aclosing
import json
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / 'engine'))
from speech import BadInput, Speech


def send(result):
    print(json.dumps(result), flush=True)


async def stream(speech, text):
    async with aclosing(speech.stream(text.encode('utf-8'))) as chunks:
        async for pcm in chunks:
            send({'pcm': base64.b64encode(pcm).decode('ascii')})
            # Don't pull more audio until the player accepts this batch.
            line = sys.stdin.readline()
            if not line or 'next' not in json.loads(line):
                break
    return {'done': True}


def main():
    speech = Speech()
    for line in sys.stdin:
        request = json.loads(line)
        try:
            if 'warmup' in request:
                result = {'ready': True}
            elif 'listen' in request:
                result = {'text': speech.listen(base64.b64decode(request['listen']))}
            elif 'listen_checked' in request:
                text, reliable = speech.listen_checked(base64.b64decode(request['listen_checked']))
                result = {'text': text, 'reliable': reliable}
            elif 'listen_followup' in request:
                text, reliable = speech.listen_followup(base64.b64decode(request['listen_followup']))
                result = {'text': text, 'reliable': reliable}
            elif 'stream' in request:
                # Wait for any in-flight inference to finish before reusing Speech.
                result = asyncio.run(stream(speech, request['stream']))
            else:
                audio = speech.speak(request['speak'].encode('utf-8'))
                result = {'wav': base64.b64encode(audio).decode('ascii')}
        except BadInput as exc:
            result = {'error': str(exc)}
        except Exception:
            result = {'error': 'The local model could not process this request.'}
        send(result)


if __name__ == '__main__':
    main()
