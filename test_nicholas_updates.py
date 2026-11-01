"""Регрессионные тесты обновления Nicholas через существующий SSH-ключ сервера."""
import ast
import asyncio
import base64
import hashlib
import os
from pathlib import Path
import subprocess
from types import SimpleNamespace
import unittest
from unittest.mock import patch

from fastapi import FastAPI, HTTPException, Request
from fastapi.testclient import TestClient

import desk_link
import nicholas_updates as updates


def sample_source():
    return ('APP_NAME = "Nicholas"\nclass NicholasApp(QObject):\n    pass\n'
            'if __name__ == "__main__":\n    pass\n' + "# filler\n" * 14000).encode()


class NicholasUpdateTests(unittest.TestCase):
    def test_route_is_native_get_only(self):
        self.assertTrue(desk_link.native_route("GET", "/api/desk/nicholas/update"))
        self.assertFalse(desk_link.native_route("POST", "/api/desk/nicholas/update"))

    def test_source_is_syntax_checked_and_hashed(self):
        source = sample_source()
        response = updates._release_from_source(source)
        self.assertEqual(base64.b64decode(response["content"]), source)
        expected = hashlib.sha1(b"blob " + str(len(source)).encode("ascii") + b"\0" + source).hexdigest()
        self.assertEqual(response["sha"], expected)
        with self.assertRaises(HTTPException) as syntax:
            updates._release_from_source(source + b"\nif =\n")
        self.assertEqual(syntax.exception.status_code, 502)
        with self.assertRaises(HTTPException):
            updates._release_from_source(b"print('wrong')\n" * 13000)
        with self.assertRaises(HTTPException):
            updates._release_from_source(b"x" * (updates.MAX_SOURCE_BYTES + 1))

    def test_ssh_fetch_uses_fixed_repo_and_does_not_serve_stale_release(self):
        first_source = sample_source()
        second_source = first_source.replace(b"# filler", b"# newer ")
        calls = []

        def fake_run(command, **kwargs):
            calls.append((command, kwargs))
            checkout = Path(command[-1])
            checkout.mkdir()
            (checkout / "Nicholas.py").write_bytes(
                first_source if len(calls) == 1 else second_source
            )
            return SimpleNamespace(returncode=0, stderr=b"")

        with patch.object(subprocess, "run", side_effect=fake_run):
            first = updates.fetch_nicholas_release()
            second = updates.fetch_nicholas_release()
        self.assertNotEqual(first["sha"], second["sha"])
        self.assertEqual(len(calls), 2)
        argv, kwargs = calls[0]
        self.assertEqual(argv[-2], updates.NICHOLAS_SSH_REPO)
        self.assertEqual(argv[0], "git")
        self.assertEqual(kwargs["env"]["GIT_TERMINAL_PROMPT"], "0")
        self.assertIn("BatchMode=yes", kwargs["env"]["GIT_SSH_COMMAND"])
        self.assertIn("StrictHostKeyChecking=yes", kwargs["env"]["GIT_SSH_COMMAND"])
        self.assertEqual(base64.b64decode(first["content"]), first_source)
        self.assertEqual(base64.b64decode(second["content"]), second_source)
        self.assertFalse(Path(argv[-1]).exists())
        self.assertNotIn("token", str(argv).lower())

    def test_ssh_failure_returns_503_without_caching(self):
        with patch.object(subprocess, "run", return_value=SimpleNamespace(returncode=128, stderr=b"Permission denied")):
            with self.assertRaises(HTTPException) as error:
                updates.fetch_nicholas_release()
        self.assertEqual(error.exception.status_code, 503)

    def test_ssh_timeout_returns_503(self):
        with patch.object(subprocess, "run", side_effect=subprocess.TimeoutExpired(cmd="git", timeout=40)):
            with self.assertRaises(HTTPException) as error:
                updates.fetch_nicholas_release()
        self.assertEqual(error.exception.status_code, 503)

    def test_missing_file_and_symlink_do_not_escape_clone(self):
        def missing_repo(command, **kwargs):
            Path(command[-1]).mkdir()
            return SimpleNamespace(returncode=0, stderr=b"")
        with patch.object(subprocess, "run", side_effect=missing_repo):
            with self.assertRaises(HTTPException) as failure:
                updates.fetch_nicholas_release()
        self.assertEqual(failure.exception.status_code, 502)
        with patch.object(subprocess, "run", side_effect=lambda cmd, **kwargs: (
            Path(cmd[-1]).mkdir(),
            (Path(cmd[-1]) / "Nicholas.py").symlink_to(__file__),
            SimpleNamespace(returncode=0, stderr=b""),
        )[-1]):
            with self.assertRaises(HTTPException) as failure:
                updates.fetch_nicholas_release()
        self.assertEqual(failure.exception.status_code, 502)

    def test_release_endpoint_requires_authenticated_owner_via_real_http(self):
        tree = ast.parse(Path(__file__).with_name("dashboard.py").read_text(encoding="utf-8"))
        endpoint = next(n for n in tree.body if isinstance(n, ast.AsyncFunctionDef)
                        and n.name == "desk_nicholas_update")
        app = FastAPI()
        ctx = {
            "app": app,
            "Request": Request,
            "asyncio": asyncio,
            "desk_link": desk_link,
            "Path": Path,
            "_NOTES_PATH": "/tmp/npcore-test/notes.json",
            "_gate_uid_ok": lambda uid: True,
            "_ADMIN_USER_ID": 507121583,
            "nicholas_updates": SimpleNamespace(fetch_nicholas_release=lambda: {"ok": True}),
        }
        exec(compile(ast.Module(body=[endpoint], type_ignores=[]), "<endpoint>", "exec"), ctx)
        client = TestClient(app)
        with patch.object(desk_link, "Store", return_value=object()):
            with patch.object(desk_link, "token_uid", side_effect=HTTPException(401, "No token")):
                self.assertEqual(client.get("/api/desk/nicholas/update").status_code, 401)
            with patch.object(desk_link, "token_uid", return_value=123):
                self.assertEqual(client.get("/api/desk/nicholas/update",
                             headers={"Authorization": "Bearer paired-token"}).status_code, 403)
            with patch.object(desk_link, "token_uid", return_value=507121583):
                response = client.get("/api/desk/nicholas/update",
                                      headers={"Authorization": "Bearer paired-token"})
                self.assertEqual(response.status_code, 200)
                self.assertEqual(response.json(), {"ok": True})
                self.assertIn("no-store", response.headers["cache-control"])


if __name__ == "__main__":
    unittest.main()
