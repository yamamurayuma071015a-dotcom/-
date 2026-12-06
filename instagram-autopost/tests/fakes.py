"""テスト用の偽 Instagram API（HTTP レベル）。"""

from __future__ import annotations

import json
from dataclasses import dataclass, field
from typing import Any
from urllib.parse import urlparse

import requests


class FakeResponse:
    def __init__(self, status_code: int, payload: Any) -> None:
        self.status_code = status_code
        self._payload = payload
        self.text = json.dumps(payload) if not isinstance(payload, str) else payload

    def json(self) -> Any:
        if isinstance(self._payload, str):
            raise ValueError("not json")
        return self._payload


@dataclass
class Call:
    method: str
    url: str
    params: dict[str, Any] | None
    data: Any
    headers: dict[str, str] | None
    body_bytes: bytes | None = None

    @property
    def path(self) -> str:
        return urlparse(self.url).path


@dataclass
class FakeGraph:
    """Instagram Graph API の動きをまねる requests.Session の代わり。"""

    token: str = "TEST_TOKEN"
    user_id: str = "17841400000000000"
    username: str = "tutor_official"
    # コンテナが FINISHED になるまでに IN_PROGRESS を返す回数
    processing_polls: int = 1
    # コンテナの処理結果（FINISHED / ERROR など）
    final_status: str = "FINISHED"
    quota_usage: int = 0
    quota_total: int = 100
    # path ごとに一度だけ返すエラー（{"/v25.0/.../media_publish": [(500, {...}), ...]}）
    queued_errors: dict[str, list[tuple[int, Any]]] = field(default_factory=dict)
    fail_network_once: set[str] = field(default_factory=set)

    calls: list[Call] = field(default_factory=list)
    containers: dict[str, dict[str, Any]] = field(default_factory=dict)
    published: list[dict[str, Any]] = field(default_factory=list)
    _next_id: int = 1000

    def _new_id(self) -> str:
        self._next_id += 1
        return str(self._next_id)

    def request(self, method, url, params=None, data=None, headers=None, timeout=None):  # noqa: ANN001
        body_bytes = None
        if hasattr(data, "read"):
            body_bytes = data.read()
            data = None
        call = Call(
            method,
            url,
            dict(params) if params else None,
            dict(data) if isinstance(data, dict) else data,
            headers,
            body_bytes,
        )
        self.calls.append(call)
        path = call.path

        if path in self.fail_network_once:
            self.fail_network_once.discard(path)
            raise requests.ConnectionError(f"connection reset while calling {url}?access_token={self.token}")
        if self.queued_errors.get(path):
            status, payload = self.queued_errors[path].pop(0)
            return FakeResponse(status, payload)

        host = urlparse(url).netloc
        if host == "rupload.facebook.com":
            return self._upload(call)

        token = (params or {}).get("access_token") or (call.data or {}).get("access_token")
        if token != self.token:
            return FakeResponse(
                400, {"error": {"message": "Invalid OAuth access token.", "type": "OAuthException", "code": 190}}
            )

        parts = [p for p in path.split("/") if p]
        if parts == ["refresh_access_token"]:
            return FakeResponse(200, {"access_token": "NEW_TOKEN", "token_type": "bearer", "expires_in": 5183944})
        parts = parts[1:]  # バージョンを除く

        if parts == ["me"]:
            return FakeResponse(
                200, {"id": "999", "user_id": self.user_id, "username": self.username, "account_type": "BUSINESS"}
            )
        if parts == [self.user_id, "content_publishing_limit"]:
            return FakeResponse(
                200,
                {
                    "data": [
                        {
                            "config": {"quota_total": self.quota_total, "quota_duration": 86400},
                            "quota_usage": self.quota_usage,
                        }
                    ]
                },
            )
        if parts == [self.user_id, "media"] and method == "POST":
            cid = self._new_id()
            self.containers[cid] = {
                "params": dict(call.data),
                "polls": 0,
                "uploaded": "video_url" in call.data,
                "status": None,
            }
            res = {"id": cid}
            if call.data.get("upload_type") == "resumable":
                res["uri"] = f"https://rupload.facebook.com/ig-api-upload/v25.0/{cid}"
            return FakeResponse(200, res)
        if parts == [self.user_id, "media_publish"] and method == "POST":
            cid = call.data["creation_id"]
            c = self.containers.get(cid)
            if c is None or c["status"] == "PUBLISHED":
                return FakeResponse(400, {"error": {"message": "Media already published or not found", "code": 9004}})
            c["status"] = "PUBLISHED"
            media_id = f"media-{cid}"
            self.published.append({"media_id": media_id, "container_id": cid, **c["params"]})
            return FakeResponse(200, {"id": media_id})
        if len(parts) == 1 and parts[0] in self.containers:
            c = self.containers[parts[0]]
            if c["status"] is None:
                if not c["uploaded"]:
                    code = "IN_PROGRESS"
                elif c["polls"] < self.processing_polls:
                    c["polls"] += 1
                    code = "IN_PROGRESS"
                else:
                    code = self.final_status
                    c["status"] = code if code != "IN_PROGRESS" else None
            else:
                code = c["status"]
            detail = "Error: video format not supported" if code == "ERROR" else code
            return FakeResponse(200, {"id": parts[0], "status_code": code, "status": detail})
        if len(parts) == 1 and parts[0].startswith("media-"):
            return FakeResponse(200, {"id": parts[0], "permalink": f"https://www.instagram.com/reel/{parts[0]}/"})
        return FakeResponse(404, {"error": {"message": f"Unknown path {path}", "code": 100}})

    def _upload(self, call: Call) -> FakeResponse:
        if (call.headers or {}).get("Authorization") != f"OAuth {self.token}":
            return FakeResponse(401, {"error": {"message": "bad auth", "code": 190}})
        cid = call.path.rsplit("/", 1)[-1]
        c = self.containers.get(cid)
        if c is None:
            return FakeResponse(404, {"error": {"message": "no container", "code": 100}})
        assert call.headers["offset"] == "0"
        assert int(call.headers["file_size"]) == len(call.body_bytes or b"")
        c["uploaded"] = True
        c["bytes"] = len(call.body_bytes or b"")
        return FakeResponse(200, {"success": True, "message": "Upload successful."})


class FakeClock:
    def __init__(self) -> None:
        self.now = 0.0
        self.sleeps: list[float] = []

    def __call__(self) -> float:
        return self.now

    def sleep(self, seconds: float) -> None:
        self.sleeps.append(seconds)
        self.now += seconds
