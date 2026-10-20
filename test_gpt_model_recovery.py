# НП: Проверяем единый адрес рабочей резервной модели.
from pathlib import Path
import dashboard as D


def test_openrouter_model_is_updated():
    assert D._OR_MODEL == "nvidia/nemotron-3-ultra-550b-a55b:free"


def test_openrouter_uses_validated_key_path():
    assert D._OR_KEY_PATH == "/root/.config/npcore/openrouter.key"


def test_gpt_no_longer_uses_failed_model():
    source = Path(D.__file__).read_text(encoding="utf-8")
    assert "nvidia/nemotron-3-super-120b-a12b:free" not in source


def test_gpt_model_label_is_updated():
    source = Path(D.__file__).read_text(encoding="utf-8")
    assert '"model": "nemotron-3-super-120b"' not in source
