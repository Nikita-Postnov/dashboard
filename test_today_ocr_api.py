from pathlib import Path
import time

import attachment_text as OCR
from test_creation_attachments import attachment_client
from test_record_features import records


def test_today_image_ocr_recognizes_and_deletes_file(records, monkeypatch):
    client, *_ = records
    seen = []

    def prepare(path, start, end):
        seen.append(Path(path))
        assert start == end == 1
        assert Path(path).read_bytes() == b"test-image"
        return {"pages": [{"images": ["encoded-image"]}]}

    monkeypatch.setattr(OCR, "prepare", prepare)
    monkeypatch.setattr(
        OCR, "vision",
        lambda images, env: ("Распознанный текст", "Тест")
    )

    response = client.post(
        "/api/ocr/image",
        files={"file": ("photo.jpg", b"test-image", "image/jpeg")}
    )

    assert response.status_code == 200, response.text
    assert response.json()["text"] == "Распознанный текст"
    assert len(seen) == 1

    for _ in range(100):
        if not seen[0].exists():
            break
        time.sleep(0.01)

    assert not seen[0].exists()
    assert not any(
        item[1] == "today-image" for item in OCR.RUNNING
    )


def test_today_image_ocr_rejects_non_image(records):
    client, *_ = records
    response = client.post(
        "/api/ocr/image",
        files={"file": ("notes.txt", b"secret", "text/plain")}
    )
    assert response.status_code == 422


def test_today_image_ocr_rejects_large_image(records):
    client, *_ = records
    response = client.post(
        "/api/ocr/image",
        files={
            "file": (
                "large.jpg",
                b"x" * (20 * 1024 * 1024 + 1),
                "image/jpeg"
            )
        }
    )
    assert response.status_code == 413
