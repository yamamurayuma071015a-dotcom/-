# 冒頭フック 12選（最初の2秒）

Reference: 「動画編集で離脱されない冒頭フックの作り方 12選」 (an infographic post by @midori_tatsuta). Its main point is that
**the first 2 seconds decide whether a thumb stops scrolling.** The numbers below (0.3 s, ×1.3–1.6 and so on)
come from that post. The engine implements each technique; see `spec.md` for every parameter.

## How to use this catalogue

- Give each reel **one main technique** and put its name in the spec's `"hook"`. It appears in 台本.md.
  Across a batch, rotate techniques: ten reels that all open the same way look templated in the feed.
- Rule that applies to all of them: **something strong is on screen by 2.0 s, and the conclusion by about 1 s if you can.**
  The `check` step prints `hook: first strong visual at X.XXs` and flags LATE if it is over 2.0 s.
- Keep the first narration line short (about 2 s). If the voice takes longer than that to reach the point, put the
  point on screen before the voice says it. That is technique 01, and it is fine to combine it with any other.
- Check the opening by eye: `python3 _engine/hookstrip.py <reel_dir>` writes `build/hook.png`, frames at 0–2.6 s.

## 01 情報で引き込む（INFO）

| # | Technique | Rule of thumb | Good for | Engine |
|---|---|---|---|---|
| 1 | **結論先出し**: show the answer first | Conclusion visible within the first 1 s | Any reel whose answer fits in a word or two (二重払い, 段取り) | Put the key `box`/`stat` at `"at": "S+0.3"`, before the voice says it |
| 2 | **数字ドン出し**: a big number stops the eye | The number takes up about half the screen | Statistics (65%, 494大学, 1.8倍) | `{"k":"stat","n":"65","u":"%","size":400,"burst":true,"at":"S+0.05"}` |
| 3 | **問いかけズーム**: push in on the question text | Question form, 0.5 s push-in (×1.45) | Reels that open with a question to the parent | Scene `fx`: `{"fx":"qzoom","on":1,"at":"S+0.1","scale":1.45,"until":"L02-0.15"}`. Keep the question block narrower than about 600 px |

## 02 対比で引き込む（CONTRAST）

| # | Technique | Rule of thumb | Good for | Engine |
|---|---|---|---|---|
| 4 | **ビフォーアフター** | Flash the after state first. The bigger the gap, the stronger the hook | Growth or decline figures | `{"k":"bars","items":[…before…,{…after…,"hl":true,"at":"S+0.05"}]}`: the after bar grows first |
| 5 | **NG赤バツ→OK** | Show the wrong idea, then the right one. Red vs green reads in one glance | Myths and common misunderstandings (「準2級プラスなら使える」) | `{"k":"ngok","ng":"…","ok":"…","at_x":"L01@…","at_ok":"L02@…"}` |
| 6 | **画面2分割比較** | Stack top/bottom, not left/right: easier to read on a phone | Two dates, two options, A vs B | `{"k":"cmp","dir":"v","cols":[…]}` |

## 03 動きで引き込む（MOTION）

| # | Technique | Rule of thumb | Good for | Engine |
|---|---|---|---|---|
| 7 | **高速カウントダウン** 3・2・1 | 0.3 s per number | 「3つのポイント」 and other list reels | Scene `fx`: `{"fx":"count","at":"S+0","n":3,"step":0.3}`. The scene's blocks start after it |
| 8 | **画面割り込み**: another screen slides in from the side | Slide in within 0.5 s (the engine uses 0.3 s) | A twist: 「ちょっと待って！」 after good news | Scene `fx`: `{"fx":"cut","at":"L02@デモ","tag":"ちょっと待って！","text":"…","sub":"…","y":1000}` |
| 9 | **一瞬ズームイン**: punch in and back | ×1.3–1.6, about 0.6 s in total | The moment the key word lands | Scene `fx`: `{"fx":"punch","on":<block index>,"at":"L01@カナ","scale":1.35}` |

## 04 仕掛けで引き込む（TRICK）

| # | Technique | Rule of thumb | Good for | Engine |
|---|---|---|---|---|
| 10 | **ぼかし→ピント**: a blurred picture suddenly sharpens | In focus within 1 s | Emotional, calm reels | Scene `fx`: `{"fx":"blur","at":"S+0","dur":0.8,"on":1}`. AF corner marks close on block `on` |
| 11 | **一瞬無音→ドン**: stop the sound, then hit | Silence of 0.3 s only | Reveal after a set-up line (「親にできるのは、……段取りです」) | Line `"pause": 0.3` on the reveal line, plus scene `fx` `{"fx":"drop","on":…,"at":"L02"}` (punch with an impact SE) |
| 12 | **タイムライン早送り**: fast-forward through the flow | 4–8× speed, main points only | Processes and schedules, 「この1年」「1〜3月」 | Scene `fx`: `{"fx":"ff","at":"S+0","dur":1.2,"hold":0.4,"speed":"×8","items":[{"d":"1/16","w":"共通テスト"},…,{"d":"3/7","w":"二次","hl":true}],"text":"…"}`. Chips scroll under a playhead; the `hl` chip ends red. Content stays dim until `dur + hold` |

## Notes from the first batch (12/2026)

- 「数字は画面の半分」: `stat` at size 400 is about 650 px wide for "65%". At size 260 it looked like an ordinary heading.
- If the voice says the key word after 2 s (for example 「段取り」 at 2.9 s), shorten the set-up line (「受験直前、保護者にできるのは」 became 「親にできるのは」)
  and move the context onto the screen as text.
- A countdown or blur hides the content for up to about 1 s. That is acceptable because the effect itself is the hook, but the payoff
  (「3つのポイント」, the focused word) should land soon after.
- `qzoom` and `punch` scale the whole content area around one block. Other blocks can move partly off screen for a moment; that is intended.

## Notes from the second batch (reels 12–31)

- Rotate all 12 techniques across a batch of 10. In 20 reels, each technique appeared at least once and none twice in a row.
- 一瞬無音→ドン: the set-up line must be very short (「大事なのは、」) so that the drop lands before 2 s. At 3.5 s it was LATE.
- 一瞬ズームイン / 問いかけズーム on a long question (「いま一番、迷っていることは何ですか？」) pushed the hook to 2.8 s. Shorten the first line to
  one breath.
- 数字ドン出し: `burst` also takes a number (0.8 = 80 % of the default size). Use it when a label sits right under the number, so the rays
  don't cover it. Put the label after the stat, not before it.
- 画面割り込み: give the `cut` no `until`. It holds for its default time, which keeps the twist on screen while the voice explains it.
- Readings learned: 評定 is read ヒョオジョオ, so write ひょうてい. 過去問 is fine as かこもん. Ａ (full-width) reads エイ; anchors use エイ, not エエ.
- Anchors: copy the kana without the `/` and `'` separators that the tts step prints.
