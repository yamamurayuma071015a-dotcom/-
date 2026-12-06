"""動画ファイルのチェック（ffprobe があれば長さ・コーデックなども確認）。

Instagram の動画仕様（主なもの）:
  リール      : MP4/MOV, H.264 か HEVC, 音声 AAC, 3秒〜15分, 300MB まで, 縦長 9:16 推奨
  ストーリーズ: MP4/MOV, H.264 か HEVC, 音声 AAC, 3秒〜60秒, 100MB まで
仕様は変わることがあるため、ここでの判定は「警告」として表示し、投稿自体は止めません。
"""

from __future__ import annotations

import json
import shutil
import subprocess
from dataclasses import dataclass
from pathlib import Path

SPECS = {
    "REELS": {"max_bytes": 300 * 1024 * 1024, "min_sec": 3, "max_sec": 15 * 60},
    "STORIES": {"max_bytes": 100 * 1024 * 1024, "min_sec": 3, "max_sec": 60},
}
VIDEO_EXTENSIONS = {".mp4", ".mov"}
VIDEO_CODECS = {"h264", "hevc"}
AUDIO_CODECS = {"aac"}
GITHUB_FILE_LIMIT = 100 * 1024 * 1024


@dataclass
class VideoInfo:
    duration: float | None = None
    width: int | None = None
    height: int | None = None
    video_codec: str | None = None
    audio_codec: str | None = None
    fps: float | None = None


def probe(path: Path) -> VideoInfo | None:
    """ffprobe で動画の情報を取得する。ffprobe がない・読めない場合は None。"""
    ffprobe = shutil.which("ffprobe")
    if not ffprobe:
        return None
    try:
        out = subprocess.run(
            [ffprobe, "-v", "error", "-print_format", "json", "-show_format", "-show_streams", str(path)],
            capture_output=True,
            text=True,
            timeout=60,
            check=True,
        ).stdout
        data = json.loads(out)
    except (subprocess.SubprocessError, ValueError, OSError):
        return None

    info = VideoInfo()
    try:
        info.duration = float(data.get("format", {}).get("duration"))
    except (TypeError, ValueError):
        pass
    for stream in data.get("streams", []):
        if stream.get("codec_type") == "video" and info.video_codec is None:
            info.video_codec = stream.get("codec_name")
            info.width = stream.get("width")
            info.height = stream.get("height")
            rate = stream.get("avg_frame_rate") or stream.get("r_frame_rate") or ""
            try:
                num, den = rate.split("/")
                info.fps = float(num) / float(den) if float(den) else None
            except (ValueError, ZeroDivisionError):
                pass
        elif stream.get("codec_type") == "audio" and info.audio_codec is None:
            info.audio_codec = stream.get("codec_name")
    return info


def check_video(path: Path, media_type: str) -> tuple[list[str], list[str]]:
    """(errors, warnings) を返す。errors があると投稿できません。"""
    errors: list[str] = []
    warnings: list[str] = []
    if not path.exists():
        return [f"動画ファイルが見つかりません: {path}"], warnings
    if not path.is_file():
        return [f"ファイルではありません: {path}"], warnings

    spec = SPECS[media_type]
    size = path.stat().st_size
    if size == 0:
        errors.append("動画ファイルが空です（0バイト）。")
    if path.suffix.lower() not in VIDEO_EXTENSIONS:
        warnings.append(f"拡張子 {path.suffix or '(なし)'} は推奨外です（.mp4 か .mov を推奨）。")
    if size > spec["max_bytes"]:
        warnings.append(
            f"ファイルサイズ {size / 1024 / 1024:.0f}MB が上限 {spec['max_bytes'] // 1024 // 1024}MB を超えています。"
        )
    if size > GITHUB_FILE_LIMIT:
        warnings.append(
            "100MB を超えるファイルは GitHub に普通には push できません（Git LFS を使うか、URL で指定してください）。"
        )

    info = probe(path)
    if info is None:
        return errors, warnings
    if info.duration is not None:
        if info.duration < spec["min_sec"]:
            warnings.append(f"動画が短すぎます（{info.duration:.1f}秒 / {spec['min_sec']}秒以上が必要）。")
        if info.duration > spec["max_sec"]:
            warnings.append(f"動画が長すぎます（{info.duration:.0f}秒 / {spec['max_sec']}秒まで）。")
    if info.video_codec is None:
        errors.append("映像トラックが見つかりません。")
    elif info.video_codec.lower() not in VIDEO_CODECS:
        warnings.append(f"映像コーデック {info.video_codec} は非対応の可能性があります（H.264 か HEVC を推奨）。")
    if info.audio_codec and info.audio_codec.lower() not in AUDIO_CODECS:
        warnings.append(f"音声コーデック {info.audio_codec} は非対応の可能性があります（AAC を推奨）。")
    if info.width and info.width > 1920:
        warnings.append(f"横幅 {info.width}px は大きすぎる可能性があります（1920px 以下を推奨）。")
    if info.fps and not (23 <= info.fps <= 60.5):
        warnings.append(f"フレームレート {info.fps:.1f}fps は推奨範囲（23〜60fps）外です。")
    if media_type == "REELS" and info.width and info.height and info.width >= info.height:
        warnings.append(
            f"横長または正方形の動画です（{info.width}x{info.height}）。リールは縦長 9:16（例: 1080x1920）がおすすめです。"
        )
    return errors, warnings


def describe(path: Path) -> str:
    info = probe(path)
    size = f"{path.stat().st_size / 1024 / 1024:.1f}MB" if path.exists() else "?"
    if info is None:
        return size
    parts = [size]
    if info.duration is not None:
        parts.append(f"{info.duration:.1f}秒")
    if info.width and info.height:
        parts.append(f"{info.width}x{info.height}")
    if info.video_codec:
        parts.append(info.video_codec)
    return ", ".join(parts)
