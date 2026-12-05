"""Lay narration lines on a timeline and place SE cues.

usage: python3 timeline.py <lines.json> <tts_manifest.json> <out timeline.json>
"""
import json, sys
lines = json.load(open(sys.argv[1], encoding="utf-8"))
man = {m["id"]: m for m in json.load(open(sys.argv[2], encoding="utf-8"))}
START, GAP_SAME, GAP_SCENE, TAIL = 0.45, 0.16, 0.42, 2.2

t = START
out_lines, scenes = [], []
prev_scene = None
for ln in lines:
    if prev_scene is not None:
        t += GAP_SCENE if ln["scene"] != prev_scene else GAP_SAME
    d = man[ln["id"]]["dur"]
    # subtitle chunks: split line time by chunk length (characters, brackets/markup ignored)
    # chunk 2+ start where its kana anchor ("sub_at") is spoken
    ms = man[ln["id"]]["moras"]
    def kana_time(kana):
        for i in range(len(ms)):
            if "".join(m[0] for m in ms[i:i + len(kana)]).startswith(kana):
                return ms[i][1]
        raise KeyError(ln["id"] + "@" + kana)
    starts = [0.0] + [kana_time(k) - 0.1 for k in ln.get("sub_at", [])]
    ends = starts[1:] + [d]
    chunks = [{"text": c, "start": round(t + a, 3), "end": round(t + b, 3)} for c, a, b in zip(ln["sub"], starts, ends)]
    out_lines.append({"id": ln["id"], "scene": ln["scene"], "start": round(t, 3), "end": round(t + d, 3), "dur": d,
                      "chunks": chunks, "moras": man[ln["id"]]["moras"]})
    if ln["scene"] != prev_scene:
        if scenes:
            scenes[-1]["end"] = round(t - GAP_SCENE / 2, 3)
        scenes.append({"name": ln["scene"], "start": round(t - GAP_SCENE / 2 if scenes else 0.0, 3)})
    prev_scene = ln["scene"]
    t += d
total = round(t + TAIL, 3)
scenes[-1]["end"] = total
for c in out_lines:  # last chunk of each line stays until next line starts
    pass
L = {l["id"]: l for l in out_lines}

def at(ref, off=0.0):
    """'L01@ツカエ' -> absolute time when that kana run starts in line L01."""
    lid, kana = ref.split("@")
    ms = L[lid]["moras"]
    for i in range(len(ms)):
        if "".join(m[0] for m in ms[i:i + len(kana)]).startswith(kana):
            return L[lid]["start"] + ms[i][1] + off
    raise KeyError(ref)
S = {s["name"]: s for s in scenes}

# SE cues: (效果音ラボ file key, time, gain dB). Times are tied to narration/scene events.
se = [
    ("anime_text-impact1", 0.05, -9),                 # hook text slam
    ("anime_peta1",        0.6, -8),                # ✕ on the ID card (NG赤バツ, shown first)
    ("anime_incorrect1",   at("L01@ツカエ"), -11),  # 「使えない」 lands + 一瞬ズームイン
    ("anime_news-title1",  S["news"]["start"] + 0.05, -12),
    ("anime_pa1",          L["L03"]["start"], -12),
    ("anime_jean1",        at("L04@ゲンポン", -0.05), -10),   # 「原本」 reveal
    ("anime_sceneswitch2", S["ng"]["start"], -13),
    ("anime_peta1",        L["L06"]["start"] + 0.40, -8),
    ("anime_peta1",        L["L07"]["start"] + 0.40, -8),
    ("anime_peta1",        L["L08"]["start"] + 0.40, -8),
    ("button_data-display1", S["target"]["start"] + 0.05, -12),
    ("anime_pa1",          L["L10"]["start"], -12),
    ("button_warning1",    L["L11"]["start"] + 0.1, -16),
    ("anime_correct2",     S["ok"]["start"] + 0.05, -12),
    ("anime_kira1",        at("L12@ガクセ"), -13),
    ("anime_kira1",        at("L12@パスポ"), -13),
    ("anime_kira1",        at("L12@マイナン"), -13),
    ("button_cancel4",     S["deadline"]["start"], -12),
    ("anime_pa1",          L["L13"]["start"] + 0.3, -12),
    ("anime_pa1",          L["L14"]["start"] + 0.3, -12),
    ("anime_shine1",       S["cta"]["start"] + 0.05, -13),
    ("button_decision24",  L["L16"]["start"] + 0.2, -12),
]
json.dump({"fps": 30, "total": total, "lines": out_lines, "scenes": scenes,
           "se": [{"file": f, "t": round(tt, 3), "gain_db": g} for f, tt, g in se]},
          open(sys.argv[3], "w", encoding="utf-8"), ensure_ascii=False, indent=1)
print("total", total)
for s in scenes: print(f"  {s['name']:9s} {s['start']:6.2f} - {s['end']:6.2f}")
