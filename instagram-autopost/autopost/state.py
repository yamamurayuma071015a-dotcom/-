"""投稿記録（state.json）。同じ動画を二重に投稿しないための記録です。

各投稿（posts.yaml の id ごと）の状態:
  processing … コンテナ作成済み・公開待ち（途中で止まっても次回の実行で続きから再開）
  published  … 投稿済み
  error      … 失敗（次回の実行で再試行）
  failed     … 失敗が max_attempts 回続いたため停止中（記録を消すと再試行されます）
"""

from __future__ import annotations

import json
import os
import tempfile
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

PUBLISHED = "published"
PROCESSING = "processing"
ERROR = "error"
FAILED = "failed"


def utc_now_iso() -> str:
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat()


class State:
    def __init__(self, path: str | Path | None) -> None:
        """path が None のときはファイルに保存しない（手動投稿用）。"""
        self.path = Path(path) if path is not None else None
        self.data: dict[str, Any] = {"version": 1, "posts": {}}
        if self.path is not None and self.path.exists():
            text = self.path.read_text(encoding="utf-8").strip()
            if text:
                loaded = json.loads(text)
                if not isinstance(loaded, dict):
                    raise ValueError(f"{self.path} の形式が正しくありません。")
                self.data.update(loaded)
                self.data.setdefault("posts", {})

    @property
    def posts(self) -> dict[str, dict[str, Any]]:
        return self.data["posts"]

    def get(self, entry_id: str) -> dict[str, Any] | None:
        return self.posts.get(entry_id)

    def record(self, entry_id: str) -> dict[str, Any]:
        """記録を取得（なければ作成）する。"""
        return self.posts.setdefault(entry_id, {})

    def status(self, entry_id: str) -> str | None:
        rec = self.posts.get(entry_id)
        return rec.get("status") if rec else None

    def save(self) -> None:
        """途中で止まってもファイルが壊れないよう、一時ファイルに書いてから置き換える。"""
        if self.path is None:
            return
        self.path.parent.mkdir(parents=True, exist_ok=True)
        text = json.dumps(self.data, ensure_ascii=False, indent=2, sort_keys=True) + "\n"
        fd, tmp = tempfile.mkstemp(prefix=".state-", suffix=".json", dir=self.path.parent)
        try:
            with os.fdopen(fd, "w", encoding="utf-8") as fh:
                fh.write(text)
            os.replace(tmp, self.path)
        except BaseException:
            if os.path.exists(tmp):
                os.unlink(tmp)
            raise
