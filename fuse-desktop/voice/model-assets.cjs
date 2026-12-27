'use strict';

const { createHash, randomUUID } = require('node:crypto');
const { constants: { O_DIRECTORY, O_NOFOLLOW }, createReadStream } = require('node:fs');
const { lstat, mkdir, open, rename, unlink } = require('node:fs/promises');
const { isAbsolute, join, normalize } = require('node:path');

function asset(name, bytes, sha256) {
  return { name, bytes, sha256 };
}

function whisper(id, revision, config, weights) {
  return {
    id, name: `Faster-Whisper ${id}`, directory: id,
    source: `https://huggingface.co/Systran/faster-whisper-${id}/resolve/${revision}`,
    files: [config, weights,
      asset('tokenizer.json', 2128466, '929c5252409436dce1b38a75d1abbcb5e132d170d8e324e4e04ed915fa2d22df'),
      asset('vocabulary.txt', 422309, 'ff77588746d3a2595d32ab5b69ffd7b95ce2441ac57533cb66fc3eb575a115cf'),
    ],
  };
}

const models = [
  whisper('tiny.en', '0d3d19a32d3338f10357c0889762bd8d64bbdeba',
    asset('config.json', 2317, '14b1b421a90349bc551b881461426b561a874049cb9e4c4864f2ca384f6a7cc5'),
    asset('model.bin', 75537502, '1a5afae06a4db91c975c9a9d78be5cc110ee4ea022ad57d55492e4550e936b2a')),
  whisper('base.en', '3d3d5dee26484f91867d81cb899cfcf72b96be6c',
    asset('config.json', 2227, 'f3bc3821e9fc76a27bae538e11ae5b677dcdd352b4600429ce7951d398569aeb'),
    asset('model.bin', 145216508, '2a166925539a16005f14ff328359f9b9adb9dc4fb631bb3b227526862e93e2ef')),
  whisper('small.en', 'd1d751a5f8271d482d14ca55d9e2deeebbae577f',
    asset('config.json', 2657, '666a9605530ac1f61fa8177f3702b4dacec9966749e42610839fcc32661d5fae'),
    asset('model.bin', 483545366, '62b2a45b05ee59acb4a5341b33ee35e041395d378d418a18acfe4c9e768ee37a')),
  {
    id: 'kokoro', name: 'Kokoro v1.0 (INT8)', directory: '',
    source: 'https://github.com/thewh1teagle/kokoro-onnx/releases/download/model-files-v1.0',
    files: [
      asset('kokoro-v1.0.int8.onnx', 92361271, '6e742170d309016e5891a994e1ce1559c702a2ccd0075e67ef7157974f6406cb'),
      asset('voices-v1.0.bin', 28214398, 'bca610b8308e8d99f32e6fe4197e7ec01679264efed0cac9140fe9c29f1fbf7d'),
    ],
  },
];

function totalBytes(model) {
  return model.files.reduce((sum, file) => sum + file.bytes, 0);
}

const catalog = models.map(model => ({ id: model.id, name: model.name, bytes: totalBytes(model) }));

function lookup(id) {
  const model = models.find(item => item.id === id);
  if (!model) throw new Error('Unknown voice model.');
  return model;
}

// Linux: anchor each step to an open directory. A path swapped for a symlink
// during a download must not redirect the final rename or cleanup.
async function inDirectory(dataDir, model, create, action) {
  if (!isAbsolute(dataDir)) throw new Error('Voice data path must be absolute.');
  const parts = join(normalize(dataDir), 'models', model.directory).split('/').filter(Boolean);
  let dir = await open('/', O_DIRECTORY);
  const current = () => `/proc/self/fd/${dir.fd}`;
  try {
    for (const part of parts) {
      const path = join(current(), part);
      let next;
      try {
        next = await open(path, O_DIRECTORY | O_NOFOLLOW);
      } catch (error) {
        if (!create && ['ENOENT', 'ELOOP', 'ENOTDIR'].includes(error.code)) return;
        if (error.code !== 'ENOENT') throw error;
        try {
          await mkdir(path, { mode: 0o700 });
        } catch (err) {
          if (err.code !== 'EEXIST') throw err;
        }
        next = await open(path, O_DIRECTORY | O_NOFOLLOW);
      }
      await dir.close();
      dir = next;
    }
    return await action(current());
  } finally {
    await dir.close();
  }
}

async function stat(path) {
  try {
    return await lstat(path, { bigint: true });
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
}

const verified = new Map();
async function valid(path, file, info, signal) {
  if (!info?.isFile() || info.size !== BigInt(file.bytes)) return false;
  const stamp = `${info.dev}:${info.ino}:${info.mtimeNs}:${info.ctimeNs}`;
  if (verified.get(file) === stamp) return true;
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path, { flags: O_NOFOLLOW, signal })) hash.update(chunk);
  if (hash.digest('hex') !== file.sha256) return false;
  verified.set(file, stamp);
  return true;
}

async function inspect(dataDir) {
  const result = {};
  for (const model of models) {
    let bytes = 0, verifiedFiles = 0;
    await inDirectory(dataDir, model, false, async dir => {
      for (const file of model.files) {
        const path = join(dir, file.name);
        const info = await stat(path);
        if (info?.isFile()) bytes += Number(info.size);
        if (await valid(path, file, info)) verifiedFiles++;
      }
    });
    result[model.id] = { installed: verifiedFiles === model.files.length, bytes };
  }
  return result;
}

async function fetchAsset(source, name, signal) {
  let url = new URL(`${source}/${name}`);
  for (let hop = 0; hop <= 5; hop++) {
    signal.throwIfAborted();
    const response = await fetch(url, { redirect: 'manual', signal });
    if (response.status === 200 && response.body) return response.body;
    await response.body?.cancel();
    const location = response.headers.get('location');
    if (!location || response.status < 300 || response.status >= 400) {
      throw new Error(`Failed to download ${name} (HTTP ${response.status}).`);
    }
    url = new URL(location, url);
    const allowed = url.hostname === 'huggingface.co' || url.hostname.endsWith('.hf.co') ||
      url.hostname === 'release-assets.githubusercontent.com';
    if (!allowed || url.protocol !== 'https:' || url.port) break;
  }
  throw new Error(`Unexpected download redirect for ${name}.`);
}

async function download(model, file, path, progress, signal) {
  const temp = `${path}.${randomUUID()}.part`;
  const output = await open(temp, 'wx', 0o600);
  try {
    try {
      const hash = createHash('sha256');
      let size = 0;
      const body = await fetchAsset(model.source, file.name, signal);
      for await (const chunk of body) {
        signal.throwIfAborted();
        size += chunk.length;
        if (size > file.bytes) throw new Error(`${file.name} exceeds expected size.`);
        hash.update(chunk);
        await output.writeFile(chunk);
        progress(size);
      }
      if (size !== file.bytes || hash.digest('hex') !== file.sha256) {
        throw new Error(`Voice model verification failed for ${file.name}.`);
      }
    } finally {
      await output.close();
    }
    signal.throwIfAborted();
    await rename(temp, path);
  } catch (error) {
    await unlink(temp);
    throw error;
  }
}

async function install(dataDir, id, onProgress, signal = new AbortController().signal) {
  const model = lookup(id);
  const total = totalBytes(model);
  let received = 0;
  let lastUpdate = 0;
  function progress(bytes) {
    const now = Date.now();
    if (bytes === 0 || now - lastUpdate >= 100) {
      onProgress?.({ received: received + bytes, total });
      lastUpdate = now;
    }
    signal.throwIfAborted();
  }
  signal.throwIfAborted();
  progress(0);
  await inDirectory(dataDir, model, true, async dir => {
    for (const file of model.files) {
      signal.throwIfAborted();
      const path = join(dir, file.name);
      const info = await stat(path);
      if (info && !info.isFile()) throw new Error(`Unsafe voice model path: ${file.name}.`);
      if (!await valid(path, file, info, signal)) {
        signal.throwIfAborted();
        await download(model, file, path, progress, signal);
      }
      received += file.bytes;
      progress(0);
    }
  });
}

async function remove(dataDir, id) {
  const model = lookup(id);
  await inDirectory(dataDir, model, false, async dir => {
    for (const file of model.files) {
      const path = join(dir, file.name);
      if ((await stat(path))?.isFile()) await unlink(path);
      verified.delete(file);
    }
  });
}

module.exports = { catalog, install, inspect, remove };
