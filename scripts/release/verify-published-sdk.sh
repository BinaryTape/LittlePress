#!/usr/bin/env bash
set -euo pipefail

release="${1:?Expected the reviewed release directory}"
version="${2:?Expected the release version}"
script_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
registry="$script_dir/package-registry.py"
names="$script_dir/package-names.json"

python3 "$registry" maven "$release/maven.zip" "$version" --require-published
python3 "$registry" npm "$release/npm" "$version" --require-published
python3 "$registry" pypi "$release/pypi" "$version" --require-published

consumer="$(mktemp -d)"
trap 'rm -r -- "$consumer"' EXIT
npm_names="$(jq -er --arg version "$version" '.npm[] | . + "@" + $version' "$names")"
npm_packages=()
while IFS= read -r package; do
  npm_packages+=("$package")
done <<< "$npm_names"
npm install --prefix "$consumer" --ignore-scripts --no-audit --no-fund "${npm_packages[@]}"

# DSH supplies the plugin's @deepseek-ai peers at `dsh plugin add`; here the package must install
# from npm without them and carry its bundled entries.
plugin="$(jq -er '.dshPlugin' "$names")"
npm install --prefix "$consumer/dsh" --ignore-scripts --no-audit --no-fund --legacy-peer-deps "$plugin@$version"
for entry in dist/tool.js dist/local.js dist/server.js dist/client.js cordis.patch.yml; do
  test -s "$consumer/dsh/node_modules/$plugin/$entry"
done

project_names="$(jq -er --arg version "$version" '.pypi[].name | . + "==" + $version' "$names")"
uv_args=()
while IFS= read -r project; do
  uv_args+=(--with "$project")
done <<< "$project_names"
uv run --no-project --isolated --python 3.13 "${uv_args[@]}" python - "$names" <<'PY'
import importlib
import json
from pathlib import Path
import sys

for project in json.loads(Path(sys.argv[1]).read_text())["pypi"].values():
    importlib.import_module(project["import"])
PY
printf 'Verified public SDKs at %s for version %s.\n' "$(cat "$release/REVISION")" "$version"
