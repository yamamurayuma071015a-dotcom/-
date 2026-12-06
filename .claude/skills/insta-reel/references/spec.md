# spec.json reference

One reel = one folder `reels/NN_slug/` with a `spec.json`. Everything else (voice, timeline, page, mp4, 台本.md, cover)
is generated from it by `reels/_engine/build.py`. Look at an existing reel's spec (for example `reels/09_toritsu_schedule/spec.json`)
next to this page.

## Contents
1. Top-level fields
2. lines (narration and subtitles)
3. scenes
4. Time specs (`at`)
5. Blocks
6. Scene fx (hook effects)
7. Inline markup
8. Sound effects (SE)
9. What `check` reports

## 1. Top-level fields

| Field | Example | Notes |
|---|---|---|
| `slug` | `"09_toritsu_schedule"` | Same as the folder name; the mp4 is `<slug>.mp4` |
| `no` | `15` | Idea number in the sheet |
| `source_tab` | `"追加投稿"` | Optional. The sheet tab the idea comes from (default 「新規投稿案（12〜1月）」). Shown in 台本.md and the index |
| `post_date` | `"12/18（金）"` | Planned posting date. Write all dates in the narration relative to this date |
| `title` | `"都立高校入試、推薦と一般で…"` | Goes into 台本.md |
| `audience` | `"都内の中3の保護者"` | |
| `tag` / `topic` | `"高校受験"` / `"都立入試2027"` | The two pills at the top of the screen. Keep them short (topic ≤ about 10 characters) |
| `hook` | `"画面2分割比較（上下）"` | Name of the 冒頭フック technique (hooks.md); shown in 台本.md |
| `foot` | `"※最新は東京都教育委員会の公式発表で確認を"` | Footnote. `音声：VOICEVOX:青山龍星` is added automatically. One line, about 40 characters or fewer |
| `style` / `style_name` | `13` / `"ノーマル"` | 青山龍星 style IDs: ノーマル 13, 熱血 81, 不機嫌 82, 喜び 83, しっとり 84, かなしみ 85, 囁き 86 |
| `speed` | `1.25` | Default 1.25. Use 1.15 for calm or emotional reels |
| `caption` | `"…\n\n#英検 …"` | Instagram caption. End with the comment question, the CTA, `※最新は…`, `音声：VOICEVOX:青山龍星`, then hashtags |
| `notes` | `["…"]` | Optional memo lines for 台本.md |
| `sources` | `"…URL…"` | Where each fact came from; copied into 台本.md |

## 2. lines

```json
{"id": "L03", "scene": "suisen", "tts": "推薦は、出願が1月8日から18日。検査が1月26日と27日。",
 "sub": ["推薦は 出願が\n[[1月8日（金）〜18日（月）]]", "検査は1月26日・27日"], "sub_at": ["ケンサ"]}
```

- `id`: `L01`, `L02`, … in order. Use only `L` plus digits, because time specs parse `L\d+`.
- `tts`: what VOICEVOX reads. Write readings in kana where it misreads (see "読み間違い" in SKILL.md). Use 、 for small pauses.
- `sub`: subtitle chunks. Each chunk is at most **2 lines**, about **14 full-width characters per line** (`\n` breaks a line).
  `[[…]]` turns yellow. `check` measures the real rendering and reports chunks that wrap.
- `sub_at`: the kana where each chunk after the first starts (`len(sub) == 1 + len(sub_at)`). The chunk appears 0.1 s before that kana.
- `pause` (optional): extra silence in seconds before this line (一瞬無音→ドン uses 0.3).
- `speed` (optional): per-line speed.

**Kana anchors** match VOICEVOX's mora text, not normal spelling. Long vowels are written as vowels (ショウメイショ → `ショオメエショ`,
英検 → `エエケン`, 国公立 → `コッコオリツ`), and `ー` becomes the vowel (`シイエスイイ` for CSE). Devoiced marks (`_`) and accent marks (`'`) are not part of the text.
The `tts` step prints every line's kana: copy anchors from there. A wrong anchor stops the build with `kana 'X' not found in L05: <full kana>`.

## 3. scenes

```json
{"name": "hook", "label": "① つかみ", "fx": [...], "blocks": [...], "top": false, "gap": 26, "se": "anime_sceneswitch2"}
```

- Scene order must match the order in which `lines` use them. A scene lasts from its first line to its last line, plus half a gap on each side.
- `label` is the scene name shown in 台本.md.
- `top: true` aligns content to the top of the content area instead of centring it. `gap` sets the px between blocks (default 26).
- `se` overrides the scene-change sound (null for none).
- The content area is x 70–950, y 300–1310 (880×1010 px). Subtitles sit below it (y 1330–1560) and the footnote at about 1572.
  Nothing important goes outside the content area: Instagram's UI covers the top, the right edge and the bottom.

## 4. Time specs (`at`, `hl`, `until`, `at_x`, …)

| Spec | Meaning |
|---|---|
| (none) | Default. First scene: already on screen at 0 s (−0.4 + 0.12 × block index). Other scenes: scene start + 0.05 + 0.15 × index. After a `count` fx: when the countdown ends |
| `"S+0.3"` / `"S-0.2"` | Relative to this scene's start (the first scene starts at 0) |
| `"S:name+0.1"` | Relative to another scene's start |
| `"L03"`, `"L03+0.4"` | Relative to the start of line L03 |
| `"L03@ケンサ"`, `"L03@ケンサ-0.1"` | The moment L03 reaches that kana |
| `"@ケンサ"` | That kana in the first line of this scene that contains it |

## 5. Blocks (`"k": …`)

Blocks stack vertically in the content area. Each one animates in at its `at`.

| k | Fields | Look / use |
|---|---|---|
| `label` | `text`, `color` (`brand` or red) | Small pill heading |
| `big` | `text`, `size` (px, default 96), `anim` | Big bold text |
| `box` | `text`, `color` (`red`/`brand`), `size` | Tilted stamp that lands hard (the 「ドン」) |
| `stat` | `n`, `u`, `pre`, `cap`, `size`, `burst` | Big number. `burst: true` draws red radial lines (数字ドン出し); a number scales them (`0.8`) |
| `card` | `t`, `s`, `v` (`""`, `warn`, `note`, `brand`, `left`), `size` | White card. `warn` has a red frame |
| `head` | `text`, `icon` (`x`/`o`), `size` | Section heading, optionally with a ✕ or ○ icon |
| `note` | `text` | Small grey text (≤ about 28 characters per line) |
| `rows` | `items[{no, m, s, tag, tagc, mark (x/o), at}]`, `red`, `anim` | Numbered list rows; `mark` stamps ✕/○ 0.35 s after the row |
| `drows` | `items[{d, dow, w, ws, dsize, dim, hl, tag, at}]` | Date rows. `hl` (a time spec) turns on a red frame and the `tag` (default 締切). `hl` must be a time spec, never `true` (build fails with a TypeError), and only for real deadlines, because it adds the 締切 tag |
| `check` | `t`, `items[{text, s, at}]` | Checklist; ticks appear one by one |
| `cmp` | `cols[{h, v, vsize, s, c (brand/red/gray), at}]`, `dir` (`"v"` stacks top/bottom) | Side-by-side or stacked comparison |
| `levels` | `items[{t, hl, new, at}]` | Ladder of grades (2級 / 準2級プラス / 準2級) |
| `ngok` | `ng`, `ok`, `ng_s`, `ok_s`, `size`, `at_x`, `at_ok` | NG card, then a red ✕ at `at_x`, then an arrow and a green OK card at `at_ok` |
| `bars` | `items[{label, v, txt, hl, at}]`, `h` (px height of the tallest bar) | Bars that grow from the bottom; `hl` = brand green. Give the "after" bar the earlier `at` |
| `ask` | `q`, `s` (default コメントで教えてください) | Speech-bubble question for the comments |
| `cta` | (none) | 「英検対策のお問い合わせは / プロフィールのリンクから ↑」 + NST+ line. Always the last block of the last scene |

Each block also takes `"se"`: a 効果音ラボ name to override the default sound, or `null` for silence.
`"on"` in an fx refers to a block's index in its scene's `blocks` (0-based).

## 6. Scene fx (hook effects)

Put these in a scene's `"fx": [ … ]`. `at` is a time spec; `on` is the block index to centre on.

| fx | Fields | Effect |
|---|---|---|
| `punch` | `at`, `on`, `scale` (1.3–1.6, default 1.4) | 一瞬ズームイン: in over 0.08 s, hold to 0.25 s, back by 0.6 s |
| `drop` | same as punch | 一瞬無音→ドン: a punch with an impact SE; pair it with a line `pause: 0.3` |
| `qzoom` | `at`, `on`, `scale` (default 1.45), `dur` (0.5), `until` | 問いかけズーム: push in and hold until `until`, then release over 0.35 s |
| `blur` | `at`, `dur` (≤ 1, default 0.8), `px` (24), `on`, `af` (false hides the corner marks) | ぼかし→ピント with AF corner marks on block `on` |
| `count` | `at`, `n` (3), `step` (0.3) | 高速カウントダウン overlay; the scene's content stays hidden until it ends |
| `cut` | `at`, `text`, `sub`, `tag`, `y` (px top, default 700), `hold` or `until` | 画面割り込み: a red panel slides in from the right in 0.3 s and dims the content |
| `ff` | `at`, `dur` (1.2), `hold` (0.4), `speed` (badge text, default `×8`), `items[{d, w, hl, size}]`, `text` | タイムライン早送り: a ▶▶ badge, a track and a row of date/word chips that scrolls under a playhead (linear to 90 %, then eases out). The chip under the playhead turns green, an `hl` chip red. `d` is the big text (date or topic), `w` the small line, `size` overrides the `d` font size (default 86). The scene's content stays dim until `dur + hold` |

## 7. Inline markup (text fields of blocks)

`[[green]]`, `{{red}}`, `((yellow marker))`, `\n` → line break. Raw HTML works too, for example `<span class="sm">（2027年度）</span>`
for smaller text. Subtitles (`sub`) support only `[[yellow]]` and `\n`.

## 8. Sound effects (SE)

Each block and fx cues a 効果音ラボ sound by default: impact at 0 s, scene switch, ✕ ブブー, ジャン！ for stats and stamps, パッ for cards
and rows, 決定 for the CTA. Cues closer than 0.2 s are merged. Gains are in `SE_GAIN` in build.py. Files are read from
`reels/se/<name>.mp3`. Missing files are skipped with a warning, so the video still renders without SE.

## 9. What `check` reports

- `hook: first strong visual at X.XXs`: LATE if over 2.0 s.
- `SUBTITLE … written as N line(s), renders as M`: the chunk wraps. Shorten it or split it with `sub_at`.
- `OVERFLOW scene X: content … > 1010px`: too much in that scene. Reduce sizes, `h`, or the number of blocks.
- `kana 'X' not found`: fix the anchor using the printed kana.
