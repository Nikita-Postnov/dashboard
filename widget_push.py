"""Durable list invalidations for Android. No record text or credentials in FCM data.

SQLite triggers capture changes made by either process, in the same transaction as
shared_lists.rev. A small dispatcher drains events; the phone does not poll them.
"""
import asyncio
import json
import logging
import os
import re
import threading
import time
from contextlib import asynccontextmanager
from pathlib import Path

PROJECT = 'npcore-f72cf'
SCOPE = 'https://www.googleapis.com/auth/firebase.messaging'
log = logging.getLogger(__name__)
SCHEMA = """
CREATE TABLE IF NOT EXISTS widget_push_tokens (
 device TEXT PRIMARY KEY, token TEXT NOT NULL, updated REAL NOT NULL
);
CREATE TABLE IF NOT EXISTS widget_push_outbox (
 device TEXT PRIMARY KEY, revision INTEGER NOT NULL, attempts INTEGER NOT NULL DEFAULT 0,
 next_try REAL NOT NULL DEFAULT 0
);
CREATE TRIGGER IF NOT EXISTS widget_list_changed AFTER UPDATE OF rev ON shared_lists
WHEN NEW.rev != OLD.rev
BEGIN
 INSERT INTO widget_push_outbox(device,revision,attempts,next_try)
 SELECT d.id, NEW.rev, 0, 0 FROM widget_devices d
 JOIN widget_push_tokens p ON p.device=d.id
 WHERE d.list_id=NEW.id AND d.revoked=0 AND d.expires>strftime('%s','now')
 ON CONFLICT(device) DO UPDATE SET revision=excluded.revision,attempts=0,next_try=0;
END;
"""


def ensure_schema(db):
    db.executescript(SCHEMA)


def token(value):
    if not isinstance(value, str) or not re.fullmatch(r'[A-Za-z0-9_:\-]{20,4096}', value):
        raise ValueError('Неверный push-токен')
    return value


class FCMError(Exception):
    def __init__(self, code):
        self.code = code
        super().__init__(code)


class Sender:
    def __init__(self, path=None):
        self.path = Path(path or os.environ.get('NPCORE_FIREBASE_CREDENTIALS',
                    '/root/.config/npcore/firebase-service-account.json'))
        self.credentials = None
        self.stamp = None

    def configured(self):
        return self.path.is_file()

    def authorize(self):
        # Deliberately lazy: installations without credentials keep working as before.
        from google.auth.transport.requests import Request
        from google.oauth2 import service_account
        stat = self.path.stat()
        stamp = (stat.st_ino, stat.st_mtime_ns)
        if self.credentials is None or stamp != self.stamp:
            info = json.loads(self.path.read_text())
            if info.get('project_id') != PROJECT or info.get('type') != 'service_account' or \
                    info.get('token_uri') != 'https://oauth2.googleapis.com/token':
                raise ValueError('Firebase server configuration does not match Android project')
            self.credentials = service_account.Credentials.from_service_account_info(info, scopes=[SCOPE])
            self.stamp = stamp
        if not self.credentials.valid:
            request = Request()
            self.credentials.refresh(lambda *a, **kw: request(*a, **dict(kw, timeout=15)))
        return self.credentials.token

    def send(self, target, device, revision):
        import requests

        access = self.authorize()
        payload = {'message': {'token': target, 'data': {'event': 'list_changed', 'device': device,
            'revision': str(revision)}, 'android': {'priority': 'NORMAL', 'ttl': '86400s',
            'collapse_key': 'npcore-widget'}}}
        response = requests.post(f'https://fcm.googleapis.com/v1/projects/{PROJECT}/messages:send',
            headers={'Authorization': 'Bearer ' + access}, json=payload, timeout=(5, 15))
        if response.status_code == 200:
            return
        code = 'DELIVERY_FAILED'
        try:
            details = response.json().get('error', {}).get('details', [])
            for detail in details:
                if detail.get('@type') == 'type.googleapis.com/google.firebase.fcm.v1.FcmError':
                    code = detail.get('errorCode', code)
        except (ValueError, AttributeError, TypeError):
            pass
        if response.status_code == 401:
            self.credentials = None
        # Neither HTTP response bodies nor registration/access tokens enter logs.
        raise FCMError(code)


class Dispatcher:
    def __init__(self, shared, gate, sender=None):
        self.shared, self.gate = shared, gate
        self.sender = sender or Sender()
        self.stop = threading.Event()
        self.thread = None
        self.schema_path = None

    def claim(self):
        s = self.shared()
        with s._lock, s._connect() as db:
            if self.schema_path != str(s.DB_PATH):
                import android_widget
                db.executescript(android_widget._SCHEMA)
                ensure_schema(db)
                self.schema_path = str(s.DB_PATH)
            db.execute('BEGIN IMMEDIATE')
            row = db.execute('SELECT q.*,p.token,d.uid,d.list_id FROM widget_push_outbox q '
                'JOIN widget_push_tokens p ON p.device=q.device '
                'JOIN widget_devices d ON d.id=q.device '
                'WHERE q.next_try<=? ORDER BY q.next_try LIMIT 1', (time.time(),)).fetchone()
            if row is None:
                return None
            device = db.execute('SELECT * FROM widget_devices WHERE id=?', (row['device'],)).fetchone()
            try:
                if device['revoked'] or device['expires'] <= time.time() or not self.gate(device['uid']):
                    raise s.AccessDenied('inactive')
                s._require(db, device['list_id'], device['uid'])
            except s.AccessDenied:
                db.execute('DELETE FROM widget_push_outbox WHERE device=?', (row['device'],))
                db.execute('DELETE FROM widget_push_tokens WHERE device=?', (row['device'],))
                return {'discarded': True}
            db.execute('UPDATE widget_push_outbox SET next_try=? WHERE device=?',
                       (time.time()+90, row['device']))
            return dict(row)

    def settle(self, row, error=None):
        s = self.shared()
        with s._lock, s._connect() as db:
            db.execute('BEGIN IMMEDIATE')
            current = db.execute('SELECT token FROM widget_push_tokens WHERE device=?', (row['device'],)).fetchone()
            if current is None or current['token'] != row['token']:
                return  # Token rotation during an HTTP request must keep the new event.
            if isinstance(error, FCMError) and error.code in ('UNREGISTERED', 'SENDER_ID_MISMATCH'):
                db.execute('DELETE FROM widget_push_tokens WHERE device=?', (row['device'],))
                db.execute('DELETE FROM widget_push_outbox WHERE device=?', (row['device'],))
            elif error is None:
                db.execute('DELETE FROM widget_push_outbox WHERE device=? AND revision=?',
                           (row['device'], row['revision']))
            else:
                attempts = min(row['attempts']+1, 20)
                delay = min(15 * 2**min(attempts-1, 8), 3600)
                db.execute('UPDATE widget_push_outbox SET attempts=?,next_try=? '
                           'WHERE device=? AND revision=?',
                           (attempts, time.time()+delay, row['device'], row['revision']))

    def step(self):
        if not self.sender.configured():
            return False
        row = self.claim()
        if row is None:
            return False
        if row.get('discarded'):
            return True
        try:
            self.sender.send(row['token'], row['device'], row['revision'])
        except Exception as error:  # noqa: BLE001 -- transport boundary must retain the event
            self.settle(row, error)
            log.warning('Android widget push delivery deferred (%s)', type(error).__name__)
        else:
            self.settle(row)
        return True

    def loop(self):
        while not self.stop.is_set():
            try:
                work = self.step()
            except Exception:  # noqa: BLE001 -- retry when shared core is temporarily unavailable
                self.schema_path = None
                log.warning('Android widget push queue temporarily unavailable')
                work = False
            if not work:
                self.stop.wait(1)

    def start(self):
        self.stop.clear()
        self.thread = threading.Thread(target=self.loop, name='widget-push', daemon=True)
        self.thread.start()

    def close(self):
        self.stop.set()
        if self.thread:
            self.thread.join(timeout=3)


def register(app, env):
    dispatcher = Dispatcher(lambda: env['_shared'](), lambda uid: env['_gate_uid_ok'](uid))
    app.state.widget_push = dispatcher

    async def start():
        def prepare():
            import android_widget
            s = env['_shared']()
            with s._lock, s._connect() as db:
                db.executescript(android_widget._SCHEMA)
                ensure_schema(db)
        try:
            await asyncio.to_thread(prepare)
        except Exception:  # noqa: BLE001 -- missing bot module must not stop dashboard
            log.warning('Android widget push schema temporarily unavailable')
        dispatcher.start()

    async def close():
        await asyncio.to_thread(dispatcher.close)

    previous = app.router.lifespan_context

    @asynccontextmanager
    async def lifespan(application):
        async with previous(application) as state:
            await start()
            try:
                yield state
            finally:
                await close()

    app.router.lifespan_context = lifespan


if __name__ == '__main__':
    import argparse
    import sys

    parser = argparse.ArgumentParser(description='Validate the private Firebase server credential without printing secrets')
    parser.add_argument('--check', action='store_true', required=True)
    parser.parse_args()
    try:
        Sender().authorize()
    except Exception as error:  # noqa: BLE001 -- never print private key/HTTP bodies
        print('Firebase credential check failed: ' + type(error).__name__, file=sys.stderr)
        sys.exit(1)
    print('Firebase OAuth access verified for ' + PROJECT)
