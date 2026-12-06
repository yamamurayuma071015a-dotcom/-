"""コマンドライン: python -m autopost <コマンド>

check          トークンと Instagram アカウントの接続を確認
validate       posts.yaml と動画ファイルをチェック（投稿はしない）
status         投稿予定・投稿済みの一覧
run            時刻になった動画を投稿（--dry-run で確認のみ）
post           指定した動画を今すぐ投稿
reset          投稿記録を消して再投稿できるようにする
refresh-token  長期アクセストークン（60日）を更新
"""

from __future__ import annotations

import argparse
import logging
import os
import sys
import unicodedata
from datetime import datetime, timezone
from pathlib import Path
from zoneinfo import ZoneInfo

from . import state as st
from .api import ConfigError, InstagramAPIError, InstagramClient
from .media import check_video, describe
from .runner import RunReport, due_entries, entry_state, process_entry, run
from .schedule import (
    PostEntry,
    Schedule,
    ScheduleError,
    caption_warnings,
    load_schedule,
    parse_publish_at,
)

log = logging.getLogger("autopost")

STATUS_LABELS = {
    "published": "投稿済み",
    "failed": "停止中（要確認）",
    "disabled": "無効",
    "processing": "処理中",
    "error": "再試行待ち",
    "due": "次回投稿",
    "scheduled": "予約",
}


def load_dotenv(path: Path) -> None:
    """.env（KEY=VALUE 形式）を環境変数に読み込む。すでに設定されている値は上書きしない。"""
    if not path.is_file():
        return
    for line in path.read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, value = line.split("=", 1)
        key = key.strip().removeprefix("export ").strip()
        value = value.strip().strip('"').strip("'")
        if key and key not in os.environ:
            os.environ[key] = value


def make_client() -> InstagramClient:
    return InstagramClient.from_env()


def _pad(text: str, width: int) -> str:
    """全角文字を2文字分として、表示幅をそろえる。"""
    used = sum(2 if unicodedata.east_asian_width(c) in "WF" else 1 for c in text)
    return text + " " * max(1, width - used)


def _fmt_dt(dt: datetime | None, schedule: Schedule) -> str:
    if dt is None:
        return "（指定なし）"
    return dt.astimezone(schedule.timezone).strftime("%Y-%m-%d %H:%M")


def _state_path(args: argparse.Namespace) -> Path:
    return Path(args.state) if args.state else Path(args.schedule).parent / "state.json"


# ---------------------------------------------------------------------- コマンド


def cmd_check(args: argparse.Namespace) -> int:
    client = make_client()
    account = client.get_account()
    print("✅ Instagram に接続できました")
    print(f"  アカウント : @{account.get('username', '?')}")
    if account.get("account_type"):
        print(f"  種類       : {account['account_type']}")
    print(f"  ユーザーID : {client.resolve_user_id()}")
    print(f"  APIホスト  : {client.host} ({client.api_version})")
    try:
        limit = client.publishing_limit()
        total = (limit.get("config") or {}).get("quota_total", "?")
        print(f"  直近24時間のAPI投稿数: {limit.get('quota_usage', 0)} / {total}")
    except InstagramAPIError as exc:
        print(f"  ⚠ 投稿上限を確認できませんでした（投稿権限がない可能性があります）: {exc}")
    return 0


def cmd_validate(args: argparse.Namespace) -> int:
    schedule = load_schedule(args.schedule)
    state = st.State(_state_path(args))
    now = datetime.now(timezone.utc)
    error_count = 0
    warning_count = 0
    print(f"📄 {schedule.path}（{len(schedule.posts)} 件, タイムゾーン {schedule.timezone.key}）")
    for entry in schedule.posts:
        status = entry_state(entry, state, now)
        print(
            f"\n{entry.label} {STATUS_LABELS.get(status, status)} / {_type_label(entry)} / 投稿日時 {_fmt_dt(entry.publish_at, schedule)}"
        )
        warnings = list(entry.warnings)
        errors: list[str] = []
        if status != "published":
            if entry.is_url:
                print(f"  動画: {entry.video}（URL）")
            else:
                path = entry.local_path(schedule.base_dir)
                e, w = check_video(path, entry.media_type)
                errors += e
                warnings += w
                if not e:
                    print(f"  動画: {entry.video}（{describe(path)}）")
                if schedule.upload_mode == "url":
                    print(f"  公開URL: {schedule.public_url_for(entry)}")
        for msg in errors:
            print(f"  ❌ {msg}")
        for msg in warnings:
            print(f"  ⚠ {msg}")
        error_count += len(errors)
        warning_count += len(warnings)
    print()
    if error_count:
        print(f"❌ エラー {error_count} 件、警告 {warning_count} 件")
        return 1
    print(f"✅ 問題ありません（警告 {warning_count} 件）")
    return 0


def cmd_status(args: argparse.Namespace) -> int:
    schedule = load_schedule(args.schedule)
    state = st.State(_state_path(args))
    now = datetime.now(timezone.utc)
    print(f"現在時刻: {now.astimezone(schedule.timezone):%Y-%m-%d %H:%M} ({schedule.timezone.key})\n")
    for entry in schedule.posts:
        status = entry_state(entry, state, now)
        rec = state.get(entry.id) or {}
        line = (
            _pad(STATUS_LABELS.get(status, status), 18)
            + _pad(_fmt_dt(entry.publish_at, schedule), 18)
            + _pad(_type_label(entry), 14)
            + entry.id
        )
        print(line)
        if rec.get("permalink"):
            print(f"{'':18}→ {rec['permalink']}")
        if status in ("error", "failed", "processing") and rec.get("last_error"):
            print(f"{'':18}最後のエラー: {rec['last_error']}")
    orphans = set(state.posts) - {e.id for e in schedule.posts}
    if orphans:
        print(f"\n（posts.yaml から削除された投稿の記録: {len(orphans)} 件）")
    return 0


def cmd_run(args: argparse.Namespace) -> int:
    schedule = load_schedule(args.schedule)
    state = st.State(_state_path(args))
    now = parse_publish_at(args.now, schedule.timezone) if args.now else datetime.now(timezone.utc)

    # 投稿するものがないときは、トークン未設定でもエラーにしない
    client = None
    if not args.dry_run and due_entries(schedule, state, now):
        client = make_client()
    report = run(schedule, state, client, now=now, dry_run=args.dry_run, max_posts=args.max_posts)
    write_github_summary(report, schedule)
    return 1 if report.has_errors else 0


def cmd_post(args: argparse.Namespace) -> int:
    """posts.yaml に書かずに、1本の動画を今すぐ投稿する。"""
    caption = args.caption or ""
    if args.caption_file:
        caption = Path(args.caption_file).read_text(encoding="utf-8").strip()
    problems = caption_warnings(caption)
    if problems:
        for p in problems:
            print(f"❌ {p}")
        return 1

    media_type = "STORIES" if args.type in ("stories", "story") else "REELS"
    entry = PostEntry(
        id=f"manual-{datetime.now(timezone.utc):%Y%m%d%H%M%S}",
        video=args.video,
        caption=caption,
        media_type=media_type,
        publish_at=None,
        share_to_feed=not args.no_feed,
        thumb_offset=args.thumb_offset,
        cover_url=args.cover_url,
        enabled=True,
        params={},
        index=0,
    )
    schedule = Schedule(
        path=Path.cwd() / "_manual.yaml",
        timezone=ZoneInfo("UTC"),
        max_posts_per_run=1,
        max_attempts=1,
        upload_mode="resumable",
        public_base_url=None,
        processing_timeout_seconds=args.timeout,
        posts=[entry],
    )
    state = st.State(None)  # 手動投稿は state.json に記録しない
    outcome = process_entry(entry, schedule, state, make_client())
    if outcome.result == "published":
        print(f"✅ 投稿しました: {outcome.permalink or ''}")
        return 0
    print(f"❌ {outcome.message}")
    return 1


def cmd_reset(args: argparse.Namespace) -> int:
    state = st.State(_state_path(args))
    if args.id not in state.posts:
        print(f"「{args.id}」の記録はありません。")
        return 1
    rec = state.posts[args.id]
    if rec.get("status") == st.PUBLISHED and not args.force:
        print(f"「{args.id}」は投稿済みです。もう一度投稿してよい場合は --force を付けてください。")
        return 1
    del state.posts[args.id]
    state.save()
    print(f"「{args.id}」の記録を削除しました。次回の実行で再び投稿対象になります。")
    return 0


def cmd_refresh_token(args: argparse.Namespace) -> int:
    client = make_client()
    res = client.refresh_long_lived_token()
    token = res["access_token"]
    if os.environ.get("GITHUB_ACTIONS") == "true":
        print(f"::add-mask::{token}")  # GitHub Actions のログで新しいトークンを伏せ字にする
    days = int(res.get("expires_in", 0)) // 86400
    if args.output:
        out = Path(args.output)
        out.write_text(token, encoding="utf-8")
        try:
            out.chmod(0o600)
        except OSError:
            pass
        print(f"✅ トークンを更新しました（有効期限: 約 {days} 日）。{out} に保存しました。")
    else:
        print(f"✅ トークンを更新しました（有効期限: 約 {days} 日）。新しいトークン:")
        print(token)
    return 0


# ---------------------------------------------------------------------- 補助


def _type_label(entry: PostEntry) -> str:
    return "リール" if entry.media_type == "REELS" else "ストーリーズ"


RESULT_LABELS = {
    "published": "✅ 投稿済み",
    "waiting": "⏳ 処理待ち（次回再開）",
    "error": "⚠️ 失敗（次回再試行）",
    "failed": "❌ 停止",
    "dry-run": "🔍 ドライラン",
}


def write_github_summary(report: RunReport, schedule: Schedule) -> None:
    """GitHub Actions の実行結果ページに表を表示する。"""
    path = os.environ.get("GITHUB_STEP_SUMMARY")
    if not path:
        return
    lines = ["## Instagram 自動投稿", ""]
    if report.stopped_reason:
        lines += [f"> {report.stopped_reason}", ""]
    if not report.outcomes:
        lines.append("投稿時刻になっている動画はありませんでした。")
    else:
        lines += ["| 投稿 | 種類 | 結果 | 詳細 |", "| --- | --- | --- | --- |"]
        for o in report.outcomes:
            detail = o.permalink or o.message
            detail = detail.replace("|", "\\|").replace("\n", " ")
            lines.append(
                f"| {o.entry.id} | {_type_label(o.entry)} | {RESULT_LABELS.get(o.result, o.result)} | {detail} |"
            )
    remaining = report.due_count - len(report.outcomes)
    if remaining > 0:
        lines += ["", f"残り {remaining} 件は次回以降に投稿します（max_posts_per_run: {schedule.max_posts_per_run}）。"]
    with open(path, "a", encoding="utf-8") as fh:
        fh.write("\n".join(lines) + "\n")


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(prog="python -m autopost", description="Instagram 動画自動投稿ツール")
    parser.add_argument("--schedule", default="posts.yaml", help="投稿予定ファイル（既定: posts.yaml）")
    parser.add_argument("--state", default=None, help="投稿記録ファイル（既定: posts.yaml と同じ場所の state.json）")
    parser.add_argument("-v", "--verbose", action="store_true", help="詳しいログを表示")
    sub = parser.add_subparsers(dest="command", required=True, metavar="コマンド")

    sub.add_parser("check", help="トークンとアカウントの接続を確認").set_defaults(func=cmd_check)
    sub.add_parser("validate", help="posts.yaml と動画ファイルをチェック").set_defaults(func=cmd_validate)
    sub.add_parser("status", help="投稿予定・投稿済みの一覧").set_defaults(func=cmd_status)

    p = sub.add_parser("run", help="時刻になった動画を投稿")
    p.add_argument("--dry-run", action="store_true", help="投稿せずに、何が投稿されるかだけ表示")
    p.add_argument(
        "--max-posts", type=int, default=None, help="今回投稿する最大件数（既定: posts.yaml の max_posts_per_run）"
    )
    p.add_argument("--now", default=None, help=argparse.SUPPRESS)  # テスト用: 現在時刻を指定
    p.set_defaults(func=cmd_run)

    p = sub.add_parser("post", help="指定した動画を今すぐ投稿")
    p.add_argument("video", help="動画ファイルのパス、または https:// で始まるURL")
    p.add_argument("--caption", default="", help="キャプション")
    p.add_argument("--caption-file", default=None, help="キャプションを書いたテキストファイル")
    p.add_argument("--type", choices=["reels", "stories"], default="reels", help="投稿の種類（既定: reels）")
    p.add_argument("--no-feed", action="store_true", help="リールをフィードに表示しない")
    p.add_argument("--thumb-offset", type=int, default=None, help="カバーにするフレーム（ミリ秒）")
    p.add_argument("--cover-url", default=None, help="カバー画像のURL")
    p.add_argument("--timeout", type=int, default=900, help="動画処理の最大待ち時間（秒）")
    p.set_defaults(func=cmd_post)

    p = sub.add_parser("reset", help="投稿記録を消して再投稿できるようにする")
    p.add_argument("id", help="posts.yaml の id（id を省略した投稿は video の値）")
    p.add_argument("--force", action="store_true", help="投稿済みの記録も削除する")
    p.set_defaults(func=cmd_reset)

    p = sub.add_parser("refresh-token", help="長期アクセストークンを更新（Instagramログインのみ）")
    p.add_argument("--output", default=None, help="新しいトークンを保存するファイル（省略時は画面に表示）")
    p.set_defaults(func=cmd_refresh_token)
    return parser


def main(argv: list[str] | None = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)
    logging.basicConfig(level=logging.DEBUG if args.verbose else logging.INFO, format="%(message)s")
    if not args.verbose:
        logging.getLogger("urllib3").setLevel(logging.WARNING)
    for stream in (sys.stdout, sys.stderr):
        if hasattr(stream, "reconfigure"):
            stream.reconfigure(encoding="utf-8")  # Windows でも日本語を表示できるように

    load_dotenv(Path(args.schedule).parent / ".env")
    try:
        return args.func(args)
    except ScheduleError as exc:
        print(f"❌ {Path(args.schedule).name} に問題があります:", file=sys.stderr)
        for problem in exc.problems:
            print(f"  - {problem}", file=sys.stderr)
        return 2
    except ConfigError as exc:
        print(f"❌ 設定エラー: {exc}", file=sys.stderr)
        return 2
    except InstagramAPIError as exc:
        print(f"❌ Instagram API エラー: {exc}", file=sys.stderr)
        return 1
