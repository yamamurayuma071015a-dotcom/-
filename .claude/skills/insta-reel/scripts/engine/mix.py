"""Mix narration (+ optional SE) on the timeline and mux with the rendered video.

usage: python3 mix.py <timeline.json> <voice_dir> <se_dir|-> <video_noaudio.mp4> <out.mp4>

SE files are looked up as <se_dir>/<file>.mp3 (e.g. anime_peta1.mp3, downloaded from 効果音ラボ).
Missing SE files are skipped with a warning, so the reel can be built voice-only.
"""
import json, os, subprocess, sys

tl = json.load(open(sys.argv[1], encoding="utf-8"))
voice_dir, se_dir, video, out = sys.argv[2], sys.argv[3], sys.argv[4], sys.argv[5]

inputs, filters, labels = [], [], []
for ln in tl["lines"]:
    i = len(inputs) // 2
    inputs += ["-i", os.path.join(voice_dir, ln["id"] + ".wav")]
    ms = int(round(ln["start"] * 1000))
    filters.append(f"[{i}:a]aresample=48000,aformat=channel_layouts=mono,highpass=f=70,adelay={ms}:all=1[v{i}]")
    labels.append(f"[v{i}]")
voice_n = len(labels)
filters.append("".join(labels) + f"amix=inputs={voice_n}:normalize=0:dropout_transition=0,"
               "acompressor=threshold=-18dB:ratio=2.5:attack=5:release=120,volume=1.0[voice]")

se_labels, missing = [], []
if se_dir != "-":
    for k, cue in enumerate(tl["se"]):
        f = os.path.join(se_dir, cue["file"] + ".mp3")
        if not os.path.exists(f):
            missing.append(cue["file"]); continue
        i = len(inputs) // 2
        inputs += ["-i", f]
        ms = int(round(max(0, cue["t"]) * 1000))
        filters.append(f"[{i}:a]aresample=48000,aformat=channel_layouts=mono,volume={cue['gain_db']}dB,adelay={ms}:all=1[s{k}]")
        se_labels.append(f"[s{k}]")
if missing:
    print("WARNING: SE not found, skipped:", sorted(set(missing)))

dur = tl["total"]
if se_labels:
    filters.append("".join(se_labels) + f"amix=inputs={len(se_labels)}:normalize=0:dropout_transition=0[se]")
    # duck SE slightly under the voice so narration stays clear
    filters.append("[voice]asplit=2[vm][vk]")
    filters.append("[se][vk]sidechaincompress=threshold=0.05:ratio=3:attack=10:release=200[sed]")
    filters.append("[vm][sed]amix=inputs=2:normalize=0:dropout_transition=0[mix]")
else:
    filters.append("[voice]anull[mix]")
filters.append(f"[mix]apad,atrim=0:{dur},loudnorm=I=-14:TP=-1.5:LRA=11,aresample=48000,aformat=channel_layouts=stereo[aout]")

# audio inputs come first (indices used above); the video is the last input
cmd = ["ffmpeg", "-y", "-loglevel", "error"] + inputs + ["-i", video, "-filter_complex", ";".join(filters),
       "-map", f"{len(inputs)//2}:v", "-map", "[aout]", "-c:v", "copy", "-c:a", "aac", "-b:a", "192k",
       "-movflags", "+faststart", "-t", str(dur), out]
subprocess.run(cmd, check=True)
print("wrote", out, "| SE cues used:", len(se_labels), "/", len(tl["se"]))
