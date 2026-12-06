from datetime import datetime, timezone
from zoneinfo import ZoneInfo

import pytest

from autopost.schedule import ScheduleError, load_schedule, parse_publish_at

JST = ZoneInfo("Asia/Tokyo")


def write(tmp_path, text):
    path = tmp_path / "posts.yaml"
    path.write_text(text, encoding="utf-8")
    return path


@pytest.mark.parametrize(
    "value, expected",
    [
        ("2026-12-10 19:00", datetime(2026, 12, 10, 19, 0, tzinfo=JST)),
        ("2026/12/10 19:00", datetime(2026, 12, 10, 19, 0, tzinfo=JST)),
        ("2026-12-10 9:05", datetime(2026, 12, 10, 9, 5, tzinfo=JST)),
        ("2026-1-5 9:05", datetime(2026, 1, 5, 9, 5, tzinfo=JST)),
        ("2026-12-10T19:00:00", datetime(2026, 12, 10, 19, 0, tzinfo=JST)),
        ("2026-12-10T10:00:00Z", datetime(2026, 12, 10, 19, 0, tzinfo=JST)),
        ("2026-12-10", datetime(2026, 12, 10, 0, 0, tzinfo=JST)),
    ],
)
def test_parse_publish_at(value, expected):
    assert parse_publish_at(value, JST) == expected


def test_yaml_native_datetime_is_local_time(tmp_path):
    # YAML は「2026-12-10 19:00:00」を日時として読み込む（タイムゾーンなし）
    path = write(tmp_path, "posts:\n  - video: a.mp4\n    caption: hi\n    publish_at: 2026-12-10 19:00:00\n")
    entry = load_schedule(path).posts[0]
    assert entry.publish_at == datetime(2026, 12, 10, 10, 0, tzinfo=timezone.utc)


def test_full_entry(tmp_path):
    path = write(
        tmp_path,
        """
timezone: Asia/Tokyo
max_posts_per_run: 2
posts:
  - id: eiken-01
    video: videos/a.mp4
    publish_at: 2026-12-10 19:00
    caption: |
      英検のコツ
      #英検 #オンライン家庭教師
    share_to_feed: false
    thumb_offset: 1500
  - video: videos/b.mp4
    type: stories
""",
    )
    schedule = load_schedule(path)
    assert schedule.max_posts_per_run == 2
    a, b = schedule.posts
    assert a.id == "eiken-01"
    assert a.media_type == "REELS"
    assert a.caption == "英検のコツ\n#英検 #オンライン家庭教師"
    assert a.share_to_feed is False
    assert a.thumb_offset == 1500
    assert b.id == "videos/b.mp4"
    assert b.media_type == "STORIES"
    assert b.publish_at is None
    assert b.enabled is True
    assert a.local_path(schedule.base_dir) == tmp_path / "videos/a.mp4"


def test_problems_are_collected(tmp_path):
    path = write(
        tmp_path,
        """
max_posts_per_run: 0
posts:
  - video: a.mp4
    publish_time: 2026-12-10 19:00
  - video: a.mp4
  - caption: no video
  - video: c.mp4
    type: feed
    publish_at: tomorrow
""",
    )
    with pytest.raises(ScheduleError) as info:
        load_schedule(path)
    text = str(info.value)
    assert "max_posts_per_run" in text
    assert "publish_time" in text  # 書き間違いを検出（すぐに投稿されてしまうのを防ぐ）
    assert "重複" in text
    assert "video（動画ファイルのパスまたはURL）は必須" in text
    assert "type は reels か stories" in text
    assert "日時として読めません" in text


def test_caption_limits(tmp_path):
    tags = " ".join(f"#tag{i}" for i in range(31))
    path = write(tmp_path, f'posts:\n  - video: a.mp4\n    caption: "{tags}"\n')
    with pytest.raises(ScheduleError, match="ハッシュタグが 31 個"):
        load_schedule(path)
    path = write(tmp_path, 'posts:\n  - video: a.mp4\n    caption: "' + "あ" * 2201 + '"\n')
    with pytest.raises(ScheduleError, match="2201 文字"):
        load_schedule(path)


def test_inline_caption_with_hashtags_is_rejected(tmp_path):
    # 「caption: 本文 #英検」は YAML では「 #」以降がコメントになり、ハッシュタグが消えてしまう
    path = write(
        tmp_path, "posts:\n  - video: a.mp4\n    caption: 英検のコツ #英検\n  - video: b.mp4\n    caption: #英検\n"
    )
    with pytest.raises(ScheduleError) as info:
        load_schedule(path)
    assert [p.split(":")[0] for p in info.value.problems] == ["3 行目", "5 行目"]
    assert "caption: |" in info.value.problems[0]


def test_hashtags_in_block_or_quotes_are_kept(tmp_path):
    path = write(
        tmp_path,
        "posts:\n  - video: a.mp4\n    caption: |\n      英検のコツ #英検\n"
        '  - video: b.mp4\n    caption: "英検 #英検2級"\n',
    )
    a, b = load_schedule(path).posts
    assert a.caption == "英検のコツ #英検"
    assert b.caption == "英検 #英検2級"


def test_empty_caption_warns(tmp_path):
    path = write(tmp_path, "posts:\n  - video: a.mp4\n")
    assert load_schedule(path).posts[0].warnings == ["キャプションが空です。"]


def test_bare_list_and_empty_file(tmp_path):
    path = write(tmp_path, "- video: a.mp4\n  caption: hi\n")
    assert len(load_schedule(path).posts) == 1
    path = write(tmp_path, "")
    assert load_schedule(path).posts == []


def test_yaml_syntax_error(tmp_path):
    path = write(tmp_path, "posts:\n  - video: a.mp4\n   caption: [broken\n")
    with pytest.raises(ScheduleError, match="YAML"):
        load_schedule(path)


def test_url_mode_requires_base_url(tmp_path):
    path = write(tmp_path, "upload_mode: url\nposts: []\n")
    with pytest.raises(ScheduleError, match="public_base_url"):
        load_schedule(path)
    path = write(
        tmp_path,
        "upload_mode: url\npublic_base_url: https://raw.githubusercontent.com/o/r/main/instagram-autopost\n"
        "posts:\n  - video: videos/英検 01.mp4\n    caption: hi\n",
    )
    schedule = load_schedule(path)
    assert schedule.public_url_for(schedule.posts[0]) == (
        "https://raw.githubusercontent.com/o/r/main/instagram-autopost/videos/%E8%8B%B1%E6%A4%9C%2001.mp4"
    )


def test_template_file_is_valid():
    from pathlib import Path

    schedule = load_schedule(Path(__file__).resolve().parents[1] / "posts.yaml")
    assert schedule.timezone.key == "Asia/Tokyo"
