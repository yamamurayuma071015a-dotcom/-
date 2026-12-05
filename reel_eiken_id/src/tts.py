"""Synthesize each narration line with a local VOICEVOX engine (青山龍星 ノーマル = style 13).

usage: python3 tts.py <lines.json> <out_dir> [speed]
Writes <out_dir>/<id>.wav and <out_dir>/tts_manifest.json (durations + kana readings).
"""
import json, sys, os, urllib.request, urllib.parse, wave

ENGINE = "http://127.0.0.1:50021"
SPEAKER = 13  # 青山龍星 ノーマル
opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))  # local engine: bypass proxy

def post(path, params, body=None):
    url = f"{ENGINE}{path}?{urllib.parse.urlencode(params)}"
    data = json.dumps(body).encode() if body is not None else b""
    req = urllib.request.Request(url, data=data, method="POST", headers={"Content-Type": "application/json"})
    with opener.open(req) as r:
        return r.read()

lines = json.load(open(sys.argv[1], encoding="utf-8"))
out = sys.argv[2]
speed = float(sys.argv[3]) if len(sys.argv) > 3 else 1.2
os.makedirs(out, exist_ok=True)
manifest = []
for ln in lines:
    q = json.loads(post("/audio_query", {"text": ln["tts"], "speaker": SPEAKER}))
    q["speedScale"] = ln.get("speed", speed)
    q["pitchScale"] = 0.0
    q["intonationScale"] = 1.15
    q["volumeScale"] = 1.0
    q["prePhonemeLength"] = 0.05
    q["postPhonemeLength"] = 0.08
    q["outputSamplingRate"] = 48000
    q["outputStereo"] = False
    wav = post("/synthesis", {"speaker": SPEAKER}, q)
    path = os.path.join(out, f"{ln['id']}.wav")
    open(path, "wb").write(wav)
    with wave.open(path) as w:
        dur = w.getnframes() / w.getframerate()
    # per-mora start times (seconds from the start of this wav), for syncing visuals to words
    sp = q["speedScale"]
    tt = q["prePhonemeLength"] / sp
    moras = []
    for ap in q["accent_phrases"]:
        for m in ap["moras"]:
            moras.append([m["text"], round(tt, 3)])
            tt += ((m.get("consonant_length") or 0) + m["vowel_length"]) / sp
        if ap.get("pause_mora"):
            tt += ap["pause_mora"]["vowel_length"] / sp
    manifest.append({"id": ln["id"], "dur": round(dur, 3), "kana": q.get("kana", ""), "moras": moras})
    print(f"{ln['id']} {dur:5.2f}s  {q.get('kana','')}")
json.dump(manifest, open(os.path.join(out, "tts_manifest.json"), "w", encoding="utf-8"), ensure_ascii=False, indent=1)
print("total speech:", round(sum(m["dur"] for m in manifest), 2), "s")
