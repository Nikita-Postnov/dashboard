"""Checks for the icon-only Notes clipboard action in the Telegram MiniApp."""
from pathlib import Path
import re
import unittest

HTML = (Path(__file__).resolve().parent / "miniapp.html").read_text(encoding="utf-8")


class NotesClipboardIconTests(unittest.TestCase):
    def test_icon_is_directly_after_notes_voice_button(self):
        match = re.search(r'<div class="vc-bar" id="vc-bar-note"[^>]*>(.*?)</div>', HTML, re.S)
        self.assertIsNotNone(match)
        bar = match.group(1)
        self.assertRegex(bar, r'id="vc-btn-note"[^>]*>🎤 Голос</button>\s*<button[^>]*id="notes-copy-value"')
        self.assertEqual(HTML.count('id="notes-copy-value"'), 1)
        self.assertIn('onclick="copyNotesPreset()"', bar)

    def test_button_has_only_icon_and_accessible_label(self):
        match = re.search(r'<button[^>]*id="notes-copy-value"[^>]*>(.*?)</button>', HTML, re.S)
        self.assertIsNotNone(match)
        self.assertRegex(match.group(0), r'aria-label="Скопировать значение"')
        self.assertNotRegex(match.group(0), r'\\btitle\\s*=')
        self.assertRegex(match.group(1), r'^<svg\b.*</svg>$')
        self.assertNotIn('🎤', match.group(1))

    def test_button_is_transparent_with_thin_border(self):
        css = re.search(r'#vc-bar-note \.note-copy-icon\s*\{([^}]*)\}', HTML)
        self.assertIsNotNone(css)
        self.assertIn('background: transparent', css.group(1))
        self.assertIn('border: 1px solid var(--border)', css.group(1))

    def test_copy_handler_is_explicit_and_quiet(self):
        start = HTML.index('function copyNotesPreset()')
        end = HTML.index('function copyNoteText(text)', start)
        handler = HTML[start:end]
        self.assertIn("1cJ2'T)7n", handler)
        self.assertIn('navigator.clipboard.writeText(value)', handler)
        self.assertIn("document.execCommand('copy')", handler)
        self.assertNotIn('toast(', handler)
        self.assertNotIn('alert(', handler)
        self.assertEqual(HTML.count('function copyNotesPreset()'), 1)


if __name__ == "__main__":
    unittest.main()
