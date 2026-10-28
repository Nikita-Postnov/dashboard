"""Проверка выдачи обновлений Николаса через сервер без публикации секретов."""
import ast
import asyncio
import base64
import hashlib
import json
import os
from pathlib import Path
from types import SimpleNamespace
import tempfile
import unittest
from unittest.mock import patch

from fastapi import FastAPI, HTTPException, Request
from fastapi.testclient import TestClient
import desk_link
import nicholas_updates as updates


def sample_source():
    return ('APP_NAME = "Nicholas"\nclass NicholasApp(QObject):\n    pass\n'
            'if __name__ == "__main__":\n    pass\n' + "# filler\n" * 14000).encode()


def github_response(source):
    return json.dumps({"encoding": "base64", "content": base64.b64encode(source).decode(),
                       "sha": updates._git_blob_sha(source)}).encode()


class FakeResponse:
    def __init__(self, content):
        self.content = content

    def __enter__(self):
        return self

    def __exit__(self, *_):
        pass

    def read(self, size=-1):
        return self.content[:size]


class NicholasUpdateTests(unittest.TestCase):
    def setUp(self):
        updates._cached = None
        updates._cached_at = 0

    def test_update_route_is_native_only_for_get(self):
        self.assertTrue(desk_link.native_route("GET", "/api/desk/nicholas/update"))
        self.assertFalse(desk_link.native_route("POST", "/api/desk/nicholas/update"))

    def test_no_pat_returns_service_unavailable(self):
        with tempfile.TemporaryDirectory() as tmp:
            with patch.dict(os.environ, {"NPCORE_NICHOLAS_GITHUB_TOKEN_FILE": str(Path(tmp) / "absent")}):
                with self.assertRaises(HTTPException) as ctx:
                    updates.fetch_nicholas_release()
                self.assertEqual(ctx.exception.status_code, 503)

    def test_gh_response_is_sha_checked_and_syntax_checked(self):
        source = sample_source()
        result = updates._parse_release(github_response(source))
        self.assertTrue(result["ok"])
        self.assertEqual(base64.b64decode(result["content"]), source)
        self.assertEqual(result["sha"], updates._git_blob_sha(source))
        invalid = json.loads(github_response(source))
        invalid["sha"] = "invalid"
        with self.assertRaises(HTTPException) as ctx:
            updates._parse_release(json.dumps(invalid).encode())
        self.assertEqual(ctx.exception.status_code, 502)
        with self.assertRaises(HTTPException):
            updates._parse_release(github_response(source + b"\nif =\n"))

    def test_server_uses_private_token_only_in_github_request(self):
        with tempfile.TemporaryDirectory() as tmp:
            token_file = Path(tmp) / "token"
            token_file.write_text("TEST_PRIVATE_TOKEN", encoding="utf-8")
            token_file.chmod(0o600)
            calls = []
            def fake_open(req, timeout=0):
                calls.append((req.full_url, req.headers.get("Authorization")))
                return FakeResponse(github_response(sample_source()))
            with patch.dict(os.environ, {"NPCORE_NICHOLAS_GITHUB_TOKEN_FILE": str(token_file)}), \
                 patch.object(updates.urllib.request, "urlopen", side_effect=fake_open):
                result = updates.fetch_nicholas_release()
                again = updates.fetch_nicholas_release()
            self.assertEqual(result, again)
            self.assertEqual(len(calls), 1)
            self.assertEqual(calls[0][0], updates.GITHUB_CONTENTS_URL)
            self.assertEqual(calls[0][1], "Bearer TEST_PRIVATE_TOKEN")
            self.assertNotIn("TEST_PRIVATE_TOKEN", json.dumps(result))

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
                no_token = client.get("/api/desk/nicholas/update")
                self.assertEqual(no_token.status_code, 401, no_token.text)
            with patch.object(desk_link, "token_uid", return_value=123):
                non_owner = client.get("/api/desk/nicholas/update",
                                       headers={"Authorization": "Bearer paired-token"})
                self.assertEqual(non_owner.status_code, 403, non_owner.text)
            with patch.object(desk_link, "token_uid", return_value=507121583):
                owner = client.get("/api/desk/nicholas/update",
                                    headers={"Authorization": "Bearer paired-token"})
                self.assertEqual(owner.status_code, 200, owner.text)
                self.assertEqual(owner.json(), {"ok": True})

    def test_token_file_requires_private_permissions(self):
        if os.name == "nt":
            self.skipTest("POSIX file permissions")
        with tempfile.TemporaryDirectory() as tmp:
            token_file = Path(tmp) / "token"
            token_file.write_text("sample", encoding="utf-8")
            token_file.chmod(0o644)
            with patch.dict(os.environ, {"NPCORE_NICHOLAS_GITHUB_TOKEN_FILE": str(token_file)}):
                with self.assertRaises(HTTPException) as ctx:
                    updates.fetch_nicholas_release()
                self.assertEqual(ctx.exception.status_code, 503)


if __name__ == "__main__":
    unittest.main()
