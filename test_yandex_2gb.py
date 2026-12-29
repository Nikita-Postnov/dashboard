# Постнов Никита
# Проверяем предельный размер загрузки на Яндекс.Диск.

from pathlib import Path
import yandex_disk as Y


def test_yandex_limit_is_2_gib():
    assert Y.UPLOAD_LIMIT == 2 * 1024 ** 3


def test_miniapp_matches_backend_limit():
    html = Path("miniapp_storage_tools.js").read_text()
    assert "files[i].size>2*1024*1024*1024" in html
    assert "Файлы в папке NPCore · до 2 ГБ за раз" in html
    assert "'Файл больше 2 ГБ: '" in html


def test_other_attachment_limits_unchanged():
    html = Path("miniapp.html").read_text()
    assert "file.size > 20 * 1024 * 1024" in html
