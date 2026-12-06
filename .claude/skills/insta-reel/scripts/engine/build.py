"""Build one Instagram reel from a spec.json.

usage: python3 build.py <reel_dir> [--steps tts,layout,check,stills,render,mix,doc,cover]
       (default: all steps)

<reel_dir>/spec.json  ->  build/voice/*.wav, build/timeline.json, build/reel.html,
                           <slug>.mp4, cover.png, 台本.md, build/contact.png
SE files (効果音ラボ) are read from reels/se/<name>.mp3 when present (not in the repo).
"""
import hashlib, html, json, os, re, subprocess, sys, urllib.parse, urllib.request, wave

ENGINE_DIR = os.path.dirname(os.path.abspath(__file__))
REELS_DIR = os.path.dirname(ENGINE_DIR)
VOICEVOX = "http://127.0.0.1:50021"
START, GAP_SAME, GAP_SCENE, TAIL = 0.45, 0.16, 0.42, 2.2

SE_NAMES = {
    "anime_text-impact1": "文字表示の衝撃音1", "anime_incorrect1": "クイズ不正解1", "anime_news-title1": "ニュースタイトル表示1",
    "anime_pa1": "パッ", "anime_jean1": "ジャン！", "anime_sceneswitch2": "シーン切り替え2", "anime_peta1": "ペタッ",
    "anime_correct2": "クイズ正解2", "anime_kira1": "キラッ1", "anime_shine1": "きらきら輝く1",
    "button_data-display1": "データ表示1", "button_warning1": "警告音1", "button_cancel4": "キャンセル4",
    "button_decision24": "決定ボタンを押す24",
}
SE_GAIN = {"anime_text-impact1": -9, "anime_incorrect1": -11, "anime_news-title1": -12, "anime_pa1": -13, "anime_jean1": -10,
           "anime_sceneswitch2": -14, "anime_peta1": -8, "anime_correct2": -12, "anime_kira1": -13, "anime_shine1": -13,
           "button_data-display1": -12, "button_warning1": -16, "button_cancel4": -12, "button_decision24": -12}

# fx name -> (台本での呼び名, default SE)
FX = {"punch": ("一瞬ズームイン", "anime_text-impact1"), "drop": ("一瞬無音→ドン", "anime_text-impact1"),
      "qzoom": ("問いかけズーム", None), "blur": ("ぼかし→ピント", "anime_shine1"),
      "count": ("高速カウントダウン", "anime_pa1"), "cut": ("画面割り込み", "anime_news-title1"),
      "ff": ("タイムライン早送り", "button_data-display1")}


# ---------------------------------------------------------------- TTS
def tts(spec, out_dir):
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    def post(p, params, body=None):
        req = urllib.request.Request(f"{VOICEVOX}{p}?{urllib.parse.urlencode(params)}",
                                     data=json.dumps(body).encode() if body is not None else b"", method="POST",
                                     headers={"Content-Type": "application/json"})
        with opener.open(req) as r:
            return r.read()
    os.makedirs(out_dir, exist_ok=True)
    man_path = os.path.join(out_dir, "tts_manifest.json")
    old = {m["id"]: m for m in json.load(open(man_path, encoding="utf-8"))} if os.path.exists(man_path) else {}
    style, speed = spec.get("style", 13), spec.get("speed", 1.25)
    manifest = []
    for ln in spec["lines"]:
        key = hashlib.sha1(json.dumps([ln["tts"], style, ln.get("speed", speed)], ensure_ascii=False).encode()).hexdigest()
        wav_path = os.path.join(out_dir, ln["id"] + ".wav")
        if ln["id"] in old and old[ln["id"]].get("key") == key and os.path.exists(wav_path):
            manifest.append(old[ln["id"]]); continue
        q = json.loads(post("/audio_query", {"text": ln["tts"], "speaker": style}))
        q.update(speedScale=ln.get("speed", speed), pitchScale=0.0, intonationScale=1.15, volumeScale=1.0,
                 prePhonemeLength=0.05, postPhonemeLength=0.08, outputSamplingRate=48000, outputStereo=False)
        open(wav_path, "wb").write(post("/synthesis", {"speaker": style}, q))
        with wave.open(wav_path) as w:
            dur = w.getnframes() / w.getframerate()
        sp, tt, moras = q["speedScale"], q["prePhonemeLength"] / q["speedScale"], []
        for ap in q["accent_phrases"]:
            for m in ap["moras"]:
                moras.append([m["text"], round(tt, 3)])
                tt += ((m.get("consonant_length") or 0) + m["vowel_length"]) / sp
            if ap.get("pause_mora"):
                tt += ap["pause_mora"]["vowel_length"] / sp
        manifest.append({"id": ln["id"], "dur": round(dur, 3), "kana": q.get("kana", ""), "moras": moras, "key": key})
        print(f"  tts {ln['id']} {dur:5.2f}s {q.get('kana', '')}")
    json.dump(manifest, open(man_path, "w", encoding="utf-8"), ensure_ascii=False, indent=1)
    return manifest


# ---------------------------------------------------------------- timeline
def strip(s):
    return re.sub(r"<[^>]+>", "", s.replace("[[", "").replace("]]", "").replace("{{", "").replace("}}", "")
                  .replace("((", "").replace("))", "")).replace("\n", "")

def kana_time(ms, kana, where):
    for i in range(len(ms)):
        if "".join(m[0] for m in ms[i:i + len(kana)]).startswith(kana):
            return ms[i][1]
    raise SystemExit(f"kana '{kana}' not found in {where}: {''.join(m[0] for m in ms)}")

def layout_timeline(spec, manifest):
    man = {m["id"]: m for m in manifest}
    t, prev, lines, scenes = START, None, [], []
    order = [s["name"] for s in spec["scenes"]]
    for ln in spec["lines"]:
        if prev is not None:
            t += GAP_SCENE if ln["scene"] != prev else GAP_SAME
        t += ln.get("pause", 0)  # 一瞬無音→ドン: extra silence before this line
        d, ms = man[ln["id"]]["dur"], man[ln["id"]]["moras"]
        starts = [0.0] + [kana_time(ms, k, ln["id"]) - 0.1 for k in ln.get("sub_at", [])]
        if len(starts) != len(ln["sub"]):
            raise SystemExit(f"{ln['id']}: sub has {len(ln['sub'])} chunks but sub_at gives {len(starts)}")
        ends = starts[1:] + [d]
        chunks = [{"text": c, "start": round(t + a, 3), "end": round(t + b, 3)} for c, a, b in zip(ln["sub"], starts, ends)]
        lines.append({"id": ln["id"], "scene": ln["scene"], "start": round(t, 3), "end": round(t + d, 3), "dur": d,
                      "chunks": chunks, "moras": ms})
        if ln["scene"] != prev:
            if ln["scene"] not in order:
                raise SystemExit(f"{ln['id']}: unknown scene {ln['scene']}")
            if scenes:
                scenes[-1]["end"] = round(t - GAP_SCENE / 2, 3)
            scenes.append({"name": ln["scene"], "start": round(t - GAP_SCENE / 2 if scenes else 0.0, 3)})
        prev = ln["scene"]
        t += d
    total = round(t + TAIL, 3)
    scenes[-1]["end"] = total
    if [s["name"] for s in scenes] != order:
        raise SystemExit(f"scene order in lines {[s['name'] for s in scenes]} != spec scenes {order}")
    return {"fps": 30, "total": total, "lines": lines, "scenes": scenes}


# ---------------------------------------------------------------- HTML
def mk(s):
    """inline markup: [[brand]] {{red}} ((marker)) \\n -> <br>; other HTML passes through."""
    s = s.replace("\n", "<br>")
    s = re.sub(r"\[\[(.+?)\]\]", r'<span class="c-b">\1</span>', s)
    s = re.sub(r"\{\{(.+?)\}\}", r'<span class="c-r">\1</span>', s)
    s = re.sub(r"\(\((.+?)\)\)", r'<span class="mk">\1</span>', s)
    return s

class Builder:
    def __init__(self, spec, tl):
        self.spec, self.tl = spec, tl
        self.L = {l["id"]: l for l in tl["lines"]}
        self.S = {s["name"]: s for s in tl["scenes"]}
        self.se = []
        self.doc = {}  # scene -> list of on-screen texts
        self.first = spec["scenes"][0]["name"]
        self.keys = []  # times of strong visuals in the first scene (hook check)

    def at(self, spec_at, scene, default):
        if spec_at is None:
            return default
        m = re.fullmatch(r"(S(?::(\w+))?|L\d+|)(?:@([^+\-]+))?([+-][0-9.]+)?", spec_at)
        if not m:
            raise SystemExit(f"bad time spec {spec_at!r}")
        base, sname, kana, off = m.group(1), m.group(2), m.group(3), float(m.group(4) or 0)
        if base.startswith("S"):
            return self.S[sname or scene]["start"] + off
        if base:
            ln = self.L[base]
            return ln["start"] + (kana_time(ln["moras"], kana, base) if kana else 0) + off
        # "@カナ": first line of this scene that contains the kana
        for ln in self.tl["lines"]:
            if ln["scene"] == scene:
                try:
                    return ln["start"] + kana_time(ln["moras"], kana, ln["id"]) + off
                except SystemExit:
                    continue
        raise SystemExit(f"kana {kana} not found in any line of scene {scene}")

    def cue(self, name, t):
        if name:
            self.se.append({"file": name, "t": round(max(0.0, t), 3), "gain_db": SE_GAIN[name]})

    def a(self, t0, anim):
        return f'class="a" data-t0="{t0:.3f}" data-anim="{anim}"'

    def note(self, scene, text):
        self.doc.setdefault(scene, []).append(strip(text.replace("<br>", " ")))

    def block(self, b, scene, t0):
        k = b["k"]
        se = b.get("se", "default")
        def S(name, t):  # default SE unless the block overrides it ("se": null or a name)
            self.cue(name if se == "default" else se, t)
        if scene == self.first and k in ("box", "stat", "bars"):
            self.keys.append(t0)
        if k == "ngok":
            tx = self.at(b.get("at_x"), scene, t0 + 0.6)
            tok = self.at(b.get("at_ok"), scene, tx + 0.6)
            if scene == self.first:
                self.keys += [t0, tx]
            S("anime_incorrect1", tx); self.cue("anime_correct2" if se == "default" else None, tok)
            self.note(scene, f'NG：{b["ng"]}（✕）→ OK：{b["ok"]}')
            sz = b.get("size", 54)
            ng_s = f'<div class="s">{mk(b["ng_s"])}</div>' if b.get("ng_s") else ""
            ok_s = f'<div class="s">{mk(b["ok_s"])}</div>' if b.get("ok_s") else ""
            return (f'<div class="ngok"><div {self.a(t0, "fadeUp")}><div class="ng"><span class="lab">NG</span>'
                    f'<div class="t" style="font-size:{sz}px">{mk(b["ng"])}</div>{ng_s}'
                    f'<div class="xb"><div {self.a(tx, "stamp")} style="position:absolute;inset:0"><div class="xm"></div></div></div></div></div>'
                    f'<div {self.a(tok - 0.12, "pop")}><div class="arr"></div></div>'
                    f'<div {self.a(tok, "pop")}><div class="ok"><span class="lab">OK</span>'
                    f'<div class="t" style="font-size:{sz}px">{mk(b["ok"])}</div>{ok_s}<div class="ob"><div class="om"></div></div></div></div></div>')
        if k == "bars":
            H = b.get("h", 360); vmax = max(it["v"] for it in b["items"])
            cols = []
            for j, it in enumerate(b["items"]):
                ti = self.at(it.get("at"), scene, t0 + 0.3 * j)
                S("anime_pa1", ti)
                cols.append(f'<div class="bar{" hl" if it.get("hl") else ""}"><div {self.a(ti + 0.3, "pop")}><div class="val">{mk(it["txt"])}</div></div>'
                            f'<div {self.a(ti, "grow")} style="height:{int(H * it["v"] / vmax)}px;transform-origin:50% 100%"><div class="col"></div></div>'
                            f'<div class="lab">{mk(it["label"])}</div></div>')
                self.note(scene, f'{it["label"]}：{it["txt"]}')
            return f'<div {self.a(t0, "fadeUp")}><div class="bars">{"".join(cols)}</div></div>'
        if k == "label":
            S("anime_news-title1", t0); self.note(scene, b["text"])
            return f'<div {self.a(t0, "pop")}><div class="b-label {b.get("color", "")}"><span>{mk(b["text"])}</span></div></div>'
        if k == "big":
            self.note(scene, b["text"])
            if se not in ("default", None): self.cue(se, t0)
            return f'<div {self.a(t0, b.get("anim", "pop"))}><div class="b-big" style="font-size:{b.get("size", 96)}px">{mk(b["text"])}</div></div>'
        if k == "box":
            S("anime_incorrect1" if b.get("color", "red") == "red" else "anime_jean1", t0); self.note(scene, b["text"])
            return (f'<div {self.a(t0, "stamp")}><div class="b-box {b.get("color", "red")}">'
                    f'<span style="font-size:{b.get("size", 140)}px">{mk(b["text"])}</span></div></div>')
        if k == "stat":
            S("anime_jean1", t0); self.note(scene, f'{b["n"]}{b.get("u", "")} {b.get("cap", "")}')
            sz = b.get("size", 210)
            burst = ""
            if b.get("burst"):  # 数字ドン出し: radial lines behind the number
                import math
                ls = "".join(f'<line x1="{500 + 300 * math.cos(a):.0f}" y1="{500 + 300 * math.sin(a):.0f}" x2="{500 + 470 * math.cos(a):.0f}" y2="{500 + 470 * math.sin(a):.0f}"/>'
                             for a in [i * math.pi / 8 + 0.12 for i in range(16)])
                bw = int(sz * 2.5 * (b["burst"] if not isinstance(b["burst"], bool) else 1))  # 1000px at size 400; "burst": 0.8 shrinks it
                burst = f'<svg class="burst" viewBox="0 0 1000 1000" style="width:{bw}px;height:{bw}px;margin:-{bw // 2}px 0 0 -{bw // 2}px">{ls}</svg>'
            return (f'<div {self.a(t0, "pop")}><div class="b-stat{" bst" if burst else ""}">{burst}<span class="pre" style="font-size:{int(sz*.32)}px">{mk(b.get("pre", ""))}</span>'
                    f'<span class="n" style="font-size:{sz}px">{mk(b["n"])}</span><span class="u" style="font-size:{int(sz*.42)}px">{mk(b.get("u", ""))}</span>'
                    + (f'<span class="cap">{mk(b["cap"])}</span>' if b.get("cap") else "") + "</div></div>")
        if k == "card":
            v = b.get("v", "")
            S("button_warning1" if v == "warn" else "anime_pa1", t0); self.note(scene, b["t"] + (" ／ " + b["s"] if b.get("s") else ""))
            ts = f' style="font-size:{b["size"]}px"' if b.get("size") else ""
            return (f'<div {self.a(t0, "fadeUp")}><div class="b-card {v}"><div class="t"{ts}>{mk(b["t"])}</div>'
                    + (f'<div class="s">{mk(b["s"])}</div>' if b.get("s") else "") + "</div></div>")
        if k == "head":
            S("anime_pa1", t0); self.note(scene, b["text"])
            icon = b.get("icon")
            ic = ""
            if icon == "x":
                ic = '<div class="ic"><div class="xm" style="left:7px;top:7px"></div></div>'
            elif icon == "o":
                ic = '<div class="ic"><div class="om" style="left:13px;top:13px"></div></div>'
            return f'<div {self.a(t0, "pop")}><div class="b-head" style="font-size:{b.get("size", 76)}px">{ic}<div>{mk(b["text"])}</div></div></div>'
        if k == "note":
            self.note(scene, b["text"])
            return f'<div {self.a(t0, "fadeUp")}><div class="b-note">{mk(b["text"])}</div></div>'
        if k == "rows":
            out = []
            for j, it in enumerate(b["items"]):
                ti = self.at(it.get("at"), scene, t0 + 0.15 * j)
                cls = "row" + (" red" if b.get("red") else "") + ("" if it.get("no") else " nonum") + ("" if (it.get("tag") or it.get("mark")) else " notag")
                inner = (f'<div class="no">{it["no"]}</div>' if it.get("no") else "")
                inner += f'<div><div class="m">{mk(it["m"])}</div>' + (f'<div class="s">{mk(it["s"])}</div>' if it.get("s") else "") + "</div>"
                if it.get("tag"):
                    inner += f'<div class="tag {it.get("tagc", "")}">{mk(it["tag"])}</div>'
                mark = it.get("mark")
                if mark:
                    tm = ti + 0.35
                    inner += (f'<div class="mark" ><div {self.a(tm, "stamp")} style="position:absolute;inset:0">'
                              + ('<div class="xm"></div>' if mark == "x" else '<div class="om"></div>') + "</div></div>")
                    self.cue((("anime_peta1" if mark == "x" else "anime_kira1") if se == "default" else se), tm)
                else:
                    S("anime_pa1", ti)
                self.note(scene, f'{it.get("no", "")} {it["m"]} {it.get("s", "")} {it.get("tag", "")}'.strip())
                out.append(f'<div {self.a(ti, b.get("anim", "slideL"))}><div class="{cls}">{inner}</div></div>')
            return f'<div class="rows">{"".join(out)}</div>'
        if k == "drows":
            out = []
            for j, it in enumerate(b["items"]):
                ti = self.at(it.get("at"), scene, t0 + 0.15 * j)
                hl = f' data-hl="{self.at(it["hl"], scene, 0):.3f}"' if it.get("hl") else ""
                if it.get("hl"):
                    S("anime_pa1", self.at(it["hl"], scene, 0))
                dow = f'<small>（{it["dow"]}）</small>' if it.get("dow") else ""
                w = mk(it["w"]) + (f'<small>{mk(it["ws"])}</small>' if it.get("ws") else "")
                tag = f'<div class="tag">{it.get("tag", "締切")}</div>' if it.get("hl") else ""
                ds = f' style="font-size:{it["dsize"]}px"' if it.get("dsize") else ""
                out.append(f'<div {self.a(ti, "slideL")}><div class="drow{" dim" if it.get("dim") else ""}"{hl}>'
                           f'<div class="d"{ds}>{mk(it["d"])}{dow}</div><div class="w">{w}</div>{tag}</div></div>')
                self.note(scene, f'{it["d"]}{"（" + it["dow"] + "）" if it.get("dow") else ""} {it["w"]} {it.get("ws", "")}'.strip())
            return f'<div class="rows">{"".join(out)}</div>'
        if k == "check":
            items = []
            for j, it in enumerate(b["items"]):
                ti = self.at(it.get("at"), scene, t0 + 0.4 + 0.5 * j)
                S("anime_pa1", ti)
                items.append(f'<div class="it"><div class="box"></div><div {self.a(ti, "tick")} style="position:absolute;left:6px;top:50%;margin-top:-34px;width:68px;height:68px"><div class="tick"></div></div>'
                             f'<div>{mk(it["text"])}' + (f'<small>{mk(it["s"])}</small>' if it.get("s") else "") + "</div></div>")
                self.note(scene, "☑ " + it["text"] + (" " + it["s"] if it.get("s") else ""))
            self.note(scene, b.get("t", ""))
            return f'<div {self.a(t0, "fadeUp")}><div class="chk"><div class="t">{mk(b.get("t", ""))}</div>{"".join(items)}</div></div>'
        if k == "cmp":
            cols = []
            for j, c in enumerate(b["cols"]):
                ti = self.at(c.get("at"), scene, t0 + 0.2 * j)
                S("anime_pa1", ti)
                if scene == self.first:
                    self.keys.append(ti)
                cols.append(f'<div {self.a(ti, "pop")} style="flex:1;display:flex"><div class="col {c.get("c", "")}" style="width:100%">'
                            f'<div class="h">{mk(c["h"])}</div><div class="v"' + (f' style="font-size:{c["vsize"]}px"' if c.get("vsize") else "")
                            + f'>{mk(c["v"])}</div>' + (f'<div class="s">{mk(c["s"])}</div>' if c.get("s") else "") + "</div></div>")
                self.note(scene, f'{c["h"]}：{c["v"]} {c.get("s", "")}')
            return f'<div class="cmp{" v" if b.get("dir") == "v" else ""}">{"".join(cols)}</div>'
        if k == "levels":
            ls = []
            for j, it in enumerate(b["items"]):
                ti = self.at(it.get("at"), scene, t0 + 0.15 * j)
                if it.get("hl"):
                    S("anime_jean1", ti)
                new = f'<span class="new">{it["new"]}</span>' if it.get("new") else ""
                ls.append(f'<div {self.a(ti, "pop" if it.get("hl") else "fadeUp")}><div class="l{" hl" if it.get("hl") else ""}">{mk(it["t"])}{new}</div></div>')
                self.note(scene, it["t"] + (f'（{it["new"]}）' if it.get("new") else ""))
            return f'<div class="lv">{"".join(ls)}</div>'
        if k == "ask":
            S("anime_pa1", t0); self.note(scene, b["q"])
            return (f'<div {self.a(t0, "pop")}><div class="ask"><div class="q">{mk(b["q"])}</div>'
                    f'<div class="s">{mk(b.get("s", "コメントで教えてください"))}</div></div></div>')
        if k == "cta":
            S("button_decision24", t0)
            self.note(scene, "英検対策のお問い合わせは プロフィールのリンクから ↑ ／ NST+｜英検特化のマンツーマン指導塾")
            return (f'<div {self.a(t0, "pop")}><div class="cta"><div class="s1">英検対策のお問い合わせは</div><div class="s2">プロフィールのリンクから ↑</div></div></div>'
                    f'<div {self.a(t0 + 0.3, "fadeUp")}><div class="brandline">NST+｜英検特化のマンツーマン指導塾</div></div>')
        raise SystemExit(f"unknown block kind {k}")

    def fx(self, sc, name, s0):
        """Hook / camera effects of one scene -> TL scene["fx"]; returns the end of a countdown (blocks start after it)."""
        out, after = [], None
        for f in sc.get("fx", []):
            d = dict(f)
            kind = f["fx"]
            if kind not in FX:
                raise SystemExit(f"unknown fx {kind}")
            d["t"] = round(self.at(f.get("at"), name, s0), 3)
            if f.get("until"):
                d["until"] = round(self.at(f["until"], name, 0), 3)
            for key in ("text", "sub", "tag"):
                if f.get(key):
                    d[key] = mk(f[key])
            if kind == "ff":
                d["items"] = [{"d": mk(it["d"]), "w": mk(it.get("w", "")), "hl": bool(it.get("hl")), "size": it.get("size")} for it in f["items"]]
            se = f.get("se", FX[kind][1])
            if kind == "count":
                n, step = f.get("n", 3), f.get("step", 0.3)
                for q in range(n):
                    self.cue(se, d["t"] + q * step)
                after = d["t"] + n * step
                key_t = d["t"]
            elif kind == "ff":
                D, H = f.get("dur", 1.2), f.get("hold", 0.4)
                self.cue(se, d["t"]); self.cue("anime_jean1" if se else None, d["t"] + D)
                after = d["t"] + D + H + 0.1
                key_t = d["t"]
                self.note(name, "早送り：" + " → ".join(strip(it["d"]) + (f'（{strip(it["w"])}）' if it.get("w") else "") for it in f["items"]))
            elif kind == "blur":
                self.cue(se, d["t"] + f.get("dur", 0.8)); key_t = d["t"] + f.get("dur", 0.8)
            else:
                self.cue(se, d["t"]); key_t = d["t"]
            if name == self.first:
                self.keys.append(key_t)
            label = FX[kind][0] + (f'（×{f.get("scale", 1.4 if kind in ("punch", "drop") else 1.45)}）' if kind in ("punch", "drop", "qzoom") else "")
            if kind == "cut":
                label += f'「{strip(f.get("tag", "")) + " " if f.get("tag") else ""}{strip(f["text"])}」'
            self.doc.setdefault(name, []).append(f"【演出】{label} {fmt(d['t'])}")
            out.append(d)
        self.S[name]["fx"] = out
        return after

    def html(self):
        sp = self.spec
        scenes_html = []
        for i, sc in enumerate(sp["scenes"]):
            name = sc["name"]
            s0 = self.S[name]["start"]
            if i == 0:
                self.cue("anime_text-impact1", 0.05)
            else:
                self.cue(sc.get("se", "anime_sceneswitch2"), s0)
            after = self.fx(sc, name, s0)
            parts = []
            for j, b in enumerate(sc["blocks"]):
                default = (after + 0.05 + 0.12 * j) if after is not None else (-0.4 + 0.12 * j) if i == 0 else (s0 + 0.05 + 0.15 * j)
                part = self.block(b, name, self.at(b.get("at"), name, default))
                parts.append(part.replace("<div ", f'<div data-bi="{j}" ', 1))
            style = f' style="gap:{sc["gap"]}px"' if sc.get("gap") else ""
            scenes_html.append(f'<section class="scene" data-scene="{name}"><div class="main{" top" if sc.get("top") else ""}"{style}>{"".join(parts)}</div></section>')
        # de-duplicate SE closer than 0.2 s
        self.se.sort(key=lambda c: c["t"])
        se, last = [], -9
        for c in self.se:
            if c["t"] - last >= 0.2:
                se.append(c); last = c["t"]
        self.se = se
        css = open(os.path.join(ENGINE_DIR, "base.css"), encoding="utf-8").read()
        js = open(os.path.join(ENGINE_DIR, "runtime.js"), encoding="utf-8").read()
        foot = sp.get("foot", "※最新情報は各公式情報でご確認ください") + "<br>音声：VOICEVOX:青山龍星"
        return f"""<!DOCTYPE html>
<html lang="ja"><head><meta charset="UTF-8"><title>{html.escape(sp["title"])}</title><style>{css}</style></head>
<body><div id="stage">
<div class="grid a" id="grid"></div><div class="blob b1" id="b1"></div><div class="blob b2" id="b2"></div>
<div id="prog"></div>
<div id="top"><span class="pill y">{sp["tag"]}</span><span class="pill w">{sp["topic"]}</span></div>
{"".join(scenes_html)}
<div id="sub"><div id="subbox"></div></div>
<div id="foot">{foot}</div>
</div><script>{js}</script></body></html>"""


# ---------------------------------------------------------------- 台本.md
def fmt(t):
    return f"{int(t // 60)}:{t % 60:04.1f}"

def write_doc(spec, tl, b, path, mp4_name):
    se_by_scene = {}
    for c in b.se:
        sc = next(s["name"] for s in tl["scenes"] if s["start"] - 0.001 <= c["t"] < s["end"] + 0.001)
        se_by_scene.setdefault(sc, []).append(f'{SE_NAMES[c["file"]]}（{fmt(c["t"])}）')
    rows = []
    for sc in spec["scenes"]:
        s = b.S[sc["name"]]
        narr = "<br>".join(" ".join(strip(c) for c in ln["sub"]) for ln in spec["lines"] if ln["scene"] == sc["name"])
        screen = "<br>".join(x for x in b.doc.get(sc["name"], []) if x)
        rows.append(f'| {fmt(s["start"])} | {sc.get("label", sc["name"])} | {narr} | {screen} | {"／".join(se_by_scene.get(sc["name"], []))} |')
    notes = "\n".join(f"- {n}" for n in spec.get("notes", []))
    doc = f"""# リール台本：{spec["title"]}

| 項目 | 内容 |
|---|---|
| 投稿先 | Instagram @education_nst_0131（NST+） |
| 元ネタ | スプレッドシート「threads投稿」→「{spec.get("source_tab", "新規投稿案（12〜1月）")}」No.{spec["no"]}（投稿日の目安：{spec["post_date"]}） |
| 想定視聴者 | {spec["audience"]} |
| 冒頭フック | {spec.get("hook", "—")} |
| 尺 / 画角 | {tl["total"]:.1f}秒 / 1080×1920（9:16）/ 30fps |
| 読み上げ | VOICEVOX「青山龍星（{spec.get("style_name", "ノーマル")}）」話速{spec.get("speed", 1.25)} |
| 動画ファイル | `{mp4_name}`（効果音なし版） |

## 構成

| 時間 | シーン | ナレーション | 画面のテロップ・演出 | 効果音（効果音ラボ） |
|---|---|---|---|---|
{chr(10).join(rows)}
| {fmt(tl["total"] - TAIL)}〜{fmt(tl["total"])} | 終わり | — | 最後の画面をキープ | — |

## 投稿キャプション案

```
{spec["caption"].strip()}
```
{("## メモ" + chr(10) + chr(10) + notes + chr(10)) if notes else ""}
## 出典（シートの「出典・確認メモ」より）

{spec.get("sources", "")}
"""
    open(path, "w", encoding="utf-8").write(doc)


# ---------------------------------------------------------------- main
def main():
    reel_dir = os.path.abspath(sys.argv[1])
    steps = (sys.argv[sys.argv.index("--steps") + 1].split(",") if "--steps" in sys.argv
             else ["tts", "layout", "check", "stills", "render", "mix", "doc", "cover"])
    spec = json.load(open(os.path.join(reel_dir, "spec.json"), encoding="utf-8"))
    for ln in spec["lines"]:
        ln.setdefault("text", strip("".join(ln["sub"])))
    bd = os.path.join(reel_dir, "build"); os.makedirs(bd, exist_ok=True)
    voice = os.path.join(bd, "voice")
    manifest = tts(spec, voice) if "tts" in steps else json.load(open(os.path.join(voice, "tts_manifest.json"), encoding="utf-8"))
    tl = layout_timeline(spec, manifest)
    b = Builder(spec, tl)
    page = b.html()
    tl["se"] = b.se
    tl_path, html_path = os.path.join(bd, "timeline.json"), os.path.join(bd, "reel.html")
    json.dump(tl, open(tl_path, "w", encoding="utf-8"), ensure_ascii=False, indent=1)
    open(html_path, "w", encoding="utf-8").write(page)
    print(f"{spec['slug']}: {tl['total']:.1f}s, {len(tl['lines'])} lines, {len(b.se)} SE cues")
    render = ["node", os.path.join(ENGINE_DIR, "render.js"), html_path, tl_path]
    if "check" in steps:
        key = min(b.keys) if b.keys else None
        msg = f"  hook: first strong visual at {key:.2f}s" if key is not None else "  hook: no strong visual in the first scene"
        print(msg + ("  <-- LATE (aim for <= 2.0s)" if key is None or key > 2.0 else ""))
        sub = subprocess.run(["node", os.path.join(ENGINE_DIR, "subcheck.js"), os.path.join(reel_dir, "spec.json")],
                             capture_output=True, text=True)
        if sub.stdout.strip() or sub.returncode:
            print(sub.stdout.rstrip() or sub.stderr.rstrip())
        res = json.loads(subprocess.run(render + ["-", "--check"], check=True, capture_output=True, text=True).stdout)
        for r in res:
            if r["over"]:
                print(f"  OVERFLOW scene {r['scene']}: content {r['content']}px > {r['box']}px")
    if "stills" in steps:
        ts = [max(0.05, s["end"] - 0.35) for s in tl["scenes"]]
        prefix = os.path.join(bd, "still")
        files = subprocess.run(render + [prefix, "--stills", ",".join(f"{t:.2f}" for t in ts)], check=True,
                               capture_output=True, text=True).stdout.split()
        from PIL import Image
        ims = [Image.open(f).resize((300, 533)) for f in files]
        cols = min(len(ims), 6)
        sheet = Image.new("RGB", (310 * cols, 543 * ((len(ims) + cols - 1) // cols)), "white")
        for i, im in enumerate(ims):
            sheet.paste(im, ((i % cols) * 310, (i // cols) * 543))
        sheet.save(os.path.join(bd, "contact.png"))
        for f in files:
            os.remove(f)
    mp4 = os.path.join(reel_dir, f"{spec['slug']}.mp4")
    noaudio = os.path.join(bd, "video_noaudio.mp4")
    if "render" in steps:
        subprocess.run(render + [noaudio, "--workers", "3"], check=True)
    if "mix" in steps:
        subprocess.run([sys.executable, "-I", os.path.join(ENGINE_DIR, "mix.py"), tl_path, voice,
                        os.path.join(REELS_DIR, "se"), noaudio, mp4], check=True)
    if "doc" in steps:
        write_doc(spec, tl, b, os.path.join(reel_dir, "台本.md"), os.path.basename(mp4))
    if "cover" in steps:
        t = tl["scenes"][0]["end"] - 0.3
        f = subprocess.run(render + [os.path.join(bd, "cover"), "--stills", f"{t:.2f}"], check=True,
                           capture_output=True, text=True).stdout.split()[0]
        os.replace(f, os.path.join(reel_dir, "cover.png"))

if __name__ == "__main__":
    main()
