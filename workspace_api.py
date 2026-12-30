"""Personal workspace: preferences, revisions and durable creation receipts."""
import asyncio
from contextlib import closing
import hashlib
import inspect
import json
import math
import re
import sqlite3
import time
from datetime import date, datetime, time as day_time, timedelta
from pathlib import Path

from fastapi import HTTPException, Request
from fastapi.responses import JSONResponse

import quick_notes
import record_attachments

BLOCKS = ('reminders', 'upcoming_plans', 'week_overview', 'todos', 'birthdays', 'weather', 'shared', 'quiet', 'countdown', 'since', 'fx', 'time', 'qr', 'ocr', 'overdue', 'calendar_events', 'upcoming_subscriptions', 'separator1', 'separator2', 'separator3', 'separator4', 'separator5', 'separator6', 'separator7', 'separator8', 'separator9', 'separator10', 'separator11', 'separator12', 'separator13')
CREATORS = {
    '/api/shop': 'api_shop_create', '/api/expenses': 'api_expenses_add',
    '/api/subs': 'api_subs_create', '/api/birthdays': 'api_birthday_create',
    '/api/countdowns': 'api_cd_save', '/api/meters': 'api_meters_add',
    '/api/checks/create': 'api_checks_create', '/api/checks/add': 'api_checks_add',
    '/api/checks/sub_add': 'api_checks_sub_add', '/api/checks/set_kind': 'api_checks_set_kind',
    '/api/shared': 'api_shared_create', '/api/reminders/recurring': 'api_reminder_recurring',
    '/api/watch': 'api_watch_create', '/api/words': 'api_words_add',
}
CORE = {'/api/notes': 'note', '/api/todos': 'todo', '/api/reminders': 'reminder'}
ACTIVE = set()


def digest(value):
    return hashlib.sha256(json.dumps(value, sort_keys=True, ensure_ascii=False,
                                     separators=(',', ':')).encode()).hexdigest()


def preferences(value):
    if not isinstance(value, dict) or set(value) - {'order', 'hidden', 'compact', 'hide_week_expenses'}:
        raise ValueError('Неверные настройки моего экрана')
    result = {'order': [], 'hidden': [], 'compact': False}
    for key in ('order', 'hidden'):
        values = value.get(key, [])
        if not isinstance(values, list) or len(values) > len(BLOCKS) or any(
                not isinstance(item, str) or item not in BLOCKS for item in values) or len(set(values)) != len(values):
            raise ValueError('Неверный список блоков')
        result[key] = [item for item in values if item != 'quiet']
    if type(value.get('compact', False)) is not bool:
        raise ValueError('Неверный режим экрана')
    result['compact'] = value.get('compact', False)
    if type(value.get('hide_week_expenses', False)) is not bool:
        raise ValueError('Неверная настройка расходов недели')
    if value.get('hide_week_expenses'):
        result['hide_week_expenses'] = True
    return result


def week_dates(monday, now):
    current = now.date() - timedelta(days=now.weekday())
    if monday:
        start = date.fromisoformat(monday)
        if start.isoformat() != monday or start.weekday() != 0 or start > current or start.year < 2000:
            raise ValueError('Выбери понедельник прошедшей или текущей недели')
    else:
        start = current
    return start, start + timedelta(days=7), current


def _record_day(value):
    if not isinstance(value, str):
        return None
    try:
        # Dates and timestamps saved by the existing task API use Moscow time.
        day = date.fromisoformat(value[:10])
        return day if day.isoformat() == value[:10] else None
    except ValueError:
        return None


def week_task_counts(owner, start, end, zone, current):
    tasks = {'done': 0, 'total': 0}
    plans = {'done': 0, 'total': 0}
    if not isinstance(owner, dict):
        return tasks, plans
    for items in owner.values():
        if not isinstance(items, list):
            continue
        for item in items:
            if not isinstance(item, dict):
                continue
            plan = _record_day(item.get('plan_day'))
            completed = _record_day(item.get('done_at')) if item.get('done') is True else None
            if plan is not None:
                if start <= plan < end:
                    plans['total'] += 1
                    # Legacy records without a completion date can only be
                    # described as done in the current week, not a past week.
                    plans['done'] += int(item.get('done') is True and
                                         (completed < end if completed else start == current))
                continue
            deadline = item.get('deadline_at')
            if type(deadline) is int:
                try:
                    deadline = datetime.fromtimestamp(deadline, zone).date()
                except (ValueError, OSError, OverflowError):
                    deadline = None
            else:
                deadline = _record_day(deadline)
            created = _record_day(item.get('created_at'))
            if any(d is not None and start <= d < end for d in (created, deadline, completed)):
                tasks['total'] += 1
                tasks['done'] += int(item.get('done') is True and
                                     (completed < end if completed else start == current))
    return tasks, plans


def week_expenses(path, uid, start, end):
    # Read-only: never create a database/table, and never fetch financial notes.
    uri = Path(path).resolve().as_uri() + '?mode=ro'
    with closing(sqlite3.connect(uri, uri=True, timeout=3)) as conn:
        if not conn.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='expenses'").fetchone():
            return 0
        amount = conn.execute('SELECT COALESCE(SUM(amount),0) FROM expenses WHERE user_id=? AND day>=? AND day<?',
                              (uid, start.isoformat(), end.isoformat())).fetchone()[0]
        if not math.isfinite(amount):
            raise ValueError('Неверная сумма расходов')
        return round(amount, 2)


def register(app, env):
    def current(uid, data=None):
        data = env['_read_json'](env['_UI_PREFS_PATH']) if data is None else data
        owner = data.get(str(uid), {}) if isinstance(data, dict) else {}
        value = owner.get('workspace', {}) if isinstance(owner, dict) else {}
        today = preferences(value.get('today', {}))
        return {'ok': True, 'today': today, 'version': digest(today)}

    @app.get('/api/workspace/preferences')
    async def get_preferences(request: Request):
        return JSONResponse(current(request.state.uid), headers={'Cache-Control': 'no-store'})

    @app.put('/api/workspace/preferences')
    async def put_preferences(body: dict, request: Request):
        try:
            if set(body) - {'today', 'version'} or not isinstance(body.get('version'), str):
                raise ValueError('Нужна версия настроек')
            today = preferences(body.get('today'))
            uid = request.state.uid
            def commit():
                path = Path(env['_UI_PREFS_PATH'])
                path.parent.mkdir(parents=True, exist_ok=True)
                with quick_notes._locked(path):
                    raw, data = record_attachments._read(path, dict)
                    previous = current(uid, data)
                    if body['version'] != previous['version']:
                        return JSONResponse({'ok': False, 'conflict': True, 'current': previous}, status_code=409)
                    owner = data.setdefault(str(uid), {})
                    if not isinstance(owner, dict):
                        raise ValueError('Неверный формат настроек')  # noqa: TRY004
                    owner['workspace'] = {'today': today}
                    record_attachments._write(path, raw, data)
                    return current(uid, data)
            return await asyncio.to_thread(commit)
        except ValueError as error:
            return JSONResponse({'ok': False, 'error': str(error)}, status_code=422)

    @app.get('/api/workspace/week')
    async def get_week(request: Request, monday: str = '', expenses: bool = True):
        uid = getattr(request.state, 'uid', None)
        if type(uid) is not int or uid <= 0:
            raise HTTPException(status_code=403, detail='Нет пользователя')
        try:
            zone = env['MSK']
            now = datetime.now(zone)
            start, end, current_start = week_dates(monday, now)
        except (ValueError, OverflowError):
            raise HTTPException(status_code=422, detail='Неверная неделя') from None
        def snapshot():
            result = {'ok': True, 'start': start.isoformat(),
                      'end': (end - timedelta(days=1)).isoformat(),
                      'current_start': current_start.isoformat(),
                      'start_ms': int(datetime.combine(start, day_time.min, zone).timestamp()*1000),
                      'end_ms': int(datetime.combine(end, day_time.min, zone).timestamp()*1000),
                      'tasks': None, 'plans': None}
            try:
                data = env['_read_json'](env['_TODOS_PATH'])
                owner = data.get(str(uid), {}) if isinstance(data, dict) else {}
                if uid == env['_ADMIN_USER_ID'] and isinstance(data, dict):
                    # Existing migration is in-memory only, matching the tasks API.
                    owner = env['_todos_container'](data, uid)
                result['tasks'], result['plans'] = week_task_counts(owner, start, end, zone, current_start)
            except Exception:
                pass
            if expenses:
                try:
                    if not current(uid)['today'].get('hide_week_expenses'):
                        result['expenses'] = week_expenses(env['DB_PATH'], uid, start, end)
                except Exception:
                    result['expenses'] = None
            return result
        return JSONResponse(await asyncio.to_thread(snapshot), headers={'Cache-Control': 'no-store'})

    @app.get('/api/workspace/revision')
    async def revision(request: Request):
        paths = set()
        for key in ('_NOTES_PATH', '_TODOS_PATH', '_SHOP_PATH', '_BDAYS_PATH', '_BIRTHDAYS_PATH',
                    '_CHECKS_PATH', '_WORDS_PATH', '_UI_PREFS_PATH', 'DB_PATH', '_EXP_DB_PATH', '_CD_PATH'):
            value = env.get(key)
            if isinstance(value, (str, Path)):
                paths.add(Path(value))
        parent = Path(env['_NOTES_PATH']).parent
        paths.update(parent.glob('*.json'))
        paths.update(parent.glob('*.db*'))
        paths.update(Path(str(path) + '-wal') for path in list(paths))
        signatures = []
        for path in sorted(paths):
            try:
                info = path.stat()
                signatures.append((str(path), info.st_mtime_ns, info.st_size, info.st_ino))
            except FileNotFoundError:
                signatures.append((str(path), None))
        return JSONResponse({'ok': True, 'revision': digest([request.state.uid, signatures])},
                            headers={'Cache-Control': 'no-store'})

    async def core(path, body, token, request):
        kind = CORE[path]
        if kind == 'reminder' and (body.get('kind', 'once') != 'once' or any(
                key.startswith('geo_') and body[key] is not None for key in body)):
            raise ValueError('Для геозадачи нужна связь')
        record = record_attachments.normalize(dict(body, type=kind, request_id=token))
        if not record['text']:
            raise ValueError('Нужен текст записи')
        uid = request.state.uid
        link_to = await asyncio.to_thread(env['_record_features'].validate_source, uid, body.get('link_to'))
        created_at = datetime.now(env['MSK']).strftime('%Y-%m-%d %H:%M')
        if kind == 'reminder':
            next_ts = record['at_ts']
            if next_ts is None:
                if body.get('quick_time') is True:
                    next_ts = int(datetime.strptime(record['datetime'], '%Y-%m-%dT%H:%M').replace(
                        tzinfo=env['_quick_user_tz'](uid)).timestamp())
                else:
                    next_ts = env['_rem_local_to_utc_ts'](record['datetime'])
            chat, thread = env['_user_chat_thread'](uid)
            result = await asyncio.to_thread(record_attachments.create_reminder, env['DB_PATH'],
                env['_ATTACH_DIR'], uid, record, [], created_at, chat, thread, next_ts)
            if not result.get('duplicate'):
                env['_wake_bot']()
            if link_to:
                await asyncio.to_thread(env['_record_features'].link, uid, link_to, {'type': kind, 'id': result['id']})
            return result
        def container(data, owner):
            if any(isinstance(value, list) for value in data.values()):
                env['_todos_container'](data, env['_ADMIN_USER_ID'])
            return env['_todos_container'](data, owner)
        extra = {}
        if kind == 'todo' and (record.get('plan_day') or link_to):
            import record_trash
            extra['next_todo_id'] = lambda ids: record_trash.next_todo_id(env['DB_PATH'], uid, ids)
        result = await asyncio.to_thread(record_attachments.create_json,
            env['_NOTES_PATH'] if kind == 'note' else env['_TODOS_PATH'], env['_ATTACH_DIR'],
            uid, record, [], created_at, env['_note_owned'], env['_next_note_id'], container, **extra)
        if kind == 'todo' and record.get('plan_day'):
            # Reuse the task reminder reconciliation and stable record identity.
            saved = await asyncio.to_thread(env['_record_features'].get, uid, 'todo', result['id'])
            await asyncio.to_thread(env['_todo_sync_reminder'], uid, saved)
        if link_to:
            await asyncio.to_thread(env['_record_features'].link, uid, link_to, {'type': kind, 'id': result['id']})
        return result

    async def receipt(path, body, token, request, creator):
        if not isinstance(token, str) or not re.fullmatch(r'[a-zA-Z0-9-]{16,64}', token):
            raise ValueError('Неверный идентификатор сохранения')
        uid = request.state.uid
        database = Path(env['_NOTES_PATH']).parent / 'miniapp_operations.db'
        database.parent.mkdir(parents=True, exist_ok=True)
        connection = sqlite3.connect(database, timeout=10)
        started = False
        key = (uid, token)
        payload_hash = digest([path, body])
        try:
            connection.execute('CREATE TABLE IF NOT EXISTS operations ('
                'uid INTEGER, token TEXT, hash TEXT NOT NULL, state TEXT NOT NULL, '
                'response TEXT, status INTEGER, created INTEGER, PRIMARY KEY(uid,token))')
            connection.execute('BEGIN IMMEDIATE')
            previous = connection.execute('SELECT hash,state,response,status FROM operations '
                                          'WHERE uid=? AND token=?', key).fetchone()
            if previous:
                connection.rollback()
                if previous[0] != payload_hash:
                    return JSONResponse({'ok': False, 'conflict': True, 'review': True,
                                         'error': 'Этот запрос уже отправлен с другими данными'}, status_code=409)
                if previous[1] == 'done':
                    return JSONResponse(json.loads(previous[2]), status_code=previous[3])
                return JSONResponse({'ok': False, 'processing': key in ACTIVE, 'review': key not in ACTIVE,
                    'error': 'Проверить результат отправки перед повторным созданием'},
                    status_code=202 if key in ACTIVE else 409)
            connection.execute('INSERT INTO operations VALUES (?,?,?,?,?,?,?)',
                               (uid, token, payload_hash, 'pending', None, None, int(time.time())))
            connection.commit()
            ACTIVE.add(key)
            started = True
            try:
                result = await creator()
                if isinstance(result, JSONResponse):
                    status, value = result.status_code, json.loads(result.body)
                else:
                    value = result
                    status = 200 if result.get('ok') is True else 422
            except ValueError as error:
                status, value = 422, {'ok': False, 'error': str(error)}
            except HTTPException as error:
                status, value = error.status_code, {'ok': False, 'error': error.detail}
            # Unexpected failures leave a pending receipt. Never blindly run a creator again.
            connection.execute('UPDATE operations SET state=?,response=?,status=? WHERE uid=? AND token=?',
                ('done', json.dumps(value, ensure_ascii=False), status, uid, token))
            connection.commit()
            return JSONResponse(value, status_code=status)
        finally:
            if started:
                ACTIVE.discard(key)
            connection.close()

    @app.post('/api/workspace/create')
    async def create(body: dict, request: Request):
        try:
            path, value, token = body.get('path'), body.get('body'), body.get('request_id')
            if not isinstance(path, str) or not isinstance(value, dict) or len(json.dumps(body)) > 131072:
                raise ValueError('Неверная запись')
            shared = re.fullmatch(r'/api/shared/([0-9]+)/items', path)
            if path not in CORE and path not in CREATORS and not shared:
                raise ValueError('Это действие требует связи')
            if path == '/api/countdowns' and value.get('id'):
                raise ValueError('Очередь доступна только для новых записей')
            async def invoke():
                if path in CORE:
                    return await core(path, value, token, request)
                function = env['api_shared_add' if shared else CREATORS[path]]
                args = {'body': value}
                if 'request' in inspect.signature(function).parameters:
                    args['request'] = request
                if shared:
                    args['list_id'] = int(shared[1])
                return await function(**args)
            return await receipt(path, value, token, request, invoke)
        except ValueError as error:
            return JSONResponse({'ok': False, 'error': str(error)}, status_code=422)

    @app.post('/api/android/offline-create')
    async def offline_create(request: Request):
        import android_app_api as android
        import android_sessions as sessions
        authorization = request.headers.get("Authorization", "")
        if not authorization.startswith("Bearer "):
            raise HTTPException(401, "Android session required")
        try:
            uid = await asyncio.to_thread(android.credential_store(env).authenticate_full, authorization[7:])
        except sessions.AccessDenied:
            raise HTTPException(401, "Android session required") from None
        if type(uid) is not int or not android.owner_allowed(env, uid):
            raise HTTPException(403, "Только для владельца")
        raw = bytearray()
        async for part in request.stream():
            if len(raw) + len(part) > 32768:
                raise HTTPException(413, "Слишком большая запись")
            raw.extend(part)
        try:
            body = json.loads(raw)
            if not isinstance(body, dict) or set(body) not in (
                    {"kind", "text", "request_id"}, {"kind", "text", "request_id", "record_id", "revision"}):
                raise ValueError()
            kind, text, token = body["kind"], body["text"], body["request_id"]
            if kind not in ("note", "todo") or type(text) is not str or not 1 <= len(text.strip()) <= 4000 or len(text) > 4000:
                raise ValueError()
            if type(token) is not str or not re.fullmatch(r"[a-f0-9]{32}", token):
                raise ValueError()
            editing = "record_id" in body
            if editing and (type(body["record_id"]) is not int or not 1 <= body["record_id"] <= 2**63-1
                            or type(body["revision"]) is not str or not re.fullmatch(r"[a-f0-9]{64}", body["revision"])):
                raise ValueError()
        except (ValueError, TypeError):
            raise HTTPException(422, "Некорректная запись") from None
        try:
            if await asyncio.to_thread(android.credential_store(env).authenticate_full, authorization[7:]) != uid:
                raise HTTPException(403, "Только для владельца")
        except sessions.AccessDenied:
            raise HTTPException(401, "Android session required") from None
        request.state.uid = uid
        context = env["_REQ_UID"]
        reset = context.set(uid)
        try:
            path = "/api/notes" if kind == "note" else "/api/todos"
            if not editing:
                result = await create({"path": path, "body": {"text": text.strip()}, "request_id": token}, request)
            else:
                import record_history
                rid, revision = body["record_id"], body["revision"]
                async def edit():
                    current = env["_record_features"].get(uid, kind, rid)
                    if kind == "note" and current.get("collection") == "memes":
                        raise HTTPException(404, "Запись недоступна")
                    original = {k: v for k, v in current.items() if k != "type"}
                    if record_history.revision(original, kind, current.get("list")) != revision:
                        return JSONResponse({"ok": False, "conflict": True, "review": True}, status_code=409)
                    value = {"text": text.strip(), "expected_text": current.get("text", "")}
                    if kind == "note":
                        tags = current.get("tags", [])
                        if not isinstance(tags, list):
                            raise ValueError("Теги требуют проверки")
                        value.update(tags=tags, expected_tags=tags)
                        return await env["api_note_update"](rid, value, request)
                    value.update(list=current["list"], expected_list=current["list"],
                                 expected_done=bool(current.get("done")),
                                 expected_planning={"priority": current.get("priority", "normal"),
                                                    "deadline_at": current.get("deadline_at")},
                                 expected_subtasks=current.get("subtasks", []))
                    return await env["api_todo_update"](rid, value, request)
                result = await receipt("/api/android/offline-edit", body, token, request, edit)
            result.headers["Cache-Control"] = "no-store"
            return result
        finally:
            context.reset(reset)

    @app.post('/api/workspace/update')
    async def update(body: dict, request: Request):
        try:
            path, value, token, method, base = (body.get(key) for key in ('path', 'body', 'request_id', 'method', 'base'))
            if not isinstance(path, str) or not isinstance(value, dict) or not isinstance(base, dict) or len(json.dumps(body)) > 131072:
                raise ValueError('Нужна исходная версия записи')
            personal = re.fullmatch(r'/api/(notes|todos|reminders|shop)/([1-9][0-9]*)', path)
            shared = re.fullmatch(r'/api/shared/items/([1-9][0-9]*)', path)
            if not personal and not shared:
                raise ValueError('Это действие требует связи')
            expected_method = 'PUT' if personal and personal[1] in ('notes', 'todos') else 'PATCH'
            if method != expected_method:
                raise ValueError('Неверное действие')
            async def invoke():
                nonlocal value
                uid = request.state.uid
                if shared:
                    version = base.get('version')
                    if type(version) is not int or version < 1 or set(value) not in ({'text'}, {'text','version'}, {'done'}, {'done','version'}, {'quantity','unit'}, {'quantity','unit','version'}):
                        raise ValueError('Нужна версия пункта')
                    if 'version' in value and (type(value['version']) is not int or value['version'] != version):
                        raise ValueError('Неверная исходная версия пункта')
                    core = env['_shared']()
                    if 'quantity' in value:
                        ok, result = await env['_shared_call'](core.set_quantity, int(shared[1]), uid, value['quantity'], value['unit'], version)
                        return {'ok': True, **result} if ok else JSONResponse(result, status_code=409 if result.get('conflict') else 422)
                    if 'done' in value:
                        if type(value['done']) is not bool:
                            raise ValueError('Неверная отметка')
                        ok, result = await env['_shared_call'](core.set_done, int(shared[1]), uid, value['done'], version)
                        return {'ok': True, **result} if ok else JSONResponse(result, status_code=409 if result.get('conflict') else 422)
                    ok, result = await env['_shared_call'](core.edit_item, int(shared[1]), uid, value['text'], version)
                    return {'ok': True, 'version': result} if ok else JSONResponse(result, status_code=409 if result.get('conflict') else 422)
                kind, rid = personal[1], int(personal[2])
                if kind == 'shop':
                    current = next((item for item in env['_shop_load']() if item.get('id') == rid and env['_shop_owned'](item, uid)), None)
                    if current is None:
                        raise HTTPException(404, 'Покупка удалена или недоступна')
                    fields = ('text', 'done')
                else:
                    current = env['_record_features'].get(uid, {'notes':'note','todos':'todo','reminders':'reminder'}[kind], rid)
                    fields = {'notes': ('text','tags'), 'todos': ('text','list','done','priority','deadline_at','subtasks','plan_day','plan_time'),
                              'reminders': ('text','next_run_utc_ts','kind')}[kind]
                if 'text' not in base or any(key not in fields for key in base):
                    raise ValueError('Неверная исходная запись')
                defaults = {'tags': [], 'subtasks': [], 'done': False, 'priority': 'normal', 'deadline_at': None}
                if any(base[key] != current.get(key, defaults.get(key)) for key in base):
                    return JSONResponse({'ok':False, 'conflict':True, 'review':True,
                        'error':'Запись изменена на другом устройстве. Моя правка сохранена в очереди'}, status_code=409)
                value = dict(value, expected_text=base['text'])
                if kind == 'notes':
                    if set(value) - {'text','tags','expected_text','expected_tags'}:
                        raise ValueError('Это действие требует связи')
                    value['expected_tags'] = base.get('tags', current.get('tags', []))
                    return await env['api_note_update'](rid, value, request)
                if kind == 'todos':
                    # Repeat the complete base check inside the writer. The
                    # bot/Android may change planning between this preflight
                    # and the writer's fresh JSON read; the storage CAS only
                    # covers changes *after* that second read.
                    guards = {'expected_list': base.get('list', current['list']),
                              'expected_done': base.get('done', bool(current.get('done')))}
                    for name, keys in (('expected_planning', ('priority', 'deadline_at')),
                                       ('expected_plan', ('plan_day', 'plan_time'))):
                        if any(key in base for key in keys):
                            guards[name] = {key: base.get(key, current.get(key, defaults.get(key)))
                                            for key in keys}
                    if 'subtasks' in base:
                        guards['expected_subtasks'] = base['subtasks']
                    if any(name in value and value[name] != expected for name, expected in guards.items()):
                        return JSONResponse({'ok': False, 'conflict': True, 'review': True,
                                             'error': 'Исходная версия записи изменилась'}, status_code=409)
                    value.update(guards)
                    return await env['api_todo_update'](rid, value, request)
                if kind == 'shop':
                    if set(value) - {'text','expected_text','expected_done'}:
                        raise ValueError('Это действие требует связи')
                    value['expected_done'] = base.get('done', bool(current.get('done')))
                    return await env['api_shop_toggle'](rid, request, value)
                if current.get('kind') != 'once' or set(value) - {'text','datetime','expected_text','expected_next_run_utc_ts'}:
                    raise ValueError('Для правки повторяющегося или геонапоминания нужна связь')
                if 'expected_next_run_utc_ts' in value and value['expected_next_run_utc_ts'] != base.get('next_run_utc_ts'):
                    return JSONResponse({'ok':False,'conflict':True,'review':True,'error':'Срабатывание уже изменилось. Проверь ближайшее время'}, status_code=409)
                value['expected_next_run_utc_ts'] = base.get('next_run_utc_ts', current.get('next_run_utc_ts'))
                return await env['api_reminders_patch'](rid, env['_RemPatchBody'](**value), request)
            return await receipt(path, [method, value, base], token, request, invoke)
        except ValueError as error:
            return JSONResponse({'ok':False, 'error':str(error)}, status_code=422)

    @app.post('/api/workspace/attachments')
    async def attachments(request: Request):
        try:
            form = await request.form(max_files=10, max_fields=5, max_part_size=131072)
            record = json.loads(form.get('record') or '{}')
            normalized = record_attachments.normalize(record)
            files = []
            total = 0
            for upload in form.getlist('files'):
                if not hasattr(upload, 'read'):
                    raise ValueError('Неверный файл')
                raw = await upload.read(record_attachments.MAX_BYTES + 1)
                total += len(raw)
                if not raw or len(raw) > record_attachments.MAX_BYTES or total > record_attachments.MAX_TOTAL_BYTES:
                    raise ValueError('Файл больше допустимого размера')
                files.append([upload.filename, upload.content_type, hashlib.sha256(raw).hexdigest()])
                await upload.seek(0)
            if not files:
                raise ValueError('Нужен файл')
            async def invoke():
                return await env['api_record_with_attachments'](request)
            return await receipt('/api/records/with-attachments', [record, files],
                                 normalized['request_id'], request, invoke)
        except ValueError as error:
            return JSONResponse({'ok': False, 'error': str(error)}, status_code=422)

    for name in ('workspace', 'records', 'devtools', 'qa-tools', 'calculator'):
        def asset_handler(module):
            async def asset(request: Request):
                return env['_app_html_response'](request, Path(__file__).with_name('miniapp_' + module.replace('-', '_') + '.js'),
                    media_type='application/javascript; charset=utf-8', cache='no-cache')
            return asset
        app.add_api_route('/miniapp/' + name + '.js', asset_handler(name), methods=['GET'])

