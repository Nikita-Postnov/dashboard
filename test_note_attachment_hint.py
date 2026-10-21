from pathlib import Path


def test_note_attachment_hint():
    html = Path("miniapp.html").read_text(encoding="utf-8")
    assert "Можно сохранить запись только с вложением" not in html
    assert "Сохранить вместе с записью. До 10 файлов" not in html
    assert "До 10 файлов: каждый до 20 МБ, всего до 50 МБ." in html
    assert "box.innerHTML = _draftFilesMarkup(draft.files, '_qcRemoveDraftFile');" in html
