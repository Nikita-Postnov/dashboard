from unittest.mock import patch, Mock
import meme_search


def test_bing_video_extracts_results():
    sample = '''
    <div mmeta='{"murl":"https://example.org/video.mp4",
    "pgurl":"https://example.org/watch",
    "turl":"https://example.org/thumb.jpg"}'></div>
    <div mmeta='{"murl":"https://example.org/video.mp4",
    "pgurl":"https://example.org/watch",
    "turl":"https://example.org/thumb.jpg"}'></div>
    '''
    response = Mock()
    response.text = sample

    with patch("requests.get", return_value=response) as get:
        rows = meme_search.bing_video_search("кот мем", 2)

    assert len(rows) == 1
    assert rows[0]["content"] == "https://example.org/video.mp4"
    assert rows[0]["images"]["small"] == "https://example.org/thumb.jpg"
    assert get.call_args.kwargs["params"]["first"] == 21


def test_bing_video_results_fit_existing_normalizer():
    rows = [{
        "content": "https://example.org/video.mp4",
        "title": "Видео",
        "images": {"small": "https://example.org/thumb.jpg"},
    }]
    items = meme_search.normalize(rows, "video", 111)
    assert len(items) == 1
    assert items[0]["kind"] == "video"
    assert items[0]["direct"] is True
