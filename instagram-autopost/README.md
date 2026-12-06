# Instagram 動画 自動投稿システム

`posts.yaml` に「どの動画を・いつ・どんなキャプションで」と書いておくと、
**GitHub Actions が1時間ごとに自動でチェックして、時刻になった動画を Instagram に投稿**します。

- パソコンを起動しておく必要はありません（GitHub のサーバーで動きます。追加費用なし）
- Meta（Instagram）公式の API を使うので、アカウント凍結のリスクがある非公式ツールとは違います
- **リール**と**ストーリーズ**の動画に対応しています
- 投稿済みの記録を残すので、同じ動画が二重に投稿されることはありません
- 失敗したら自動で再試行し、それでもダメなら GitHub からメールで通知されます

```
 あなた                         GitHub（1時間ごとに自動実行）              Instagram
┌──────────────┐  push   ┌──────────────────────────────┐  公式API  ┌──────────┐
│ videos/ に動画 │ ─────▶ │ posts.yaml を読む               │ ───────▶ │ リール /  │
│ posts.yaml に  │         │ → 時刻になった動画をアップロード │           │ ストーリーズ│
│ 予定を書く     │         │ → 投稿して state.json に記録     │           └──────────┘
└──────────────┘         └──────────────────────────────┘
```

---

## ⚠ はじめに：このリポジトリは「公開（Public）」設定です

今のリポジトリは誰でも見られる設定になっています。このままだと、

- `videos/` に置いた動画や `posts.yaml` のキャプションが、**Instagram に投稿される前から誰でも見られます**
- 投稿の記録（`state.json`）や GitHub Actions の実行ログも公開されます

（アクセストークンは GitHub の Secret に保存するので公開されません）

投稿前の動画を見られたくない場合は、リポジトリを **非公開（Private）** にしてください：
リポジトリの **Settings → General → 一番下の Danger Zone → Change repository visibility → Make private**。
非公開でも GitHub Actions は毎月 2,000 分まで無料で、このシステムの利用（1時間ごと）なら月 800 分程度に収まります。
※ 同じリポジトリのホームページ（index.html）を GitHub Pages で公開している場合、無料プランでは非公開リポジトリで Pages を使えません。その場合は、このシステムだけ別の非公開リポジトリに分けるのがおすすめです。

---

## 準備（最初の1回だけ）

### 1. Instagram を「プロアカウント」にする

API で投稿できるのは **ビジネスアカウント** か **クリエイターアカウント** だけです。
Instagram アプリの **設定 → アカウントの種類とツール → プロアカウントに切り替える** から無料で切り替えられます。

### 2. Meta の開発者アプリを作って、アクセストークンを取得する

> 画面の表記は Meta 側の変更で少し変わることがあります。

1. <https://developers.facebook.com/> に Facebook アカウントでログインし、**マイアプリ → アプリを作成**
2. ユースケースで **「Instagram でメッセージとコンテンツを管理」**（Instagram API）を選んで作成
3. アプリの管理画面で **ユースケース → Instagram API → 「Instagramログインによる API 設定」** を開く
4. **「アクセストークンを生成」** の欄で、投稿したい Instagram アカウントを追加してログイン・許可する
   - 招待が必要と表示された場合は、Instagram アプリの **設定 → ウェブサイトのアクセス許可 → アプリとウェブサイト → テスター招待** で承認します
   - 許可する権限: `instagram_business_basic`、`instagram_business_content_publish`
5. 表示された **アクセストークン**（長い英数字）をコピーします。これは **60日間有効** な長期トークンです

自分のアカウントに投稿するだけなら、アプリの審査（App Review）や公開は不要です（開発モードのままで使えます）。

### 3. GitHub に「Secret」としてトークンを登録する

リポジトリの **Settings → Secrets and variables → Actions → New repository secret** で登録します。

| Name | Secret（値） | 必須 |
| --- | --- | --- |
| `IG_ACCESS_TOKEN` | 手順2でコピーしたアクセストークン | 必須 |
| `GH_PAT` | トークン自動更新用（下の「トークンの自動更新」を参照） | おすすめ |

### 4. main ブランチに取り込む

GitHub の自動実行（1時間ごと）は **main ブランチ** でだけ動きます。
このシステムのファイルを main ブランチにマージ（Pull Request を作成してマージ）してください。

### 5. 接続テスト

1. リポジトリの **Actions** タブ → 左の **「Instagram 自動投稿」** → **Run workflow**
2. 実行内容で **`check`** を選んで実行
3. 実行結果に `✅ Instagram に接続できました  アカウント : @あなたのアカウント` と出れば準備完了です

---

## 使い方（投稿するたびに）

### 1. 動画を `videos/` フォルダに入れる

GitHub の画面で `instagram-autopost/videos` を開き、**Add file → Upload files** からアップロードできます。

- ブラウザからアップロードできるのは **1ファイル 25MB まで** です。それより大きい動画は [GitHub Desktop](https://desktop.github.com/) などを使ってください（GitHub は 1ファイル 100MB まで）
- ファイル名は半角英数字（例: `eiken_tips_01.mp4`）がおすすめです

### 2. `posts.yaml` に投稿予定を書く

GitHub の画面で `instagram-autopost/posts.yaml` を開き、鉛筆マーク（Edit）から編集して **Commit changes** で保存します。

```yaml
posts:
  - id: eiken-tips-01
    video: videos/eiken_tips_01.mp4
    publish_at: 2026-12-10 19:00
    caption: |
      英検2級に一発合格するための3つのコツ📚
      保存して何度も見返してね！

      #英検 #英検2級 #オンライン家庭教師

  - id: study-room-tour
    video: videos/study_room_tour.mp4
    publish_at: 2026-12-12 20:30
    caption: |
      オンライン自習室の様子をご紹介します✨
      #オンライン自習室 #受験生
```

保存すると自動で書き方のチェックが走ります（Actions タブで ✅ か ❌ を確認できます）。
あとは `publish_at` の時刻を過ぎた最初の自動実行で投稿されます。

### 3. 投稿されたか確認する

- **Actions** タブ → 「Instagram 自動投稿」の実行結果に、投稿した動画と Instagram の URL が表示されます
- `state.json` に投稿の記録（投稿日時・URL）が自動で追加されます
- 一覧を見たいときは Run workflow で **`status`** を実行します

---

## `posts.yaml` の書き方

### 全体の設定

| 項目 | 説明 | 既定値 |
| --- | --- | --- |
| `timezone` | `publish_at` を読むときのタイムゾーン | `Asia/Tokyo` |
| `max_posts_per_run` | 1回の実行（1時間ごと）で投稿する最大数。連投防止用 | `1` |
| `max_attempts` | 失敗したときに何回まで試すか | `3` |
| `processing_timeout_seconds` | Instagram 側の動画処理を待つ最大秒数（超えたら次回の実行で続きから） | `900` |
| `upload_mode` | `resumable`（動画ファイルを直接アップロード）/ `url`（公開URLから取得させる） | `resumable` |
| `public_base_url` | `upload_mode: url` のときの、動画を公開しているURLの先頭部分 | なし |

### 投稿ごとの項目（`posts:` の下）

| 項目 | 説明 | 既定値 |
| --- | --- | --- |
| `video` | **必須。** 動画ファイルのパス（`videos/xxx.mp4`）または `https://` で始まる動画URL | — |
| `caption` | キャプション。**必ず `caption: |` と書いて次の行から**書いてください（下の注意を参照） | なし |
| `publish_at` | 投稿日時（例: `2026-12-10 19:00`）。省略すると「次の実行」で投稿 | なし |
| `id` | 投稿の名前（記録用）。同じ動画を2回投稿したいときは別々の id を付ける | `video` の値 |
| `type` | `reels`（リール）/ `stories`（ストーリーズ） | `reels` |
| `share_to_feed` | リールをプロフィールのグリッドにも表示するか | `true` |
| `thumb_offset` | カバーにするフレーム（動画の先頭からのミリ秒。例: `2000` = 2秒目） | 先頭 |
| `cover_url` | カバー画像のURL（JPEG） | なし |
| `enabled` | `false` にするとその投稿だけ一時停止 | `true` |
| `params` | API に追加で渡すパラメータ（上級者向け。例: `collaborators`） | なし |

### ⚠ キャプションの書き方に注意

YAML では「` #`」以降がコメント（メモ）扱いになるため、次のように1行で書くと **ハッシュタグが消えてしまいます**。

```yaml
caption: 英検のコツ #英検 #オンライン家庭教師     # ← ❌ 「英検のコツ」しか投稿されない
```

必ず `|` を使って、次の行から字下げして書いてください。このシステムは上の書き方を見つけるとエラーにして、投稿を止めます。

```yaml
caption: |                                        # ← ✅
  英検のコツ
  #英検 #オンライン家庭教師
```

### 投稿のタイミング

- 自動実行は **毎時17分ごろ**（GitHub の混雑で数分〜数十分遅れることがあります）。`publish_at: 19:00` なら 19:17 ごろに投稿されます
- `publish_at` を書かない投稿は、上から順番に「次の実行」で投稿されます。`max_posts_per_run: 1` なら1時間に1本ずつです
- 実行の時刻を変えたい場合は `.github/workflows/instagram-autopost.yml` の `cron` を編集します（時刻は UTC = 日本時間 −9時間）。例: 毎日 19:05（日本時間）だけ実行 → `"5 10 * * *"`

---

## 動画の条件（Instagram の仕様・2026年時点。変更されることがあります）

| | リール | ストーリーズ |
| --- | --- | --- |
| 形式 | MP4 / MOV（映像 H.264 か HEVC、音声 AAC） | 同左 |
| 長さ | 3秒〜15分 | 3秒〜60秒 |
| サイズ | 300MB まで | 100MB まで |
| 縦横比 | 縦長 9:16 推奨（例: 1080×1920） | 9:16 推奨 |

- スマホで撮影・編集した動画や、CapCut などで書き出した MP4 であれば、ほぼそのまま使えます
- `posts.yaml` を保存したときの自動チェックで、長さ・形式・向きなどに問題があれば警告が表示されます
- API で投稿できるのは **24時間で100件まで** です
- 音源（Instagram の楽曲ライブラリ）やフィルター、トリミングなど、アプリでしかできない編集は API では付けられません。動画にあらかじめ入れておいてください

---

## トークンの自動更新（GH_PAT）

アクセストークンは **60日で期限切れ** になります。
`GH_PAT` を登録しておくと、毎月1日と15日に「Instagram トークン更新」ワークフローが自動でトークンを更新し、Secret を書き換えます。

**GH_PAT の作り方**

1. GitHub 右上のアイコン → **Settings → Developer settings → Personal access tokens → Fine-grained tokens → Generate new token**
2. **Repository access** で「Only select repositories」→ このリポジトリを選ぶ
3. **Permissions → Repository permissions → Secrets** を **Read and write** にする（それ以外は不要）
4. 有効期限を決めて（最長1年など）**Generate token** → 表示されたトークンをコピー
5. このリポジトリの Secret に `GH_PAT` という名前で登録

`GH_PAT` を登録しない場合は、60日以内に手順2のトークン生成をやり直し、`IG_ACCESS_TOKEN` を手動で更新してください（更新しないと投稿が失敗し、エラーメールが届きます）。

---

## うまくいかないとき

| 症状 | 対処 |
| --- | --- |
| Actions の結果が ❌ で「posts.yaml に問題があります」 | 表示された行・項目を直して保存し直してください |
| 「アクセストークンが設定されていません」 | Secret `IG_ACCESS_TOKEN` を登録してください |
| `code=190`（Invalid OAuth access token） | トークンが無効・期限切れです。トークンを再生成して Secret を更新してください |
| 「動画の処理に失敗しました」 | 動画の形式が条件に合っていない可能性があります。MP4（H.264/AAC）で書き出し直してください |
| 「◯回失敗したため、この投稿を停止しました」 | 原因を直したあと、`state.json` からその投稿の記録（`"id名": { ... }` のまとまり）を削除するか、`posts.yaml` の `id` を別の名前に変えると再挑戦します |
| 時刻を過ぎても投稿されない | main ブランチに入っているか、Actions タブでワークフローが有効になっているかを確認してください。公開リポジトリでは、60日間リポジトリに変更がないと自動実行が止まります（Actions タブから再開できます） |
| 動画のアップロードで失敗し続ける | `upload_mode: url` に切り替えて、公開URL経由で渡す方法を試してください（下記） |

**失敗の通知について：** 自動実行が失敗すると、GitHub からメールが届きます（Settings → Notifications → Actions で設定）。
GitHub の仕様で、通知は「ワークフローの `cron` の行を最後に編集した人」に送られます。通知が届かない場合は、
`.github/workflows/instagram-autopost.yml` の `cron` の行をご自身で一度編集（例: `17` → `18`）して保存してください。

### upload_mode: url（予備の方法）

通常は動画ファイルを直接アップロードしますが、うまくいかない場合は Instagram に動画の URL を渡して取りに来てもらうこともできます。
リポジトリが公開設定なら、GitHub 上のファイルの URL を使えます。

```yaml
upload_mode: url
public_base_url: https://raw.githubusercontent.com/<ユーザー名>/<リポジトリ名>/main/instagram-autopost
```

---

## パソコンで動かす場合（任意）

GitHub Actions を使わずに、自分のパソコンで動かすこともできます（Python 3.10 以上）。

```bash
cd instagram-autopost
pip install -r requirements.txt
cp .env.example .env              # .env を開いて IG_ACCESS_TOKEN を書き込む

python -m autopost check          # 接続確認
python -m autopost validate       # posts.yaml と動画のチェック
python -m autopost status         # 投稿予定の一覧
python -m autopost run --dry-run  # 何が投稿されるかだけ確認
python -m autopost run            # 時刻になった動画を投稿

# posts.yaml に書かずに、今すぐ1本投稿
python -m autopost post videos/sample.mp4 --caption "今日の授業の様子です #オンライン家庭教師"

# 停止した投稿をやり直す
python -m autopost reset eiken-tips-01
```

`run` を cron（Mac/Linux）やタスクスケジューラ（Windows）で定期実行すれば、GitHub と同じように自動投稿できます。
**GitHub Actions と同時に使う場合は、どちらか一方だけで投稿してください**（投稿記録 state.json が別々になるため）。

### Facebook ログインのトークンを使う場合

Facebook ページと連携した「Facebookログイン」方式のトークン（例: 期限のないシステムユーザートークン）も使えます。
その場合は Secret に `IG_USER_ID`（Instagram ビジネスアカウントID）を追加し、
**Settings → Secrets and variables → Actions → Variables** に `IG_API_HOST` = `graph.facebook.com` を登録してください。
トークン自動更新のワークフローは不要なので、Actions タブで無効にしてください。

---

## ファイル構成

```
instagram-autopost/
├── posts.yaml          ← 投稿予定（ここを編集）
├── videos/             ← 動画を入れるフォルダ
├── state.json          ← 投稿記録（自動で更新されます。基本的に編集不要）
├── autopost/           ← プログラム本体
│   ├── api.py          …… Instagram API との通信
│   ├── schedule.py     …… posts.yaml の読み込み・チェック
│   ├── runner.py       …… 投稿の実行（再開・再試行・二重投稿防止）
│   ├── media.py        …… 動画ファイルのチェック
│   ├── state.py        …… 投稿記録
│   └── cli.py          …… コマンド
├── tests/              ← 自動テスト
├── requirements.txt
└── .env.example        ← パソコンで動かすときの設定の見本

.github/workflows/
├── instagram-autopost.yml       ← 1時間ごとの自動投稿・保存時のチェック
└── instagram-token-refresh.yml  ← トークンの自動更新（毎月1日・15日）
```
