from unittest.mock import patch
import meme_search


def test_gif_uses_specific_query_and_filters_static_results():
    calls = []

    class FakeDDGS:
        def __init__(self, **kwargs):
            pass

        def __enter__(self):
            return self

        def __exit__(self, *args):
            pass

        def images(self, query, **options):
            calls.append((query, options))
            return [
                {"image": "https://example.org/static.jpg"},
                {"image": "https://example.org/animated.gif"},
                {"image": "https://example.org/more.GIF?size=1"},
            ]

    import sys
    from types import SimpleNamespace

    with patch.dict(sys.modules, {"ddgs": SimpleNamespace(DDGS=FakeDDGS)}):
        rows = meme_search.search_web("кот", "gif", 1)

    assert len(rows) == 2
    assert all(".gif" in row["image"].lower() for row in rows)
    assert calls[0][0].endswith(" gif")
    assert calls[0][1]["type_image"] == "gif"


def test_image_search_is_unchanged():
    calls = []

    class FakeDDGS:
        def __init__(self, **kwargs):
            pass

        def __enter__(self):
            return self

        def __exit__(self, *args):
            pass

        def images(self, query, **options):
            calls.append((query, options))
            return [{"image": "https://example.org/static.jpg"}]

    import sys
    from types import SimpleNamespace

    with patch.dict(sys.modules, {"ddgs": SimpleNamespace(DDGS=FakeDDGS)}):
        rows = meme_search.search_web("кот", "image", 1)

    assert len(rows) == 1
    assert calls[0][0] == "кот мем"
    assert calls[0][1]["type_image"] is None


def test_video_no_results_is_empty_not_server_failure():
    class FakeDDGS:
        def __init__(self, **kwargs):
            pass

        def __enter__(self):
            return self

        def __exit__(self, *args):
            pass

        def videos(self, query, **options):
            raise RuntimeError("No results found.")

    import sys
    from types import SimpleNamespace

    with patch.dict(sys.modules, {"ddgs": SimpleNamespace(DDGS=FakeDDGS)}), \
         patch.object(meme_search, "bing_video_search", return_value=[]) as fallback:
        assert meme_search.search_web("кот", "video", 1) == []
        fallback.assert_called_once_with("кот мем", 1)


def test_video_falls_back_to_playable_text_links_when_provider_is_empty():
    calls = []

    class FakeDDGS:
        def __init__(self, **kwargs):
            pass

        def __enter__(self):
            return self

        def __exit__(self, *args):
            pass

        def videos(self, query, **options):
            calls.append("videos")
            return []

        def text(self, query, **options):
            calls.append("text")
            return [
                {"href": "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
                 "title": "Видео-мем"},
                {"href": "https://example.org/not-playable", "title": "Страница"},
            ]

    import sys
    from types import SimpleNamespace

    with patch.dict(sys.modules, {"ddgs": SimpleNamespace(DDGS=FakeDDGS)}), \\
         patch.object(meme_search, "bing_video_search") as bing:
        rows = meme_search.search_web("кот", "video", 1)

    assert calls == ["videos", "text"]
    assert len(rows) == 1
    assert rows[0]["content"] == "https://www.youtube.com/watch?v=dQw4w9WgXcQ"
    bing.assert_not_called()
    item = meme_search.normalize(rows, "video", 111)[0]
    assert item["embed_url"].startswith("https://www.youtube-nocookie.com/embed/")


def test_video_falls_back_after_provider_exception():
    class FakeDDGS:
        def __init__(self, **kwargs):
            pass

        def __enter__(self):
            return self

        def __exit__(self, *args):
            pass

        def videos(self, query, **options):
            raise RuntimeError("provider timed out")

        def text(self, query, **options):
            return [{"href": "https://youtu.be/dQw4w9WgXcQ", "title": "Короткое видео"}]

    import sys
    from types import SimpleNamespace

    with patch.dict(sys.modules, {"ddgs": SimpleNamespace(DDGS=FakeDDGS)}), \\
         patch.object(meme_search, "bing_video_search") as bing:
        rows = meme_search.search_web("смешные мемы", "video", 1)

    assert len(rows) == 1
    bing.assert_not_called()
