import pytest
from fakes import FakeClock, FakeGraph

from autopost.api import (
    ConfigError,
    ContainerError,
    ContainerTimeout,
    InstagramAPIError,
    InstagramClient,
)


def make_client(graph: FakeGraph, **kwargs) -> tuple[InstagramClient, FakeClock]:
    clock = FakeClock()
    client = InstagramClient(graph.token, session=graph, sleep=clock.sleep, clock=clock, **kwargs)
    return client, clock


def test_resolves_user_id_from_me():
    graph = FakeGraph()
    client, _ = make_client(graph)
    assert client.resolve_user_id() == graph.user_id
    assert graph.calls[0].path == "/v25.0/me"


def test_facebook_host_requires_user_id():
    client = InstagramClient("x", host="graph.facebook.com", session=FakeGraph())
    with pytest.raises(ConfigError):
        client.resolve_user_id()


def test_missing_token_is_config_error():
    with pytest.raises(ConfigError):
        InstagramClient.from_env({})


def test_from_env_ignores_empty_values():
    client = InstagramClient.from_env(
        {"IG_ACCESS_TOKEN": "t", "IG_API_HOST": "", "IG_API_VERSION": "", "IG_USER_ID": ""}
    )
    assert client.host == "graph.instagram.com"
    assert client.api_version == "v25.0"
    assert client.user_id is None


def test_create_reels_container_params():
    graph = FakeGraph()
    client, _ = make_client(graph, user_id=graph.user_id)
    res = client.create_video_container(
        "reels",
        resumable=True,
        caption="こんにちは #英検",
        share_to_feed=False,
        thumb_offset=1500,
        extra_params={"collaborators": ["a", "b"], "trial": True},
    )
    assert res["uri"].startswith("https://rupload.facebook.com/")
    sent = graph.calls[-1].data
    assert sent["media_type"] == "REELS"
    assert sent["upload_type"] == "resumable"
    assert sent["caption"] == "こんにちは #英検"
    assert sent["share_to_feed"] == "false"
    assert sent["thumb_offset"] == "1500"
    assert sent["collaborators"] == '["a", "b"]'
    assert sent["trial"] == "true"
    assert "video_url" not in sent


def test_stories_do_not_send_share_to_feed():
    graph = FakeGraph()
    client, _ = make_client(graph, user_id=graph.user_id)
    client.create_video_container("STORIES", video_url="https://example.com/a.mp4", share_to_feed=True)
    sent = graph.calls[-1].data
    assert sent["media_type"] == "STORIES"
    assert sent["video_url"] == "https://example.com/a.mp4"
    assert "share_to_feed" not in sent


def test_container_requires_exactly_one_source():
    client, _ = make_client(FakeGraph(), user_id="1")
    with pytest.raises(ValueError):
        client.create_video_container("REELS")
    with pytest.raises(ValueError):
        client.create_video_container("REELS", video_url="https://x", resumable=True)


def test_upload_sends_file_with_headers(tmp_path):
    graph = FakeGraph()
    client, _ = make_client(graph, user_id=graph.user_id)
    video = tmp_path / "v.mp4"
    video.write_bytes(b"x" * 12345)
    res = client.create_video_container("REELS", resumable=True)
    client.upload_video(res["id"], video, res["uri"])
    call = graph.calls[-1]
    assert call.url == res["uri"]
    assert call.headers["Authorization"] == f"OAuth {graph.token}"
    assert call.headers["file_size"] == "12345"
    assert graph.containers[res["id"]]["bytes"] == 12345


def test_upload_retries_on_network_error(tmp_path):
    graph = FakeGraph()
    client, clock = make_client(graph, user_id=graph.user_id)
    video = tmp_path / "v.mp4"
    video.write_bytes(b"abc")
    res = client.create_video_container("REELS", resumable=True)
    graph.fail_network_once.add(f"/ig-api-upload/v25.0/{res['id']}")
    client.upload_video(res["id"], video, res["uri"])
    assert graph.containers[res["id"]]["bytes"] == 3
    assert clock.sleeps == [5]


def test_wait_for_container_polls_until_finished():
    graph = FakeGraph(processing_polls=2)
    client, clock = make_client(graph, user_id=graph.user_id)
    cid = client.create_video_container("REELS", video_url="https://x/a.mp4")["id"]
    assert client.wait_for_container(cid, interval=10) == "FINISHED"
    assert clock.sleeps == [10, 10]


def test_wait_for_container_error():
    graph = FakeGraph(final_status="ERROR", processing_polls=0)
    client, _ = make_client(graph, user_id=graph.user_id)
    cid = client.create_video_container("REELS", video_url="https://x/a.mp4")["id"]
    with pytest.raises(ContainerError, match="video format not supported"):
        client.wait_for_container(cid)


def test_wait_for_container_timeout():
    graph = FakeGraph(processing_polls=100)
    client, _ = make_client(graph, user_id=graph.user_id)
    cid = client.create_video_container("REELS", video_url="https://x/a.mp4")["id"]
    with pytest.raises(ContainerTimeout):
        client.wait_for_container(cid, timeout=30, interval=10)


def test_publish_retries_transient_error_and_is_not_duplicated():
    graph = FakeGraph(processing_polls=0)
    client, clock = make_client(graph, user_id=graph.user_id)
    cid = client.create_video_container("REELS", video_url="https://x/a.mp4")["id"]
    client.wait_for_container(cid)
    graph.queued_errors[f"/v25.0/{graph.user_id}/media_publish"] = [
        (400, {"error": {"message": "Media not ready", "code": 9007, "error_subcode": 2207027}}),
    ]
    media_id = client.publish(cid)
    assert media_id == f"media-{cid}"
    assert len(graph.published) == 1
    assert clock.sleeps == [5]
    # 同じコンテナをもう一度公開しようとしてもエラーになる（二重投稿されない）
    with pytest.raises(InstagramAPIError):
        client.publish(cid)
    assert len(graph.published) == 1


def test_permanent_error_is_not_retried():
    graph = FakeGraph()
    client, clock = make_client(graph, user_id=graph.user_id)
    graph.queued_errors[f"/v25.0/{graph.user_id}/media"] = [
        (
            400,
            {
                "error": {
                    "message": "Invalid parameter",
                    "code": 100,
                    "error_user_title": "動画の形式",
                    "fbtrace_id": "abc",
                }
            },
        ),
    ]
    with pytest.raises(InstagramAPIError) as info:
        client.create_video_container("REELS", video_url="https://x/a.mp4")
    assert info.value.code == 100
    assert "動画の形式" in str(info.value)
    assert "fbtrace_id=abc" in str(info.value)
    assert clock.sleeps == []


def test_token_is_redacted_from_errors():
    graph = FakeGraph()
    client, _ = make_client(graph, user_id=graph.user_id, max_retries=0)
    graph.fail_network_once.add("/v25.0/me")
    with pytest.raises(InstagramAPIError) as info:
        client.get_account()
    assert graph.token not in str(info.value)
    assert "***" in str(info.value)


def test_invalid_token():
    graph = FakeGraph()
    client = InstagramClient("WRONG", session=graph, sleep=lambda s: None)
    with pytest.raises(InstagramAPIError) as info:
        client.get_account()
    assert info.value.code == 190


def test_publishing_limit():
    graph = FakeGraph(quota_usage=7)
    client, _ = make_client(graph)
    info = client.publishing_limit()
    assert info["quota_usage"] == 7
    assert info["config"]["quota_total"] == 100


def test_refresh_token():
    graph = FakeGraph()
    client, _ = make_client(graph)
    res = client.refresh_long_lived_token()
    assert res["access_token"] == "NEW_TOKEN"
    call = graph.calls[-1]
    assert call.url == "https://graph.instagram.com/refresh_access_token"
    assert call.params["grant_type"] == "ig_refresh_token"


def test_refresh_token_not_supported_for_facebook_login():
    client = InstagramClient("x", "1", host="graph.facebook.com", session=FakeGraph())
    with pytest.raises(ConfigError):
        client.refresh_long_lived_token()


def test_non_json_5xx_is_transient():
    graph = FakeGraph()
    client, clock = make_client(graph, max_retries=1)
    graph.queued_errors["/v25.0/me"] = [(502, "<html>Bad Gateway</html>")]
    assert client.get_account()["username"] == graph.username
    assert clock.sleeps == [5]
