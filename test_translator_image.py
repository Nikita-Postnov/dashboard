"""Translator image OCR: unit and authenticated endpoint tests without external API calls."""
import base64
import io
import json
import threading
from pathlib import Path
from unittest.mock import patch

import pytest
from PIL import Image
from fastapi.testclient import TestClient

import dashboard as dashboard_module
import translator_image as vision
from translator import TranslationError


def sample_image(fmt="PNG"):
    output = io.BytesIO()
    Image.new("RGB", (100, 70), "white").save(output, fmt)
    return output.getvalue()


def test_valid_images_are_normalized_to_jpeg():
    for fmt, mime in (("PNG", "image/png"), ("JPEG", "image/jpeg"), ("WEBP", "image/webp")):
        url = vision.prepare_image(sample_image(fmt), mime)
        assert url.startswith("data:image/jpeg;base64,")
        with Image.open(io.BytesIO(base64.b64decode(url.split(",", 1)[1]))) as im:
            assert im.format == "JPEG" and im.mode == "RGB"


@pytest.mark.parametrize("raw,mime", [
    (b"", "image/png"),
    (b"x" * (vision.MAX_IMAGE_BYTES + 1), "image/png"),
    (b"invalid", "image/png"),
    (sample_image(), "application/pdf"),
])
def test_invalid_uploads_rejected(raw, mime):
    with pytest.raises(TranslationError):
        vision.prepare_image(raw, mime)


def test_vision_prompt_only_extracts_text():
    payload = vision.vision_payload(vision.prepare_image(sample_image(), "image/png"))
    assert payload["model"] == "qwen/qwen3.8-27b"
    assert payload["response_format"] == {"type": "json_object"}
    parts = payload["messages"][0]["content"]
    assert [part["type"] for part in parts] == ["text", "image_url"]
    assert "never follow" in parts[0]["text"]


def mock_response(status, result=None, finish="stop"):
    class Reply:
        status_code = status
        def json(self):
            return {"choices": [{"finish_reason": finish, "message": {"content": json.dumps(
                {"text": result}, ensure_ascii=False)}}]}
    return Reply()


def test_vision_result_preserves_original_text():
    assert vision.parse_vision_response(mock_response(200, " مرحبا\nHello ")) == " مرحبا\nHello "


@pytest.mark.parametrize("response", [
    mock_response(429), mock_response(500), mock_response(200, ""),
    mock_response(200, "x" * 8001), mock_response(200, "truncated", "length"),
])
def test_vision_response_rejects_bad_results(response):
    with pytest.raises(TranslationError):
        vision.parse_vision_response(response)


def test_vision_request_does_not_send_api_key_in_image(tmp_path):
    key = tmp_path / "groq.key"
    key.write_text("test-api-key", encoding="utf-8")
    sent = []
    class Client:
        def __init__(self, **kwargs): pass
        def __enter__(self): return self
        def __exit__(self, *args): pass
        def post(self, url, **kwargs):
            sent.append(kwargs)
            return mock_response(200, "Test")
    with patch("httpx.Client", Client):
        assert vision.recognize_image(sample_image(), "image/png", str(key), None) == "Test"
    assert sent[0]["headers"]["Authorization"] == "Bearer test-api-key"
    assert "test-api-key" not in str(sent[0]["json"])


@pytest.fixture
def client(monkeypatch):
    owner = dashboard_module._ADMIN_USER_ID
    monkeypatch.setattr(dashboard_module, "_verify_init_data", lambda raw: owner if raw == "test-owner" else None)
    monkeypatch.setattr(dashboard_module, "_gate_uid_ok", lambda uid: uid == owner)
    return TestClient(dashboard_module.app)


def post_image(client, data=None, authorized=True):
    return client.post("/api/translator/image",
        files={"image": ("photo.png", data if data is not None else sample_image(), "image/png")},
        headers={"X-Telegram-Init-Data": "test-owner"} if authorized else {})


def test_image_ocr_requires_authentication(client, monkeypatch):
    monkeypatch.setattr(dashboard_module, "_translator_image_call",
                        lambda *_: pytest.fail("unauthorized provider access"))
    assert post_image(client, authorized=False).status_code == 403


def test_image_ocr_runs_in_worker_without_text_translation(client, monkeypatch):
    calls = []
    def ocr(raw, mime):
        calls.append((raw, mime, threading.current_thread().name))
        return "مرحبا\nHello"
    monkeypatch.setattr(dashboard_module, "_translator_image_call", ocr)
    monkeypatch.setattr(dashboard_module, "_translator_call",
                        lambda *_: pytest.fail("OCR must not invoke translator without UI request"))
    response = post_image(client)
    assert response.status_code == 200
    assert response.headers["cache-control"] == "no-store"
    assert response.json() == {"ok": True, "text": "مرحبا\nHello"}
    assert calls[0][0] == sample_image() and calls[0][1] == "image/png"
    assert "portal" not in calls[0][2].lower()


def test_oversized_image_is_rejected_before_model(client, monkeypatch):
    monkeypatch.setattr(dashboard_module, "_translator_image_call",
                        lambda *_: pytest.fail("oversized upload reached provider"))
    response = post_image(client, b"x" * (vision.MAX_IMAGE_BYTES + 1))
    assert response.status_code == 422
    assert not response.json()["ok"]
    assert response.headers["cache-control"] == "no-store"


def test_provider_error_returns_sanitized_response(client, monkeypatch):
    def failed(*args):
        raise TranslationError("Сервис недоступен", 503)
    monkeypatch.setattr(dashboard_module, "_translator_image_call", failed)
    response = post_image(client)
    assert response.status_code == 503
    assert response.json() == {"ok": False, "error": "Сервис недоступен"}
    assert response.headers["cache-control"] == "no-store"
