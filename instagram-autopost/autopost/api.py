"""Instagram API（公式 Graph API）クライアント。動画投稿に必要な部分だけを実装しています。

投稿の流れ:
  1. POST /{ig-user-id}/media          … メディアコンテナを作成（リール / ストーリーズ）
  2. POST rupload.facebook.com/...     … ローカル動画をアップロード（URL 指定時は不要）
  3. GET  /{container-id}?fields=status_code  … 処理完了（FINISHED）まで待つ
  4. POST /{ig-user-id}/media_publish  … 公開
"""

from __future__ import annotations

import json
import logging
import os
import time
from collections.abc import Callable, Mapping
from typing import Any

import requests

log = logging.getLogger(__name__)

INSTAGRAM_HOST = "graph.instagram.com"  # Instagramログインで発行したトークン用
FACEBOOK_HOST = "graph.facebook.com"  # Facebookログイン（Facebookページ連携）で発行したトークン用
UPLOAD_HOST = "rupload.facebook.com"
DEFAULT_API_VERSION = "v25.0"

# 時間をおけば成功する可能性があるエラーコード
TRANSIENT_ERROR_CODES = {1, 2, 4, 17, 32, 341, 613}
# 2207027: コンテナの準備がまだできていない（少し待ってから公開し直す）
TRANSIENT_ERROR_SUBCODES = {2207027}

MEDIA_TYPES = ("REELS", "STORIES")


class InstagramAPIError(RuntimeError):
    """Instagram API がエラーを返した、または通信に失敗した。"""

    def __init__(
        self,
        message: str,
        *,
        http_status: int | None = None,
        code: int | None = None,
        subcode: int | None = None,
        transient: bool = False,
        fbtrace_id: str | None = None,
    ) -> None:
        super().__init__(message)
        self.message = message
        self.http_status = http_status
        self.code = code
        self.subcode = subcode
        self.transient = transient
        self.fbtrace_id = fbtrace_id

    @property
    def is_auth_error(self) -> bool:
        """トークンの期限切れ・権限不足など、投稿ごとではなくアカウント全体の問題か。"""
        code = self.code
        return code in (102, 190) or code == 10 or (code is not None and 200 <= code < 300)

    def __str__(self) -> str:
        parts = [self.message]
        details = []
        if self.http_status:
            details.append(f"HTTP {self.http_status}")
        if self.code is not None:
            details.append(f"code={self.code}")
        if self.subcode is not None:
            details.append(f"subcode={self.subcode}")
        if self.fbtrace_id:
            details.append(f"fbtrace_id={self.fbtrace_id}")
        if details:
            parts.append(f"({', '.join(details)})")
        return " ".join(parts)


class ContainerError(InstagramAPIError):
    """動画の処理に失敗した（形式非対応・期限切れなど）。"""


class ContainerTimeout(RuntimeError):
    """待ち時間内に動画の処理が終わらなかった。次回の実行で続きから再開できる。"""


class ConfigError(RuntimeError):
    """トークンなどの設定が足りない。"""


class InstagramClient:
    def __init__(
        self,
        access_token: str,
        user_id: str | None = None,
        *,
        host: str = INSTAGRAM_HOST,
        api_version: str = DEFAULT_API_VERSION,
        session: requests.Session | None = None,
        timeout: float = 60,
        upload_timeout: float = 900,
        max_retries: int = 3,
        sleep: Callable[[float], None] = time.sleep,
        clock: Callable[[], float] = time.monotonic,
    ) -> None:
        if not access_token:
            raise ConfigError("アクセストークンが設定されていません（IG_ACCESS_TOKEN）。")
        self.access_token = access_token.strip()
        self.user_id = str(user_id).strip() if user_id else None
        self.host = host.strip().removeprefix("https://").strip("/")
        self.api_version = api_version.strip().strip("/")
        self.session = session or requests.Session()
        self.timeout = timeout
        self.upload_timeout = upload_timeout
        self.max_retries = max_retries
        self.sleep = sleep
        self.clock = clock

    @classmethod
    def from_env(cls, env: Mapping[str, str] | None = None, **kwargs: Any) -> InstagramClient:
        env = os.environ if env is None else env
        return cls(
            env.get("IG_ACCESS_TOKEN", ""),
            env.get("IG_USER_ID") or None,
            host=env.get("IG_API_HOST") or INSTAGRAM_HOST,
            api_version=env.get("IG_API_VERSION") or DEFAULT_API_VERSION,
            **kwargs,
        )

    @property
    def uses_instagram_login(self) -> bool:
        return self.host == INSTAGRAM_HOST

    # ------------------------------------------------------------------ 共通処理

    def _url(self, path: str) -> str:
        return f"https://{self.host}/{self.api_version}/{path.lstrip('/')}"

    def _redact(self, text: str) -> str:
        """ログやエラーメッセージにトークンが混ざらないように伏せ字にする。"""
        if self.access_token:
            text = text.replace(self.access_token, "***")
        return text

    def _request(
        self,
        method: str,
        path_or_url: str,
        *,
        params: Mapping[str, Any] | None = None,
        data: Mapping[str, Any] | None = None,
    ) -> dict[str, Any]:
        url = path_or_url if path_or_url.startswith("https://") else self._url(path_or_url)
        params = dict(params or {})
        body = dict(data or {}) if method != "GET" else None
        if method == "GET":
            params["access_token"] = self.access_token
        else:
            assert body is not None
            body["access_token"] = self.access_token

        attempts = self.max_retries + 1
        for attempt in range(1, attempts + 1):
            try:
                resp = self.session.request(method, url, params=params or None, data=body, timeout=self.timeout)
            except requests.RequestException as exc:
                error = InstagramAPIError(self._redact(f"通信エラー: {exc.__class__.__name__}: {exc}"), transient=True)
            else:
                payload, error = self._parse_response(resp)
                if error is None:
                    return payload
            if not error.transient or attempt == attempts:
                raise error
            wait = min(60, 5 * 2 ** (attempt - 1))
            log.warning(
                "一時的なエラーのため %s 秒後に再試行します (%d/%d): %s", wait, attempt, self.max_retries, error
            )
            self.sleep(wait)
        raise AssertionError("unreachable")

    def _parse_response(self, resp: requests.Response) -> tuple[dict[str, Any], InstagramAPIError | None]:
        try:
            payload = resp.json()
        except ValueError:
            payload = None

        if resp.status_code < 400 and isinstance(payload, dict) and "error" not in payload:
            return payload, None

        error = payload.get("error") if isinstance(payload, dict) else None
        if isinstance(error, dict):
            code = error.get("code")
            subcode = error.get("error_subcode")
            message = error.get("error_user_msg") or error.get("message") or "不明なエラー"
            title = error.get("error_user_title")
            if title and title not in message:
                message = f"{title}: {message}"
            transient = (
                bool(error.get("is_transient"))
                or code in TRANSIENT_ERROR_CODES
                or subcode in TRANSIENT_ERROR_SUBCODES
                or resp.status_code >= 500
            )
            return {}, InstagramAPIError(
                self._redact(str(message)),
                http_status=resp.status_code,
                code=code,
                subcode=subcode,
                transient=transient,
                fbtrace_id=error.get("fbtrace_id"),
            )

        text = (resp.text or "")[:300]
        return {}, InstagramAPIError(
            self._redact(f"予期しない応答: {text}"),
            http_status=resp.status_code,
            transient=resp.status_code >= 500 or resp.status_code == 429,
        )

    # ------------------------------------------------------------------ アカウント

    def get_account(self) -> dict[str, Any]:
        """トークンに紐づく Instagram アカウント情報を返す。"""
        if self.uses_instagram_login:
            me = self._request("GET", "me", params={"fields": "user_id,username,account_type,name"})
            if not self.user_id:
                self.user_id = str(me.get("user_id") or me.get("id"))
            return me
        return self._request("GET", self.resolve_user_id(), params={"fields": "id,username,name"})

    def resolve_user_id(self) -> str:
        if self.user_id:
            return self.user_id
        if not self.uses_instagram_login:
            raise ConfigError(
                "Facebookログインのトークンを使う場合は IG_USER_ID（InstagramビジネスアカウントID）を設定してください。"
            )
        self.get_account()
        assert self.user_id
        return self.user_id

    def publishing_limit(self) -> dict[str, Any]:
        """直近24時間の API 投稿数と上限。例: {"quota_usage": 3, "config": {"quota_total": 100, ...}}"""
        res = self._request(
            "GET",
            f"{self.resolve_user_id()}/content_publishing_limit",
            params={"fields": "config,quota_usage"},
        )
        data = res.get("data") or [{}]
        return data[0]

    # ------------------------------------------------------------------ 投稿

    def create_video_container(
        self,
        media_type: str,
        *,
        video_url: str | None = None,
        resumable: bool = False,
        caption: str | None = None,
        share_to_feed: bool | None = None,
        cover_url: str | None = None,
        thumb_offset: int | None = None,
        extra_params: Mapping[str, Any] | None = None,
    ) -> dict[str, Any]:
        """動画用のメディアコンテナを作成する。戻り値の "id" がコンテナID、"uri" がアップロード先。"""
        media_type = media_type.upper()
        if media_type not in MEDIA_TYPES:
            raise ValueError(f"media_type は {MEDIA_TYPES} のいずれかです: {media_type}")
        if bool(video_url) == bool(resumable):
            raise ValueError("video_url と resumable はどちらか一方だけを指定してください。")

        data: dict[str, Any] = {"media_type": media_type}
        if video_url:
            data["video_url"] = video_url
        else:
            data["upload_type"] = "resumable"
        if caption:
            data["caption"] = caption
        if share_to_feed is not None and media_type == "REELS":
            data["share_to_feed"] = "true" if share_to_feed else "false"
        if cover_url:
            data["cover_url"] = cover_url
        if thumb_offset is not None:
            data["thumb_offset"] = str(int(thumb_offset))
        for key, value in (extra_params or {}).items():
            if isinstance(value, bool):
                value = "true" if value else "false"
            elif isinstance(value, (list, dict)):
                value = json.dumps(value, ensure_ascii=False)
            data[key] = value

        res = self._request("POST", f"{self.resolve_user_id()}/media", data=data)
        if "id" not in res:
            raise InstagramAPIError(f"コンテナIDが返されませんでした: {res}")
        return res

    def upload_video(self, container_id: str, path: str | os.PathLike[str], upload_uri: str | None = None) -> None:
        """ローカルの動画ファイルを Meta のサーバーへアップロードする（resumable upload）。"""
        url = upload_uri or f"https://{UPLOAD_HOST}/ig-api-upload/{self.api_version}/{container_id}"
        size = os.path.getsize(path)
        headers = {
            "Authorization": f"OAuth {self.access_token}",
            "offset": "0",
            "file_size": str(size),
        }
        attempts = self.max_retries + 1
        for attempt in range(1, attempts + 1):
            try:
                with open(path, "rb") as fh:
                    resp = self.session.request("POST", url, data=fh, headers=headers, timeout=self.upload_timeout)
            except requests.RequestException as exc:
                error = InstagramAPIError(
                    self._redact(f"アップロード中の通信エラー: {exc.__class__.__name__}: {exc}"), transient=True
                )
            else:
                payload, error = self._parse_response(resp)
                if error is None:
                    if payload.get("success") is False:
                        error = InstagramAPIError(self._redact(f"アップロードに失敗しました: {payload}"))
                    else:
                        return
            if not error.transient or attempt == attempts:
                raise error
            wait = min(60, 5 * 2 ** (attempt - 1))
            log.warning("アップロードを %s 秒後に再試行します (%d/%d): %s", wait, attempt, self.max_retries, error)
            self.sleep(wait)

    def get_container_status(self, container_id: str) -> tuple[str, str]:
        """(status_code, status) を返す。status_code は IN_PROGRESS / FINISHED / ERROR / EXPIRED / PUBLISHED。"""
        res = self._request("GET", container_id, params={"fields": "status_code,status"})
        return str(res.get("status_code") or ""), str(res.get("status") or "")

    def wait_for_container(self, container_id: str, *, timeout: float = 900, interval: float = 10) -> str:
        """コンテナの処理完了を待つ。FINISHED か PUBLISHED を返す。"""
        deadline = self.clock() + timeout
        while True:
            code, detail = self.get_container_status(container_id)
            if code in ("FINISHED", "PUBLISHED"):
                return code
            if code == "ERROR":
                raise ContainerError(f"動画の処理に失敗しました: {detail or '詳細不明'}")
            if code == "EXPIRED":
                raise ContainerError("コンテナの有効期限（24時間）が切れました。")
            if self.clock() >= deadline:
                raise ContainerTimeout(
                    f"{int(timeout)} 秒待っても動画の処理が終わりませんでした（状態: {code or '不明'}）。"
                )
            log.info("  動画を処理中です… (%s)", code or "不明")
            self.sleep(interval)

    def publish(self, container_id: str) -> str:
        """コンテナを公開して、投稿（メディア）IDを返す。同じコンテナは2回公開されないので再試行しても二重投稿にならない。"""
        res = self._request("POST", f"{self.resolve_user_id()}/media_publish", data={"creation_id": container_id})
        if "id" not in res:
            raise InstagramAPIError(f"投稿IDが返されませんでした: {res}")
        return str(res["id"])

    def get_media(self, media_id: str, fields: str = "id,permalink,timestamp,media_type") -> dict[str, Any]:
        return self._request("GET", media_id, params={"fields": fields})

    # ------------------------------------------------------------------ トークン

    def refresh_long_lived_token(self) -> dict[str, Any]:
        """長期トークン（60日）を更新する。発行から24時間以上たっていて、期限切れでないトークンのみ更新可能。

        Instagramログインのトークン専用です。戻り値: {"access_token", "token_type", "expires_in"}
        """
        if not self.uses_instagram_login:
            raise ConfigError(
                "トークン更新は Instagramログイン（graph.instagram.com）のトークンのみ対応しています。"
                "Facebookログインの場合は、期限のないシステムユーザートークンの利用をおすすめします。"
            )
        res = self._request(
            "GET",
            f"https://{INSTAGRAM_HOST}/refresh_access_token",
            params={"grant_type": "ig_refresh_token"},
        )
        if not res.get("access_token"):
            raise InstagramAPIError("新しいトークンが返されませんでした。")
        return res
