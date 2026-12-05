#!/usr/bin/env bash
# Install and start the VOICEVOX engine (CPU, Linux x86_64) without Docker, from the official Docker Hub image.
#   bash setup_voicevox.sh [install_dir]      default install_dir: $HOME/voicevox
# Then the engine listens on http://127.0.0.1:50021 (check: curl -s --noproxy '*' http://127.0.0.1:50021/version).
# Needs network access to auth.docker.io, registry-1.docker.io and the Docker Hub blob CDN. About 1-2 GB download.
set -euo pipefail
DIR="${1:-$HOME/voicevox}"
REPO="voicevox/voicevox_engine"
TAG="${VOICEVOX_TAG:-cpu-amd64-ubuntu24.04-latest}"
mkdir -p "$DIR"
if curl -s --noproxy '*' http://127.0.0.1:50021/version >/dev/null 2>&1; then echo "VOICEVOX already running"; exit 0; fi
if [ ! -x "$DIR/opt/voicevox_engine/run" ]; then
  TOKEN=$(curl -fsSL "https://auth.docker.io/token?service=registry.docker.io&scope=repository:$REPO:pull" | python3 -c 'import sys,json;print(json.load(sys.stdin)["token"])')
  ACCEPT='application/vnd.oci.image.index.v1+json,application/vnd.docker.distribution.manifest.list.v2+json,application/vnd.oci.image.manifest.v1+json,application/vnd.docker.distribution.manifest.v2+json'
  curl -fsSL -H "Authorization: Bearer $TOKEN" -H "Accept: $ACCEPT" "https://registry-1.docker.io/v2/$REPO/manifests/$TAG" > "$DIR/manifest.json"
  # a multi-arch index points to per-platform manifests: take linux/amd64
  if python3 -c 'import json,sys; sys.exit(0 if "manifests" in json.load(open(sys.argv[1])) else 1)' "$DIR/manifest.json"; then
    DIGEST=$(python3 -c 'import json,sys; m=json.load(open(sys.argv[1])); print(next(x["digest"] for x in m["manifests"] if x.get("platform",{}).get("architecture")=="amd64"))' "$DIR/manifest.json")
    curl -fsSL -H "Authorization: Bearer $TOKEN" -H "Accept: $ACCEPT" "https://registry-1.docker.io/v2/$REPO/manifests/$DIGEST" > "$DIR/manifest.json"
  fi
  # the engine is in the largest layer (opt/voicevox_engine/...)
  LAYERS=$(python3 -c 'import json,sys; m=json.load(open(sys.argv[1])); print(" ".join(l["digest"] for l in sorted(m["layers"], key=lambda l: -l["size"])))' "$DIR/manifest.json")
  for L in $LAYERS; do
    echo "downloading layer $L"
    curl -fSL -H "Authorization: Bearer $TOKEN" "https://registry-1.docker.io/v2/$REPO/blobs/$L" -o "$DIR/layer.tar.gz"
    if tar -tzf "$DIR/layer.tar.gz" 2>/dev/null | grep '^opt/voicevox_engine/run$' >/dev/null; then  # no -q: avoid SIGPIPE under pipefail
      tar -xzf "$DIR/layer.tar.gz" -C "$DIR" opt/voicevox_engine && rm -f "$DIR/layer.tar.gz"; break
    fi
    rm -f "$DIR/layer.tar.gz"
  done
fi
[ -x "$DIR/opt/voicevox_engine/run" ] || { echo "engine not found in image layers" >&2; exit 1; }
cd "$DIR/opt/voicevox_engine"
nohup ./run --host 127.0.0.1 --port 50021 --cpu_num_threads 4 > "$DIR/engine.log" 2>&1 &
for i in $(seq 1 90); do
  if curl -s --noproxy '*' http://127.0.0.1:50021/version >/dev/null 2>&1; then echo "VOICEVOX $(curl -s --noproxy '*' http://127.0.0.1:50021/version) ready"; exit 0; fi
  sleep 2
done
echo "engine did not start; see $DIR/engine.log" >&2; exit 1
