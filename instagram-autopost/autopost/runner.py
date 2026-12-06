"""投稿予定のうち、時刻が来たものを投稿する。"""

from __future__ import annotations

import logging
from dataclasses import dataclass, field
from datetime import datetime, timezone
from typing import Any

from . import state as st
from .api import ContainerError, ContainerTimeout, InstagramAPIError, InstagramClient
from .media import check_video
from .schedule import PostEntry, Schedule

log = logging.getLogger(__name__)


@dataclass
class Outcome:
    entry: PostEntry
    result: str  # published / waiting / error / failed / dry-run
    message: str = ""
    permalink: str | None = None


@dataclass
class RunReport:
    outcomes: list[Outcome] = field(default_factory=list)
    due_count: int = 0
    stopped_reason: str | None = None
    fatal_error: str | None = None

    @property
    def has_errors(self) -> bool:
        return self.fatal_error is not None or any(o.result in ("error", "failed") for o in self.outcomes)


def entry_state(entry: PostEntry, state: st.State, now: datetime) -> str:
    """一覧表示用の状態: published / failed / disabled / processing / error / due / scheduled"""
    status = state.status(entry.id)
    if status in (st.PUBLISHED, st.FAILED):
        return status
    if not entry.enabled:
        return "disabled"
    if status in (st.PROCESSING, st.ERROR):
        return status
    if entry.publish_at is None or entry.publish_at <= now:
        return "due"
    return "scheduled"


def due_entries(schedule: Schedule, state: st.State, now: datetime) -> list[PostEntry]:
    """今投稿すべきものを、優先順に並べて返す。

    1. 処理途中（processing）のもの
    2. publish_at 指定ありで時刻を過ぎたもの（古い順）
    3. publish_at 指定なしのもの（posts.yaml に書いた順）
    """
    due = []
    for entry in schedule.posts:
        if not entry.enabled:
            continue
        status = state.status(entry.id)
        if status in (st.PUBLISHED, st.FAILED):
            continue
        if status != st.PROCESSING and entry.publish_at is not None and entry.publish_at > now:
            continue
        due.append(entry)

    def sort_key(entry: PostEntry) -> tuple[Any, ...]:
        processing = 0 if state.status(entry.id) == st.PROCESSING else 1
        if entry.publish_at is not None:
            return (processing, 0, entry.publish_at.timestamp(), entry.index)
        return (processing, 1, 0.0, entry.index)

    return sorted(due, key=sort_key)


def run(
    schedule: Schedule,
    state: st.State,
    client: InstagramClient | None,
    *,
    now: datetime | None = None,
    dry_run: bool = False,
    max_posts: int | None = None,
) -> RunReport:
    now = now or datetime.now(timezone.utc)
    report = RunReport()
    due = due_entries(schedule, state, now)
    report.due_count = len(due)
    limit = max_posts if max_posts is not None else schedule.max_posts_per_run

    if not due:
        log.info("投稿時刻になっている動画はありません。")
        return report

    targets = due[:limit]
    log.info("投稿対象: %d 件（時刻になっているもの %d 件 / 1回の上限 %d 件）", len(targets), len(due), limit)

    if dry_run:
        for entry in targets:
            src = entry.video if entry.is_url else entry.local_path(schedule.base_dir)
            log.info("[ドライラン] %s %s を投稿します: %s", entry.label, _type_label(entry), src)
            report.outcomes.append(Outcome(entry, "dry-run", "ドライランのため投稿していません"))
        return report

    if client is None:
        raise ValueError("client が必要です。")

    try:
        quota_left = _remaining_quota(client)
        if quota_left is not None and quota_left <= 0:
            report.stopped_reason = "直近24時間の API 投稿数が上限に達しているため、今回は投稿しません。"
            log.warning(report.stopped_reason)
            return report

        for entry in targets:
            if quota_left is not None and quota_left <= 0:
                report.stopped_reason = "直近24時間の API 投稿数の上限に達したため、残りは次回に投稿します。"
                log.warning(report.stopped_reason)
                break
            outcome = process_entry(entry, schedule, state, client)
            report.outcomes.append(outcome)
            if outcome.result == "published" and quota_left is not None:
                quota_left -= 1
    except InstagramAPIError as exc:
        if not exc.is_auth_error:
            raise
        report.fatal_error = str(exc)
        report.stopped_reason = (
            "アクセストークンが無効・期限切れか、投稿の権限がないため中止しました。"
            f"トークンを確認して Secret「IG_ACCESS_TOKEN」を更新してください。（{exc}）"
        )
        log.error("❌ %s", report.stopped_reason)
    return report


def _remaining_quota(client: InstagramClient) -> int | None:
    client.resolve_user_id()  # トークンが無効ならここで止まる（各投稿の失敗回数は増やさない）
    try:
        info = client.publishing_limit()
        total = int((info.get("config") or {}).get("quota_total"))
        used = int(info.get("quota_usage") or 0)
    except InstagramAPIError as exc:
        if exc.is_auth_error:
            raise
        log.debug("投稿上限の確認に失敗しました: %s", exc)
        return None
    except (TypeError, ValueError) as exc:  # 確認できなくても投稿自体は試みる
        log.debug("投稿上限の確認に失敗しました: %s", exc)
        return None
    log.info("直近24時間の API 投稿数: %d / %d", used, total)
    return total - used


def _type_label(entry: PostEntry) -> str:
    return "リール" if entry.media_type == "REELS" else "ストーリーズ"


def process_entry(entry: PostEntry, schedule: Schedule, state: st.State, client: InstagramClient) -> Outcome:
    """1件を投稿する。途中の状態は都度 state.json に保存する。"""
    record = state.record(entry.id)
    log.info("%s %s を投稿します…", entry.label, _type_label(entry))
    for warning in entry.warnings:
        log.warning("  注意: %s", warning)

    # 前回の実行が途中で止まっていた場合は、まずその続きかどうかを確認する（二重投稿防止）
    resumed = _resume_container(record, state, client)
    if resumed == st.PUBLISHED:
        return Outcome(entry, "published", "前回の実行で投稿済みだったことを確認しました。")
    if record.get("attempts", 0) >= schedule.max_attempts:
        return _give_up(entry, record, state, schedule)

    record["attempts"] = record.get("attempts", 0) + 1
    state.save()
    try:
        container_id = resumed or _create_and_upload(entry, record, state, schedule, client)

        status = client.wait_for_container(container_id, timeout=schedule.processing_timeout_seconds)
        media_id = None
        if status != "PUBLISHED":
            log.info("  公開しています…")
            media_id = client.publish(container_id)

        permalink = None
        if media_id:
            try:
                permalink = client.get_media(media_id).get("permalink")
            except InstagramAPIError as exc:
                log.debug("投稿URLの取得に失敗しました: %s", exc)

        record.update(status=st.PUBLISHED, media_id=media_id, permalink=permalink, published_at=st.utc_now_iso())
        record.pop("last_error", None)
        record.pop("last_error_at", None)
        state.save()
        log.info("  投稿しました: %s", permalink or media_id or container_id)
        return Outcome(entry, "published", permalink=permalink)

    except ContainerTimeout as exc:
        record["last_error"] = str(exc)
        state.save()
        log.warning("  %s 次回の実行で続きから再開します。", exc)
        return Outcome(entry, "waiting", f"{exc} 次回の実行で再開します。")

    except InstagramAPIError as exc:
        if exc.is_auth_error:
            # トークン・権限の問題は投稿ごとの失敗として数えず、今回の実行を中止する
            record["attempts"] -= 1
            record["last_error"] = str(exc)
            state.save()
            raise
        return _record_error(entry, record, state, schedule, exc)
    except (OSError, ValueError) as exc:
        return _record_error(entry, record, state, schedule, exc)


def _record_error(
    entry: PostEntry, record: dict[str, Any], state: st.State, schedule: Schedule, exc: Exception
) -> Outcome:
    """投稿の失敗を記録する。max_attempts 回に達したら停止する。"""
    message = str(exc)
    record["status"] = st.ERROR
    record["last_error"] = message
    record["last_error_at"] = st.utc_now_iso()
    if isinstance(exc, ContainerError):
        # 処理に失敗したコンテナは使えないので、次回は作り直す
        record.pop("container_id", None)
        record.pop("uploaded", None)
    if record["attempts"] >= schedule.max_attempts:
        return _give_up(entry, record, state, schedule)
    state.save()
    log.error("  投稿に失敗しました（%d/%d 回目）: %s", record["attempts"], schedule.max_attempts, message)
    return Outcome(entry, "error", message)


def _resume_container(record: dict[str, Any], state: st.State, client: InstagramClient) -> str | None:
    """前回作成したコンテナが使えるならそのIDを返す。すでに公開済みなら PUBLISHED、使えなければ None。"""
    container_id = record.get("container_id")
    if record.get("status") not in (st.PROCESSING, st.ERROR) or not container_id:
        return None
    if not record.get("uploaded"):
        log.info("  前回はアップロード途中で止まっていたため、最初からやり直します。")
        return None
    try:
        code, _ = client.get_container_status(container_id)
    except InstagramAPIError as exc:
        log.info("  前回のコンテナを確認できなかったため、作り直します: %s", exc)
        return None
    if code == "PUBLISHED":
        record.update(status=st.PUBLISHED, published_at=st.utc_now_iso())
        record.pop("last_error", None)
        record.pop("last_error_at", None)
        state.save()
        log.info("  前回の実行で投稿済みでした。")
        return st.PUBLISHED
    if code in ("FINISHED", "IN_PROGRESS"):
        log.info("  前回の続きから再開します（コンテナ %s, 状態 %s）。", container_id, code)
        return container_id
    log.info("  前回のコンテナが使えないため（状態 %s）、作り直します。", code or "不明")
    return None


def _create_and_upload(
    entry: PostEntry, record: dict[str, Any], state: st.State, schedule: Schedule, client: InstagramClient
) -> str:
    video_url: str | None = None
    local_path = None
    if entry.is_url:
        video_url = entry.video
    else:
        local_path = entry.local_path(schedule.base_dir)
        errors, warnings = check_video(local_path, entry.media_type)
        for warning in warnings:
            log.warning("  注意: %s", warning)
        if errors:
            raise ValueError(" / ".join(errors))
        if schedule.upload_mode == "url":
            video_url = schedule.public_url_for(entry)

    container = client.create_video_container(
        entry.media_type,
        video_url=video_url,
        resumable=video_url is None,
        caption=entry.caption if entry.media_type == "REELS" else None,
        share_to_feed=entry.share_to_feed if entry.share_to_feed is not None else True,
        cover_url=entry.cover_url,
        thumb_offset=entry.thumb_offset,
        extra_params=entry.params,
    )
    container_id = str(container["id"])
    record.update(
        status=st.PROCESSING,
        container_id=container_id,
        container_created_at=st.utc_now_iso(),
        uploaded=video_url is not None,
    )
    state.save()
    log.info("  コンテナを作成しました: %s", container_id)

    if video_url is None:
        assert local_path is not None
        log.info("  動画をアップロードしています… (%s)", local_path.name)
        client.upload_video(container_id, local_path, container.get("uri"))
        record["uploaded"] = True
        state.save()
    return container_id


def _give_up(entry: PostEntry, record: dict[str, Any], state: st.State, schedule: Schedule) -> Outcome:
    record["status"] = st.FAILED
    state.save()
    message = (
        f"{schedule.max_attempts} 回失敗したため、この投稿を停止しました。"
        f"原因を直したら state.json から「{entry.id}」の記録を削除すると再試行されます。"
        f"（最後のエラー: {record.get('last_error', '不明')}）"
    )
    log.error("  %s", message)
    return Outcome(entry, "failed", message)
