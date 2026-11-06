import json
import logging
import subprocess
import sys
import tempfile
import types
import unittest
from pathlib import Path
from unittest.mock import patch

import npcore_vosk_stt as local_stt
from test_quick_voice_diagnostics import load_function


class VoskFallbackRoutingTests(unittest.TestCase):
    def _wrapper(self, groq=None, alternate=None):
        return load_function("_whisper_transcribe_diagnostic", {
            "_groq_whisper_transcribe_diagnostic":
                lambda *_args: groq or {"ok": False, "code": "auth"},
            "_openrouter_voice_transcribe":
                alternate or (lambda *_args: self.fail("Paid fallback must not run")),
            "log": logging.getLogger("test_vosk"),
        })

    def test_local_stt_is_off_by_default(self):
        fn = self._wrapper()
        with patch.dict("os.environ", {
            "NPCORE_VOSK_STT_ENABLED": "0",
            "NPCORE_OPENROUTER_STT_ENABLED": "0",
        }):
            self.assertEqual(fn(b"data", "voice.webm")["code"], "auth")

    def test_vosk_success_avoids_paid_openrouter(self):
        fn = self._wrapper()
        fake = types.SimpleNamespace(transcribe=lambda *_: {
            "ok": True, "text": "напомни завтра", "provider": "vosk"
        })
        with patch.dict(sys.modules, {"npcore_vosk_stt": fake}), patch.dict(
            "os.environ", {
                "NPCORE_VOSK_STT_ENABLED": "1",
                "NPCORE_OPENROUTER_STT_ENABLED": "0",
            }
        ):
            result = fn(b"data", "voice.webm")
        self.assertEqual(result["text"], "напомни завтра")
        self.assertEqual(result["provider"], "vosk")

    def test_vosk_failure_does_not_trigger_paid_fallback(self):
        fn = self._wrapper()
        fake = types.SimpleNamespace(transcribe=lambda *_: {
            "ok": False, "code": "local_timeout"
        })
        with patch.dict(sys.modules, {"npcore_vosk_stt": fake}), patch.dict(
            "os.environ", {
                "NPCORE_VOSK_STT_ENABLED": "1",
                "NPCORE_OPENROUTER_STT_ENABLED": "0",
            }
        ):
            self.assertEqual(fn(b"data", "voice.webm")["code"], "local_timeout")

    def test_groq_success_skips_vosk(self):
        fn = self._wrapper(groq={"ok": True, "text": "Groq"})
        fake = types.SimpleNamespace(transcribe=lambda *_: self.fail("Vosk must not run"))
        with patch.dict(sys.modules, {"npcore_vosk_stt": fake}), patch.dict(
            "os.environ", {
                "NPCORE_VOSK_STT_ENABLED": "1",
                "NPCORE_OPENROUTER_STT_ENABLED": "0",
            }
        ):
            self.assertEqual(fn(b"data", "voice.wav")["text"], "Groq")


class VoskWorkerTests(unittest.TestCase):
    def test_worker_decodes_audio_as_16khz_pcm(self):
        calls = []

        class FakeRecognizer:
            def __init__(self, model, frequency):
                self.frequency = frequency

            def AcceptWaveform(self, data):
                return False

            def FinalResult(self):
                return '{"text": "проверь мои заметки"}'

        fake_vosk = types.ModuleType("vosk")
        fake_vosk.Model = lambda path: path
        fake_vosk.KaldiRecognizer = FakeRecognizer
        fake_vosk.SetLogLevel = lambda level: None

        def fake_run(command, **kwargs):
            calls.append(command)
            return subprocess.CompletedProcess(command, 0, stdout=b"\x01\x00" * 16000)

        with patch.dict(sys.modules, {"vosk": fake_vosk}), patch.object(
            local_stt.subprocess, "run", side_effect=fake_run
        ):
            result = local_stt._worker("/tmp/test.webm")

        self.assertTrue(result["ok"])
        self.assertEqual(result["text"], "проверь мои заметки")
        self.assertIn("16000", calls[0])
        self.assertIn("s16le", calls[0])

    def test_worker_rejects_invalid_audio(self):
        with patch.object(local_stt.subprocess, "run", return_value=subprocess.CompletedProcess(
            ["ffmpeg"], 1, stdout=b""
        )):
            self.assertEqual(local_stt._worker("/tmp/bad.webm")["code"], "local_audio")

    def test_worker_refuses_audio_over_45_seconds(self):
        oversized = b"\x01\x00" * (16000 * 46)
        with patch.object(local_stt.subprocess, "run", return_value=subprocess.CompletedProcess(
            ["ffmpeg"], 0, stdout=oversized
        )):
            self.assertEqual(local_stt._worker("/tmp/long.webm")["code"], "local_audio")


class VoskLaunchTests(unittest.TestCase):
    def test_parent_uses_systemd_limits_and_returns_text(self):
        with tempfile.TemporaryDirectory() as directory:
            base = Path(directory)
            python = base / "venv-ready/bin/python"
            model = base / "models/vosk-model-small-ru-0.22"
            python.parent.mkdir(parents=True)
            model.joinpath("am").mkdir(parents=True)
            python.write_text("")
            (model / "am/final.mdl").write_bytes(b"x")
            commands = []

            def fake_run(command, **kwargs):
                commands.append(command)
                return subprocess.CompletedProcess(
                    command, 0, stdout=json.dumps({
                        "ok": True, "text": "проверка", "provider": "vosk"
                    })
                )

            with patch.object(local_stt, "BASE", base), patch.object(
                local_stt, "PYTHON", python
            ), patch.object(local_stt, "MODEL", model), patch.object(
                local_stt.shutil, "which", return_value="/usr/bin/systemd-run"
            ), patch.object(local_stt.subprocess, "run", side_effect=fake_run):
                result = local_stt.transcribe(b"valid audio", "voice.ogg")

            self.assertEqual(result["text"], "проверка")
            self.assertEqual(commands[0][0], "systemd-run")
            self.assertIn("MemoryMax=650M", commands[0])
            self.assertIn("CPUQuota=70%", commands[0])

    def test_rejects_unknown_format_without_process(self):
        with patch.object(local_stt.subprocess, "run") as run:
            self.assertEqual(local_stt.transcribe(b"valid audio", "../bad.exe")["code"],
                             "local_audio")
            run.assert_not_called()

    def test_rejects_oversized_audio_without_process(self):
        with patch.object(local_stt.subprocess, "run") as run:
            self.assertEqual(local_stt.transcribe(b"x" * (local_stt.MAX_BYTES + 1),
                                                  "voice.wav")["code"], "local_audio")
            run.assert_not_called()


if __name__ == "__main__":
    unittest.main()
