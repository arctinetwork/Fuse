#!/usr/bin/env bash
set -euo pipefail
source_dir=$(cd -- "$(dirname -- "$0")" && pwd)
install_dir="${FUSE_VOICE_DATA:-$source_dir}"
mkdir -p -- "$install_dir"
cd -- "$install_dir"
export UV_PYTHON_INSTALL_DIR="$PWD/.python"
uv=.tools/bin/uv
if [[ ! -x $uv ]]; then
    python3 -m pip install --target .tools --no-warn-script-location uv==0.14.0
fi
if [[ ! -x .venv/bin/python ]]; then
    "$uv" venv --python 3.12.16 --managed-python .venv
fi
"$uv" pip install --python .venv/bin/python -r "$source_dir/requirements.txt"
"$uv" pip check --python .venv/bin/python
mkdir -p models/small.en
whisper=https://huggingface.co/Systran/faster-whisper-small.en/resolve/d1d751a5f8271d482d14ca55d9e2deeebbae577f
kokoro=https://github.com/thewh1teagle/kokoro-onnx/releases/download/model-files-v1.0
while read -r digest file; do
    if [[ -f $file ]] && printf '%s  %s\n' "$digest" "$file" | sha256sum -c --quiet; then
        continue
    fi
    case "$file" in
        models/small.en/*) source=$whisper ;;
        models/*) source=$kokoro ;;
        *) exit 1 ;;
    esac
    curl -fLsS --retry 3 -o "$file.part" "$source/${file##*/}"
    printf '%s  %s.part\n' "$digest" "$file" | sha256sum -c
    mv "$file.part" "$file"
done < "$source_dir/models.sha256"
