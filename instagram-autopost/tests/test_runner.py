import json
import shutil
import subprocess
from datetime import datetime, timezone

import pytest
from fakes import FakeClock, FakeGraph

from autopost import cli
from autopost import state as st
from autopost.api import InstagramClient
from autopost.media import check_video
from autopost.runner import due_entries, run
from autopost.schedule import load_schedule

NOW = datetime(2026, 12, 10, 12, 0, tzinfo=timezone.utc)  # = 2026-12-10 21:00 JST


@pytest.fixture
def project(tmp_path):
    (tmp_path / "videos").mkdir()
    for name in ("a.mp4", "b.mp4", "c.mp4", "d.mp4"):
        (tmp_path / "videos" / name).write_bytes(b"\x00" * 2048)
    return tmp_path


def setup(project, yaml_text, **graph_kwargs):
    (project / "posts.yaml").write_text(yaml_text, encoding="utf-8")
    schedule = load_schedule(project / "posts.yaml")
    state = st.State(project / "state.json")
    graph = FakeGraph(**graph_kwargs)
    clock = FakeClock()
    client = InstagramClient(graph.token, session=graph, sleep=clock.sleep, clock=clock)
    return schedule, state, graph, client


POSTS = """
max_posts_per_run: 2
posts:
  - id: later
    video: videos/a.mp4
    caption: 未来の投稿
    publish_at: 2026-12-11 19:00
  - id: queued
    video: videos/b.mp4
    caption: 順番待ち
  - id: past
    video: videos/c.mp4
    caption: |
      時刻を過ぎた投稿 #英検
    publish_at: 2026-12-10 19:00
  - id: off
    video: videos/d.mp4
    caption: 無効
    enabled: false
"""


def test_posts_due_entries_in_priority_order(project):
    schedule, state, graph, client = setup(project, POSTS)
    report = run(schedule, state, client, now=NOW)

    assert [o.entry.id for o in report.outcomes] == ["past", "queued"]
    assert all(o.result == "published" for o in report.outcomes)
    assert [p["caption"] for p in graph.published] == ["時刻を過ぎた投稿 #英検", "順番待ち"]
    assert all(p["upload_type"] == "resumable" and p["share_to_feed"] == "true" for p in graph.published)
    assert all(c["bytes"] == 2048 for c in graph.containers.values())

    saved = json.loads((project / "state.json").read_text(encoding="utf-8"))
    assert saved["posts"]["past"]["status"] == "published"
    assert saved["posts"]["past"]["permalink"].startswith("https://www.instagram.com/reel/")
    assert "later" not in saved["posts"] and "off" not in saved["posts"]

    # もう一度実行しても二重投稿しない
    report = run(schedule, st.State(project / "state.json"), client, now=NOW)
    assert report.outcomes == []
    assert len(graph.published) == 2


def test_max_posts_per_run(project):
    schedule, state, graph, client = setup(project, POSTS.replace("max_posts_per_run: 2", "max_posts_per_run: 1"))
    report = run(schedule, state, client, now=NOW)
    assert [o.entry.id for o in report.outcomes] == ["past"]
    assert report.due_count == 2


def test_dry_run_changes_nothing(project):
    schedule, state, graph, client = setup(project, POSTS)
    report = run(schedule, state, None, now=NOW, dry_run=True)
    assert [o.result for o in report.outcomes] == ["dry-run", "dry-run"]
    assert graph.calls == []
    assert not (project / "state.json").exists()


def test_resume_finished_container_without_reuploading(project):
    schedule, state, graph, client = setup(project, "posts:\n  - id: x\n    video: videos/a.mp4\n    caption: hi\n")
    cid = client.create_video_container("REELS", video_url="https://x/a.mp4")["id"]
    state.record("x").update(status="processing", container_id=cid, uploaded=True, attempts=1)
    calls_before = len(graph.calls)

    report = run(schedule, state, client, now=NOW)
    assert report.outcomes[0].result == "published"
    assert len(graph.containers) == 1  # 新しいコンテナは作らない
    assert len(graph.published) == 1
    assert not any(c.path.endswith("/media") for c in graph.calls[calls_before:])
    assert state.get("x")["attempts"] == 2


def test_resume_detects_already_published(project):
    """前回、公開は成功したのに記録の保存前に止まった場合 → 二重投稿しない。"""
    schedule, state, graph, client = setup(project, "posts:\n  - id: x\n    video: videos/a.mp4\n    caption: hi\n")
    cid = client.create_video_container("REELS", video_url="https://x/a.mp4")["id"]
    graph.containers[cid]["status"] = "PUBLISHED"
    state.record("x").update(status="error", container_id=cid, uploaded=True, attempts=3)

    report = run(schedule, state, client, now=NOW)
    assert report.outcomes[0].result == "published"
    assert graph.published == []
    assert state.status("x") == "published"


def test_not_uploaded_container_is_recreated(project):
    schedule, state, graph, client = setup(project, "posts:\n  - id: x\n    video: videos/a.mp4\n    caption: hi\n")
    state.record("x").update(status="processing", container_id="old", uploaded=False, attempts=1)
    report = run(schedule, state, client, now=NOW)
    assert report.outcomes[0].result == "published"
    assert state.get("x")["container_id"] != "old"


def test_processing_error_retries_then_gives_up(project):
    schedule, state, graph, client = setup(
        project, "max_attempts: 2\nposts:\n  - id: x\n    video: videos/a.mp4\n    caption: hi\n", final_status="ERROR"
    )
    r1 = run(schedule, state, client, now=NOW)
    assert r1.outcomes[0].result == "error"
    assert r1.has_errors
    assert "video format not supported" in state.get("x")["last_error"]
    assert "container_id" not in state.get("x")

    r2 = run(schedule, state, client, now=NOW)
    assert r2.outcomes[0].result == "failed"
    assert state.status("x") == "failed"
    assert len(graph.containers) == 2

    r3 = run(schedule, state, client, now=NOW)
    assert r3.outcomes == []  # 停止中の投稿は再試行しない
    assert len(graph.containers) == 2


def test_invalid_token_stops_without_consuming_attempts(project):
    schedule, state, graph, client = setup(project, POSTS)
    client.access_token = "EXPIRED"
    report = run(schedule, state, client, now=NOW)
    assert report.has_errors
    assert "IG_ACCESS_TOKEN" in report.stopped_reason
    assert report.outcomes == []
    assert graph.containers == {}
    assert all(rec.get("attempts", 0) == 0 for rec in state.posts.values())


def test_permission_error_midway_does_not_consume_attempts(project):
    schedule, state, graph, client = setup(project, POSTS)
    graph.queued_errors[f"/v25.0/{graph.user_id}/media"] = [
        (403, {"error": {"message": "Application does not have permission for this action", "code": 10}}),
    ]
    report = run(schedule, state, client, now=NOW)
    assert report.has_errors and report.fatal_error
    assert state.get("past")["attempts"] == 0
    assert state.status("past") is None  # 次回の実行でふつうに再挑戦される
    assert "permission" in state.get("past")["last_error"]
    assert [e.id for e in due_entries(schedule, state, NOW)] == ["past", "queued"]


def test_missing_video_fails_without_api_container(project):
    schedule, state, graph, client = setup(project, "posts:\n  - id: x\n    video: videos/none.mp4\n    caption: hi\n")
    report = run(schedule, state, client, now=NOW)
    assert report.outcomes[0].result == "error"
    assert "見つかりません" in report.outcomes[0].message
    assert graph.containers == {}


def test_quota_exhausted_stops(project):
    schedule, state, graph, client = setup(project, POSTS, quota_usage=100)
    report = run(schedule, state, client, now=NOW)
    assert report.outcomes == []
    assert "上限" in report.stopped_reason
    assert graph.containers == {}


def test_quota_runs_out_midway(project):
    schedule, state, graph, client = setup(project, POSTS, quota_usage=99)
    report = run(schedule, state, client, now=NOW)
    assert [o.entry.id for o in report.outcomes] == ["past"]
    assert report.stopped_reason


def test_timeout_resumes_next_run(project):
    schedule, state, graph, client = setup(
        project,
        "processing_timeout_seconds: 20\nposts:\n  - id: x\n    video: videos/a.mp4\n    caption: hi\n",
        processing_polls=5,
    )
    r1 = run(schedule, state, client, now=NOW)
    assert r1.outcomes[0].result == "waiting"
    assert not r1.has_errors
    assert state.status("x") == "processing"

    r2 = run(schedule, state, client, now=NOW)
    assert r2.outcomes[0].result == "published"
    assert len(graph.containers) == 1


def test_url_mode_and_remote_video(project):
    schedule, state, graph, client = setup(
        project,
        "upload_mode: url\npublic_base_url: https://cdn.example.com/ig\nmax_posts_per_run: 5\nposts:\n"
        "  - id: local\n    video: videos/a.mp4\n    caption: hi\n"
        "  - id: remote\n    video: https://example.com/v.mp4\n    type: stories\n    caption: ignored\n",
    )
    run(schedule, state, client, now=NOW)
    first, second = graph.published
    assert first["video_url"] == "https://cdn.example.com/ig/videos/a.mp4"
    assert second["video_url"] == "https://example.com/v.mp4"
    assert second["media_type"] == "STORIES"
    assert "caption" not in second
    assert not any(c.url.startswith("https://rupload") for c in graph.calls)


def test_due_entries_ignores_future_and_disabled(project):
    schedule, state, _, _ = setup(project, POSTS)
    assert [e.id for e in due_entries(schedule, state, NOW)] == ["past", "queued"]
    later = datetime(2026, 12, 12, tzinfo=timezone.utc)
    assert [e.id for e in due_entries(schedule, state, later)] == ["past", "later", "queued"]


# ---------------------------------------------------------------------- CLI


def test_cli_run_without_token_when_nothing_due(project, monkeypatch):
    monkeypatch.delenv("IG_ACCESS_TOKEN", raising=False)
    (project / "posts.yaml").write_text("posts: []\n", encoding="utf-8")
    assert cli.main(["--schedule", str(project / "posts.yaml"), "run"]) == 0


def test_cli_run_without_token_when_due(project, monkeypatch, capsys):
    monkeypatch.delenv("IG_ACCESS_TOKEN", raising=False)
    (project / "posts.yaml").write_text("posts:\n  - video: videos/a.mp4\n    caption: hi\n", encoding="utf-8")
    assert cli.main(["--schedule", str(project / "posts.yaml"), "run"]) == 2
    assert "IG_ACCESS_TOKEN" in capsys.readouterr().err


def test_cli_run_end_to_end_with_summary(project, monkeypatch):
    graph = FakeGraph(processing_polls=0)
    monkeypatch.setattr(cli, "make_client", lambda: InstagramClient(graph.token, session=graph, sleep=lambda s: None))
    summary = project / "summary.md"
    monkeypatch.setenv("GITHUB_STEP_SUMMARY", str(summary))
    (project / "posts.yaml").write_text(POSTS, encoding="utf-8")
    code = cli.main(["--schedule", str(project / "posts.yaml"), "run", "--now", "2026-12-10 21:00"])
    assert code == 0
    assert len(graph.published) == 2
    text = summary.read_text(encoding="utf-8")
    assert "| past | リール | ✅ 投稿済み |" in text


def test_cli_schedule_error_exit_code(project, capsys):
    (project / "posts.yaml").write_text("posts:\n  - vidoe: a.mp4\n", encoding="utf-8")
    assert cli.main(["--schedule", str(project / "posts.yaml"), "validate"]) == 2
    assert "vidoe" in capsys.readouterr().err


def test_cli_reset(project, capsys):
    state = st.State(project / "state.json")
    state.record("x").update(status="failed")
    state.record("y").update(status="published")
    state.save()
    args = ["--schedule", str(project / "posts.yaml")]
    assert cli.main(args + ["reset", "x"]) == 0
    assert cli.main(args + ["reset", "y"]) == 1
    assert cli.main(args + ["reset", "y", "--force"]) == 0
    assert st.State(project / "state.json").posts == {}


def test_cli_post_now(project, monkeypatch):
    graph = FakeGraph(processing_polls=0)
    monkeypatch.setattr(cli, "make_client", lambda: InstagramClient(graph.token, session=graph, sleep=lambda s: None))
    monkeypatch.chdir(project)
    assert cli.main(["post", "videos/a.mp4", "--caption", "今すぐ投稿"]) == 0
    assert graph.published[0]["caption"] == "今すぐ投稿"
    assert not (project / "state.json").exists()


def test_cli_refresh_token_writes_file(project, monkeypatch, capsys):
    graph = FakeGraph()
    monkeypatch.setattr(cli, "make_client", lambda: InstagramClient(graph.token, session=graph))
    monkeypatch.setenv("GITHUB_ACTIONS", "true")
    out = project / "token.txt"
    assert cli.main(["refresh-token", "--output", str(out)]) == 0
    assert out.read_text() == "NEW_TOKEN"
    printed = capsys.readouterr().out
    assert "::add-mask::NEW_TOKEN" in printed
    assert "約 59 日" in printed


# ---------------------------------------------------------------------- 動画チェック


@pytest.mark.skipif(not shutil.which("ffmpeg"), reason="ffmpeg がありません")
def test_check_video_with_real_files(tmp_path):
    def make(name, size, seconds):
        path = tmp_path / name
        subprocess.run(
            [
                "ffmpeg",
                "-v",
                "error",
                "-f",
                "lavfi",
                "-i",
                f"color=c=blue:s={size}:d={seconds}:r=30",
                "-f",
                "lavfi",
                "-i",
                f"sine=d={seconds}",
                "-shortest",
                "-c:v",
                "libx264",
                "-pix_fmt",
                "yuv420p",
                "-c:a",
                "aac",
                str(path),
            ],
            check=True,
        )
        return path

    vertical = make("v.mp4", "270x480", 4)
    errors, warnings = check_video(vertical, "REELS")
    assert errors == [] and warnings == []

    horizontal_short = make("h.mp4", "480x270", 1)
    errors, warnings = check_video(horizontal_short, "REELS")
    assert errors == []
    assert any("短すぎます" in w for w in warnings)
    assert any("横長" in w for w in warnings)

    long_story = make("s.mp4", "270x480", 61)
    _, warnings = check_video(long_story, "STORIES")
    assert any("長すぎます" in w for w in warnings)
