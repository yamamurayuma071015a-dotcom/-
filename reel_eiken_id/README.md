# 英検 本人確認リール（1080×1920 / 約65秒）

- 台本・キャプション案：[台本.md](台本.md)
- 完成動画：`reel_eiken_id.mp4`（効果音なし版。効果音ラボの音は再配布禁止のためリポジトリに含めていません）
- 表紙用画像：`cover.png`
- 配色・ロゴは Instagram @education_nst_0131（NST+）に合わせています（`src/assets/logo.jpg` はアカウントのアイコン）

## 作り直す手順

必要なもの：ffmpeg、Node.js + Playwright（Chromium）、Python 3、Noto Sans CJK JP フォント、
VOICEVOX エンジン（`http://127.0.0.1:50021` で起動）。

```bash
cd reel_eiken_id
# 1. ナレーション（青山龍星 ノーマル = style 13、話速 1.25）
python3 src/tts.py src/lines.json build/voice 1.25
# 2. タイムライン（セリフの位置・字幕・効果音のタイミング）
python3 src/timeline.py src/lines.json build/voice/tts_manifest.json build/timeline.json
# 3. 映像（src/reel.html を1フレームずつ書き出し）
node src/render.js build/timeline.json build/video_noaudio.mp4
# 4. 音のミックス（効果音ラボの mp3 を se/ に置くと自動で入る。無ければ声だけ）
python3 src/mix.py build/timeline.json build/voice se build/video_noaudio.mp4 reel_eiken_id.mp4
```

効果音のファイル名と使う場所は [台本.md](台本.md) の「効果音について」を見てください。
セリフや字幕を変えるときは `src/lines.json`（`tts` が読み上げ用、`sub` が字幕。`[[ ]]` で囲むと赤字）を編集して 1 から実行します。

## クレジット

- 音声：VOICEVOX:青山龍星（動画内と投稿文に記載が必要）
- 効果音：効果音ラボ（クレジット任意）
