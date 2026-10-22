from pathlib import Path

ROOT = Path(__file__).resolve().parent / "android-widget"
SRC = ROOT / "src" / "ru" / "npcore" / "widget"


def test_image_has_separate_click_operation():
    rows = (SRC / "Rows.java").read_text(encoding="utf-8")

    assert 'setOnClickFillInIntent(R.id.image_preview,' in rows
    assert '.putExtra("operation", "image")' in rows
    assert 'setOnClickFillInIntent(R.id.row,' in rows
    assert '.putExtra("operation", "mark")' in rows
    assert 'setOnClickFillInIntent(R.id.delete,' in rows
    assert '.putExtra("operation", "delete")' in rows


def test_image_viewer_uses_cached_image_without_mutation():
    editor = (SRC / "EditItem.java").read_text(encoding="utf-8")

    start = editor.index(
        'if (Widget.ITEM.equals(intent.getAction()) && "image".equals('
    )
    end = editor.index(
        'if (Widget.ITEM.equals(intent.getAction()) && "mark".equals(',
        start,
    )
    viewer = editor[start:end]

    assert 'Previews.decode(entry.optString("image_preview"))' in viewer
    assert 'entry.optLong("id") == requestedItem' in viewer
    assert "image.setImageBitmap(preview)" in viewer
    assert "setContentView(body)" in viewer
    assert "SyncJob.now" not in viewer
    assert "Api.call" not in viewer
    assert "Sync.refresh" not in viewer


def test_image_viewer_is_not_exported():
    manifest = (ROOT / "AndroidManifest.xml").read_text(
        encoding="utf-8"
    )
    assert (
        'android:name=".EditItem" android:exported="false"'
        in manifest
    )
