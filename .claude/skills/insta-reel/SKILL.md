---
name: insta-reel
description: Make about-1-minute vertical Instagram reels for the NST+ 英検・受験 account (@education_nst_0131) from post ideas, such as the Threads idea sheet 「threads投稿」. Covers the 台本 (script), VOICEVOX 青山龍星 narration, a strong 冒頭フック in the first 2 seconds, branded 1080×1920 motion graphics, 効果音ラボ SE cues, the caption, and the mp4. Use this whenever the user asks for リール, ショート動画, 縦動画, 台本, 動画編集, 冒頭フック, or "this idea as a video" for this account, or says "もう1本", "この調子で" or "10本作って" about reels, even if they do not name the tools.
---

# Instagram リール制作（NST+ / @education_nst_0131）

Turn one post idea into a finished reel: a script, a narrated, animated 1080×1920 mp4 of 45–65 s, a cover image and a caption.
Everything is generated from one `spec.json` per reel by the engine in `reels/_engine/`.

```
reels/
  _engine/        → symlink to this skill's scripts/engine/: build.py (pipeline), runtime.js + base.css (animation and look),
                  render.js, mix.py, subcheck.js, hookstrip.py
  NN_slug/        spec.json (you write this) → NN_slug.mp4, 台本.md, cover.png, build/ (generated, not committed)
  se/             効果音ラボ mp3s supplied by the user (never committed)
  README.md       index of all reels
reel_eiken_id/    the first reel (hand-built page, same look). Keep it as is; new reels use the engine
```

The engine's real files live in this skill (`scripts/engine/`), so improvements to the engine travel with the skill.
In a new project, create `reels/` and link or copy the engine: `ln -s ../.claude/skills/insta-reel/scripts/engine reels/_engine`.

## Workflow

### 1. Set up (once per container)
Check the VOICEVOX engine, fonts and Playwright, as described in `references/setup.md`. Start the engine with `scripts/setup_voicevox.sh` if it is not running.

### 2. Pick the idea and check the facts
- Source: the Google Sheet 「threads投稿」, tab 「新規投稿案（12〜1月）」. Each row has a number, an idea, a planned posting date and
  source notes. Read it with the Google Sheets tools.
- Every number and date in a reel must be traceable. Put the URL or sheet row in `sources`. If the sheet marks something as
  unconfirmed, say so to the user rather than presenting it as fact.
- Write relative to the **posting date** (「1月の第3回」, 「年明けは」), not to today's date.
- Audience: mostly parents (保護者) of 中学生・高校生, sometimes the student too. Speak to them calmly and practically.
  The school speaks as 「私たち」. No hype, no fear-mongering, no guaranteed results.

### 3. Choose the hook (first 2 seconds)
Read `references/hooks.md`. Choose one of the 12 techniques that fits the content: a number → 数字ドン出し, a myth → NG赤バツ→OK,
two dates → 上下2分割, a list → カウントダウン, and so on. In a batch, give each reel a different technique.
Record it in the spec's `"hook"`. Something strong must be on screen by 2.0 s.

### 4. Write `reels/NN_slug/spec.json`
Field reference: `references/spec.md`. Copy the closest existing reel's spec as a starting point.

Structure that works (about 9–13 lines, 5–6 scenes):
1. **hook** (0–3 s): the claim, number or question, in one short line (about 2 s of voice)
2. 2–4 **information scenes**: one idea per scene, 1–3 lines each, 2–4 blocks on screen
3. **cta** scene, always these two lines:
   - a question that invites comments (「お子さんは、〜ですか？」 / 「ご家庭では〜？」), shown with an `ask` block
   - 「英検対策のお問い合わせは、プロフィールのリンクから。」 with a `cta` block. This matches the bio's 「お問い合わせはこちらから」.

Narration (`tts`):
- 1.25× speed (1.15 for emotional reels), style ノーマル 13. Short sentences joined with 、
- Watch for misreadings. Write these in kana: 過去問 → かこもん, 空所 → くうしょ, MARCH → マーチ, CSE → シーエスイー,
  S-CBT → エスシービーティー, ESAT-J → イーサットジェイ, This/These/They → ディス、ジーズ、ゼイ, 評定 → ひょうてい,
  準1級/準2級 after と (「3級と準2級」 reads ナズラエ) → じゅん1級/じゅん2級, と一言 → と、ひとこと, 二次の間 → 二次の、あいだ, 1試合 → いっしあい,
  焦る → あせる (reads コゲル), 大問 → だいもん (reads ダイトイ), 訳 → やく (reads ワケ), 何ですか → なんですか,
  振り返り → ふりかえり (reads フリガエリ), その分 → そのぶん (reads ソノワケ), 並べて → ならべて (reads ナベテ),
  一言 → ひとこと (reads イチゲン), 録る → とる (reads ロクル), 「表現はいりません」 → 「表現は、いりません」 (reads ハイリマセン),
  2文目/3文目 → にぶんめ/さんぶんめ (reads サンアヤメ), 2題目 → にだいめ (reads ニダイモク), 3A → さんエー (reads サンアンペア),
  比べっこ → くらべっこ (reads ヒベッコ), 少し体を → すこし体を (reads ショオシタイ), 〜と入れ替える → 〜と、入れかえる (reads トイレ),
  Pleaseの後 → プリーズのあと (後 reads ゴ), 一つ上 → ひとつうえ (reads ヒトツジョオ), 重なり → かさなり (reads ジュウナリ),
  産近甲龍 → さんきんこうりゅう (reads サンキンカブトリュウ), 龍谷 → りゅうこく, 関関同立 → かんかんどうりつ, 早慶上智 → そうけいじょうち,
  日東駒専 → にっとうこません, 一橋 → ひとつばし (reads イッキョオ), 阪大 → はんだい, 東京外大 → とうきょうがいだい, 神戸大 → こうべだい,
  獨協 → どっきょう, B2 → ビーツー, 「Aと準1級」 → 「Aと、じゅん1級」. In a generator, a save() wrapper that rewrites 大問/過去問/空所 in every `tts` saves misses.
  Anchors use the engine's kana, not the dictionary's: 英語 → エエゴ, 英検 → エエケン, 合格 → ゴオカク, 否定 → ヒテエ.
  Check the printed kana after every `tts` step; that is where new misreadings show up. The step prints kana only for lines
  it re-synthesises; the full list is in `build/voice/*.json` (`"kana"`), so scan that for a whole batch before rendering.

Subtitles (`sub`): at most 2 lines per chunk, about 14 full-width characters per line. Split longer lines with `sub_at`.
The subtitle can be shorter than the narration, but it must not contradict it.

On screen: few words and big type. A scene shows the point, not the whole sentence.
Use `[[green]]` for the key term and `{{red}}` for warnings and NG.

### 5. Build and check
```bash
cd reels
python3 -I _engine/build.py NN_slug --steps tts,layout,check,stills   # voice, timing, checks, build/contact.png
python3 -I _engine/hookstrip.py NN_slug                              # build/hook.png: frames 0.0–2.6 s
```
Fix everything `check` prints (kana anchor, SUBTITLE wrap, OVERFLOW, LATE hook). Then look at both images:
text wrapping in odd places, a word split across lines, crowded scenes, and whether the first 2 seconds actually stop the eye.
Repeat until clean.

### 6. Render
```bash
python3 -I _engine/build.py NN_slug --steps tts,layout,render,mix,doc,cover   # about 2.5 min per reel
```
For several reels, run them one after another in the background (Chromium uses 3 workers; parallel reels only slow each other down).
Outputs: `NN_slug.mp4` (about -14 LUFS), `台本.md` (scene table with time, narration, screen text and SE cues, plus the caption and sources), `cover.png`.
Then update `reels/README.md` (the index table) and commit the spec, mp4, 台本.md and cover. `build/` and `se/` are ignored.

### 7. Report to the user
Send the mp4s, 台本.md files and covers. Say plainly:
- whether SE is included (only if the user has put files in `reels/se/`)
- which facts to re-check before posting (anything time-sensitive or marked unconfirmed)
- that the VOICEVOX 青山龍星 terms require prior confirmation for use involving a company (ななはぴ: https://v.seventhh.com/contact/)
- whether the push to GitHub worked

## Look and brand

- Colours come from the account icon: mint background `#E3F4EC`, deep green `#0B7A5E`/`#075E48`, yellow `#FFE066` for subtitle
  highlights, red `#E5484D` only for NG and warnings. Font: Noto Sans CJK JP Black.
- No logo. The user said it is not needed. The top-left pills show `tag` (genre) and `topic`.
- The footnote is always on screen: the spec's `foot` (source or 「最新は〜で確認を」) plus `音声：VOICEVOX:青山龍星`.
  The credit is required by the voice's terms; it also goes at the end of the caption.
- Safe zones: content only in x 70–950 and y 300–1310. Subtitles at y 1330–1560, footnote at about 1572. Instagram's UI covers the
  top 250 px, the right-hand buttons (x > 950 low on the screen) and the caption area at the bottom.

## Caption template

```
<hook sentence, the same claim as the video>

<2–4 short paragraphs or 【見出し】 + ・bullets with the exact dates and numbers>

<the comment question>コメントで教えてください。

英検対策のお問い合わせは、プロフィールのリンクから。

※<source or 最新は〜でご確認ください>
音声：VOICEVOX:青山龍星

#英検 #<topic tags…> #受験生の母 #家庭教師 #オンライン塾
```
Use 8–11 hashtags. The account's regulars are #受験生の母, #家庭教師 and #オンライン塾. Add topic tags such as #英検2級, #大学受験, #都立高校 or #共通テスト.

## Licensing

- **VOICEVOX 青山龍星**: commercial use is OK with the credit 「VOICEVOX:青山龍星」 in the video and the description. Use involving a
  company needs prior confirmation from the character's rights holder (see above). Tell the user; don't decide it for them.
- **効果音ラボ**: free for commercial use and credit is optional, but redistribution and direct links are forbidden. Never commit the mp3s
  and never fetch them by working around the site's protection. The user downloads them (`references/setup.md`).

## Reference files
- `references/hooks.md`: the 12 hook techniques with timing rules and spec snippets. Read it at step 3.
- `references/spec.md`: every spec field, block, fx and time-spec form. Read it at step 4.
- `references/setup.md`: VOICEVOX, fonts, network, SE files and git. Read it at step 1 or when something is missing.
- `scripts/setup_voicevox.sh`: installs and starts the VOICEVOX engine without Docker.
- `scripts/engine/`: the reel engine (`reels/_engine` points here).
