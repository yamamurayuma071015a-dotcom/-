"""投稿予定ファイル（posts.yaml）の読み込みとチェック。"""

from __future__ import annotations

import re
from dataclasses import dataclass, field
from datetime import date, datetime, time
from pathlib import Path
from typing import Any
from urllib.parse import quote
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

import yaml

CAPTION_MAX_CHARS = 2200
CAPTION_MAX_HASHTAGS = 30
CAPTION_MAX_MENTIONS = 20

TYPE_ALIASES = {
    "reels": "REELS",
    "reel": "REELS",
    "リール": "REELS",
    "stories": "STORIES",
    "story": "STORIES",
    "ストーリーズ": "STORIES",
    "ストーリー": "STORIES",
}

TOP_LEVEL_KEYS = {
    "timezone",
    "max_posts_per_run",
    "max_attempts",
    "upload_mode",
    "public_base_url",
    "processing_timeout_seconds",
    "posts",
}
POST_KEYS = {
    "id",
    "video",
    "caption",
    "publish_at",
    "type",
    "share_to_feed",
    "thumb_offset",
    "cover_url",
    "enabled",
    "params",
}

DATETIME_FORMATS = (
    "%Y-%m-%d %H:%M",
    "%Y-%m-%d %H:%M:%S",
    "%Y-%m-%dT%H:%M",
    "%Y-%m-%dT%H:%M:%S",
    "%Y-%m-%d",
)

HASHTAG_RE = re.compile(r"#[^\s#@]+")
# 「caption: 本文 #タグ」のように1行で書いた行（YAML では「 #」以降がコメントとして消えてしまう）
INLINE_CAPTION_RE = re.compile(r"^\s*(?:-\s+)?caption\s*:[ \t]*(?P<value>[^|>\"'\s].*|#.*)$")
MENTION_RE = re.compile(r"(?<![\w.])@[\w.]+")


class ScheduleError(ValueError):
    """posts.yaml の内容に問題がある。"""

    def __init__(self, problems: list[str]) -> None:
        super().__init__("\n".join(problems))
        self.problems = problems


@dataclass
class PostEntry:
    id: str
    video: str
    caption: str
    media_type: str
    publish_at: datetime | None
    share_to_feed: bool | None
    thumb_offset: int | None
    cover_url: str | None
    enabled: bool
    params: dict[str, Any]
    index: int
    warnings: list[str] = field(default_factory=list)

    @property
    def is_url(self) -> bool:
        return self.video.startswith(("http://", "https://"))

    def local_path(self, base_dir: Path) -> Path:
        path = Path(self.video).expanduser()
        return path if path.is_absolute() else (base_dir / path)

    @property
    def label(self) -> str:
        return f"[{self.id}]"


@dataclass
class Schedule:
    path: Path
    timezone: ZoneInfo
    max_posts_per_run: int
    max_attempts: int
    upload_mode: str
    public_base_url: str | None
    processing_timeout_seconds: int
    posts: list[PostEntry]

    @property
    def base_dir(self) -> Path:
        return self.path.parent

    def public_url_for(self, entry: PostEntry) -> str:
        """upload_mode: url のとき、ローカルの動画パスから公開URLを組み立てる。"""
        if not self.public_base_url:
            raise ValueError("public_base_url が設定されていません。")
        rel = Path(entry.video).as_posix().removeprefix("./")
        return f"{self.public_base_url.rstrip('/')}/{quote(rel)}"


def parse_publish_at(value: Any, tz: ZoneInfo) -> datetime:
    """'2026-12-10 19:00' のような日時を、タイムゾーン付きの datetime にする。"""
    if isinstance(value, datetime):
        dt = value
    elif isinstance(value, date):
        dt = datetime.combine(value, time())
    elif isinstance(value, str):
        text = value.strip().replace("/", "-")
        if text.endswith(("Z", "z")):
            text = text[:-1] + "+00:00"
        try:
            dt = datetime.fromisoformat(text)
        except ValueError:
            for fmt in DATETIME_FORMATS:
                try:
                    dt = datetime.strptime(text, fmt)
                    break
                except ValueError:
                    continue
            else:
                raise ValueError(f"日時として読めません: {value!r}（例: 2026-12-10 19:00）") from None
    else:
        raise ValueError(f"日時として読めません: {value!r}（例: 2026-12-10 19:00）")
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=tz)
    return dt


def _as_bool(value: Any, name: str, problems: list[str], where: str) -> bool | None:
    if value is None:
        return None
    if isinstance(value, bool):
        return value
    if isinstance(value, str) and value.strip().lower() in ("true", "yes", "on", "はい"):
        return True
    if isinstance(value, str) and value.strip().lower() in ("false", "no", "off", "いいえ"):
        return False
    problems.append(f"{where}: {name} は true / false で指定してください（現在: {value!r}）")
    return None


def caption_warnings(caption: str) -> list[str]:
    """キャプションの制限チェック（制限を超えると投稿が失敗します）。"""
    problems = []
    if len(caption) > CAPTION_MAX_CHARS:
        problems.append(f"キャプションが {len(caption)} 文字あります（上限 {CAPTION_MAX_CHARS} 文字）")
    tags = HASHTAG_RE.findall(caption)
    if len(tags) > CAPTION_MAX_HASHTAGS:
        problems.append(f"ハッシュタグが {len(tags)} 個あります（上限 {CAPTION_MAX_HASHTAGS} 個）")
    mentions = MENTION_RE.findall(caption)
    if len(mentions) > CAPTION_MAX_MENTIONS:
        problems.append(f"@メンションが {len(mentions)} 個あります（上限 {CAPTION_MAX_MENTIONS} 個）")
    return problems


def find_inline_hashtag_captions(text: str) -> list[int]:
    """1行で書いたキャプションに「#」が含まれる行番号を返す。"""
    lines = []
    for lineno, line in enumerate(text.splitlines(), start=1):
        m = INLINE_CAPTION_RE.match(line)
        if not m:
            continue
        value = m.group("value")
        if value.startswith("#") or re.search(r"\s#", value):
            lines.append(lineno)
    return lines


def load_schedule(path: str | Path) -> Schedule:
    """posts.yaml を読み込む。問題があれば ScheduleError（問題点の一覧つき）を投げる。

    書き間違いで意図しないタイミングに投稿されるのを防ぐため、1か所でも問題があれば全体を読み込みません。
    """
    path = Path(path)
    if not path.exists():
        raise ScheduleError([f"{path} が見つかりません。"])
    text = path.read_text(encoding="utf-8")
    try:
        raw = yaml.safe_load(text)
    except yaml.YAMLError as exc:
        raise ScheduleError([f"{path.name} の書式が正しくありません（YAMLエラー）:\n{exc}"]) from None

    if raw is None:
        raw = {}
    if isinstance(raw, list):  # posts: を省略してリストだけ書いた場合も受け付ける
        raw = {"posts": raw}
    if not isinstance(raw, dict):
        raise ScheduleError([f"{path.name} の一番上は「設定: 値」の形で書いてください。"])

    problems: list[str] = []
    for lineno in find_inline_hashtag_captions(text):
        problems.append(
            f"{lineno} 行目: キャプションを1行で書くと「#」以降（ハッシュタグ）が消えてしまいます。"
            "「caption: |」と書いて、次の行から（字下げして）本文を書いてください。"
        )
    for key in raw:
        if key not in TOP_LEVEL_KEYS:
            problems.append(f"不明な設定項目です: {key!r}（使える項目: {', '.join(sorted(TOP_LEVEL_KEYS))}）")

    tz_name = str(raw.get("timezone") or "Asia/Tokyo")
    try:
        tz = ZoneInfo(tz_name)
    except (ZoneInfoNotFoundError, ValueError):
        problems.append(f"timezone が正しくありません: {tz_name!r}（例: Asia/Tokyo）")
        tz = ZoneInfo("Asia/Tokyo")

    def positive_int(key: str, default: int) -> int:
        value = raw.get(key, default)
        if isinstance(value, bool) or not isinstance(value, int) or value < 1:
            problems.append(f"{key} は 1 以上の整数で指定してください（現在: {value!r}）")
            return default
        return value

    max_posts_per_run = positive_int("max_posts_per_run", 1)
    max_attempts = positive_int("max_attempts", 3)
    processing_timeout = positive_int("processing_timeout_seconds", 900)

    upload_mode = str(raw.get("upload_mode") or "resumable").strip().lower()
    if upload_mode not in ("resumable", "url"):
        problems.append(f"upload_mode は resumable か url で指定してください（現在: {upload_mode!r}）")
    public_base_url = raw.get("public_base_url") or None
    if public_base_url is not None:
        public_base_url = str(public_base_url).strip()
        if not public_base_url.startswith("https://"):
            problems.append("public_base_url は https:// で始まるURLにしてください。")
    if upload_mode == "url" and not public_base_url:
        problems.append("upload_mode: url のときは public_base_url（動画を公開しているURLの先頭部分）が必要です。")

    posts_raw = raw.get("posts") or []
    if not isinstance(posts_raw, list):
        problems.append("posts: の下は「- video: ...」の形のリストで書いてください。")
        posts_raw = []

    posts: list[PostEntry] = []
    seen_ids: dict[str, int] = {}
    for i, item in enumerate(posts_raw, start=1):
        where = f"posts の {i} 件目"
        if not isinstance(item, dict):
            problems.append(f"{where}: 「video: ...」などの項目を書いてください。")
            continue
        for key in item:
            if key not in POST_KEYS:
                problems.append(f"{where}: 不明な項目です: {key!r}（使える項目: {', '.join(sorted(POST_KEYS))}）")

        video = item.get("video")
        if not video or not isinstance(video, str):
            problems.append(f"{where}: video（動画ファイルのパスまたはURL）は必須です。")
            continue
        video = video.strip()

        entry_id = str(item.get("id") if item.get("id") is not None else video).strip()
        where = f"posts の {i} 件目 [{entry_id}]"
        if entry_id in seen_ids:
            problems.append(
                f"{where}: id が {seen_ids[entry_id]} 件目と重複しています。"
                "同じ動画を複数回投稿する場合は、それぞれに別の id を付けてください。"
            )
        seen_ids[entry_id] = i

        type_raw = str(item.get("type") or "reels").strip()
        media_type = TYPE_ALIASES.get(type_raw.lower()) or TYPE_ALIASES.get(type_raw)
        if not media_type:
            problems.append(f"{where}: type は reels か stories で指定してください（現在: {type_raw!r}）")
            media_type = "REELS"

        caption_value = item.get("caption")
        caption = "" if caption_value is None else str(caption_value).strip()

        publish_at = None
        if item.get("publish_at") is not None:
            try:
                publish_at = parse_publish_at(item["publish_at"], tz)
            except ValueError as exc:
                problems.append(f"{where}: publish_at {exc}")

        share_to_feed = _as_bool(item.get("share_to_feed"), "share_to_feed", problems, where)
        enabled = _as_bool(item.get("enabled"), "enabled", problems, where)

        thumb_offset = item.get("thumb_offset")
        if thumb_offset is not None and (
            isinstance(thumb_offset, bool) or not isinstance(thumb_offset, int) or thumb_offset < 0
        ):
            problems.append(f"{where}: thumb_offset はミリ秒（0以上の整数）で指定してください。")
            thumb_offset = None

        cover_url = item.get("cover_url") or None
        if cover_url is not None and not str(cover_url).startswith("https://"):
            problems.append(f"{where}: cover_url は https:// で始まる画像URLにしてください。")

        params = item.get("params") or {}
        if not isinstance(params, dict):
            problems.append(f"{where}: params は「名前: 値」の形で書いてください。")
            params = {}

        entry = PostEntry(
            id=entry_id,
            video=video,
            caption=caption,
            media_type=media_type,
            publish_at=publish_at,
            share_to_feed=share_to_feed,
            thumb_offset=thumb_offset,
            cover_url=str(cover_url) if cover_url else None,
            enabled=True if enabled is None else enabled,
            params=dict(params),
            index=i,
        )
        for msg in caption_warnings(caption):
            problems.append(f"{where}: {msg}")
        if media_type == "STORIES" and caption:
            entry.warnings.append("ストーリーズにはキャプションを付けられないため、caption は無視されます。")
        if media_type == "REELS" and not caption:
            entry.warnings.append("キャプションが空です。")
        posts.append(entry)

    if problems:
        raise ScheduleError(problems)

    return Schedule(
        path=path,
        timezone=tz,
        max_posts_per_run=max_posts_per_run,
        max_attempts=max_attempts,
        upload_mode=upload_mode,
        public_base_url=public_base_url,
        processing_timeout_seconds=processing_timeout,
        posts=posts,
    )
