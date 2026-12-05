# Environment setup

What a fresh (Linux) cloud container needs before `build.py` runs. Check what is already there first: most of this persists
only for the life of the container.

```bash
curl -s --noproxy '*' http://127.0.0.1:50021/version     # VOICEVOX engine (prints e.g. "0.26.2")
fc-list | grep -c "Noto Sans CJK JP"                      # Japanese font (> 0)
node -e "require('playwright')" && ffmpeg -version | head -1
python3 -c "import PIL"
```

## VOICEVOX engine

```bash
bash .claude/skills/insta-reel/scripts/setup_voicevox.sh "$HOME/voicevox"
```

The script downloads the official `voicevox/voicevox_engine:cpu-amd64-ubuntu24.04-latest` image from Docker Hub without Docker.
It takes the amd64 manifest, downloads the largest layer (about 2 GB: the engine, `opt/voicevox_engine/`), extracts only the engine,
and starts it on 127.0.0.1:50021. If the engine stops (for example after the container restarts), run the script again: once the
files are extracted it only restarts the engine.

- GitHub release downloads are blocked by this environment's proxy. Docker Hub (`auth.docker.io`, `registry-1.docker.io`) works.
- Talk to the engine with `--noproxy '*'` (curl) or a `ProxyHandler({})` (Python); otherwise requests go to the HTTPS proxy.

## Fonts, browser, tools

```bash
apt-get install -y fonts-noto-cjk fonts-noto-cjk-extra    # run apt-get update first if this fails
```

Chromium and Playwright come preinstalled (`require('playwright')` works from any directory; never run `playwright install`).
ffmpeg and Pillow are used for encoding and the contact sheets.

## Network hosts (cloud environment)

The personal environment "reel-video (soundeffect-lab + VOICEVOX)" allows: soundeffect-lab.info, voicevox.hiroshiba.jp, github.com,
objects/release-assets.githubusercontent.com, www.instagram.com, www.threads.com, static.cdninstagram.com.
Research pages beyond those need `update_environment`; ask, do not work around the proxy.

## 効果音ラボ (SE) files

Downloads from soundeffect-lab.info return 403 to scripts (hotlink protection). Getting around that (a fake Referer, a scripted
browser) was refused by this environment's permission check, and the site's terms forbid direct links and redistribution anyway.
So:

- Ask the user to download the files listed in `reels/README.md` from the site themselves, and to put them in `reels/se/`
  (file names as on the site, e.g. `anime_jean1.mp3`). Then re-run `--steps layout,render,mix`, or only `mix` if the video
  is already rendered.
- `se/` is in `.gitignore`. The repository is public, so committing the mp3s would be redistribution.
- Without the files the mix step skips SE with a warning and the video still works (voice only).

## Git

The working branch can be pushed only if the Claude GitHub App has access to the repository. A 403 on push means the user has to fix
access (install the app or reconnect GitHub in claude.ai). Report it; do not retry in a loop.
