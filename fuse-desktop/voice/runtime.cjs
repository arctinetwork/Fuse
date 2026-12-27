'use strict';

const { execFile } = require('node:child_process');
const { createHash } = require('node:crypto');
const { constants } = require('node:fs');
const fs = require('node:fs/promises');
const { join } = require('node:path');
const { promisify } = require('node:util');

const run = promisify(execFile);
const release = 'https://github.com/astral-sh/uv/releases/download/0.14.0/uv-x86_64-unknown-linux-gnu.tar.gz';
const checksum = '5ef099434875a9c9178db4c6d058b829f9b0619aaf9258ee38dec848acc216b9';

async function ready(data) {
  try {
    await fs.access(join(data, '.venv/bin/python'), constants.X_OK);
    const packages = join(data, '.venv/lib/python3.12/site-packages');
    await Promise.all(['faster_whisper', 'kokoro_onnx', 'onnxruntime', 'numpy'].map(name =>
      fs.access(join(packages, name, '__init__.py'), constants.R_OK)));
    return true;
  } catch { return false; }
}

// Only runs after an install action in the native manager. No system Python or sudo.
async function provision(data, runtime, report, signal) {
  signal.throwIfAborted();
  if (await ready(data)) return;
  await fs.mkdir(data, {recursive:true, mode:0o700});
  const temp = await fs.mkdtemp(join(data, '.provision-'));
  const archive = join(temp, 'uv.tar.gz');
  const env = {PATH:'/usr/bin:/bin', HOME:process.env.HOME, LANG:'C.UTF-8',
    UV_PYTHON_INSTALL_DIR:join(data,'.python'), UV_NO_CONFIG:'1', UV_NO_PROGRESS:'1', UV_NO_CACHE:'1'};
  const options = {cwd:data, env, signal, timeout:600000, maxBuffer:1024*1024};
  try {
    report('Downloading local speech runtime');
    await run('/usr/bin/curl', ['-q', '--proto', '=https', '--proto-redir', '=https', '-fsSL',
      '--max-time', '120', '--retry', '2', '--max-filesize', '40000000', '-o', archive, release], options);
    if (createHash('sha256').update(await fs.readFile(archive)).digest('hex') !== checksum) {
      throw Error('The runtime download did not match its checksum.');
    }
    const uv = join(temp,'uv-x86_64-unknown-linux-gnu/uv');
    await run('/usr/bin/tar', ['-xzf', archive, '-C', temp, 'uv-x86_64-unknown-linux-gnu/uv'], options);
    report('Preparing private Python runtime');
    await run(uv, ['venv', '--managed-python', '--python', '3.12.16', '--allow-existing', '.venv'], options);
    report('Installing speech dependencies');
    const python = join(data,'.venv/bin/python');
    await run(uv, ['pip','install','--python',python,'--only-binary',':all:',
      '-r',join(runtime,'engine/requirements.txt')], options);
    await run(uv, ['pip','check','--python',python], options);
    if (!await ready(data)) throw Error('Incomplete speech runtime.');
  } finally {
    await fs.rm(temp, {force:true, recursive:true});
  }
}

module.exports = {provision, ready};
