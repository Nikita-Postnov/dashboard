"""Account-scoped shared-list order with conflict detection and existing atomic preferences."""
from fastapi import Request
from fastapi.responses import JSONResponse


def ordered(env, uid, lists, prefs=None):
    if prefs is None:
        prefs = env['_read_json'](env['_UI_PREFS_PATH'])
    me = prefs.get(str(uid), {}) if isinstance(prefs, dict) else {}
    saved = me.get('shared_order', []) if isinstance(me, dict) else []
    saved = saved if isinstance(saved, list) else []
    positions = {value: index for index, value in enumerate(saved) if type(value) is int}
    return sorted(lists, key=lambda item: positions.get(item['id'], len(positions)))


def register(app, env):
    # Registered before /api/shared/{list_id}; "order" is not an integer list ID.
    @app.put('/api/shared/order')
    async def save_order(body: dict, request: Request):
        uid = env['_strict_uid'](request)
        ids, expected = body.get('ids'), body.get('expected')
        if (not isinstance(ids, list) or not ids or len(ids) > 1000
                or any(type(value) is not int or value < 1 for value in ids)
                or len(set(ids)) != len(ids) or not isinstance(expected, list)
                or any(type(value) is not int for value in expected)):
            return JSONResponse({'ok': False, 'error': 'Неверный порядок списков'}, status_code=422)
        ok, data = await env['_shared_call'](env['_shared']().lists_for, uid)
        if not ok:
            return {'ok': False, 'error': data}
        prefs = env['_read_json'](env['_UI_PREFS_PATH'])
        prefs = prefs if isinstance(prefs, dict) else {}
        current = [item['id'] for item in ordered(env, uid, data['lists'], prefs)]
        if current != expected or set(current) != set(ids):
            return JSONResponse({'ok': False, 'error': 'Списки изменились. Обновить и повторить'}, status_code=409)
        me = prefs.setdefault(str(uid), {})
        if not isinstance(me, dict):
            prefs[str(uid)] = me = {}
        me['shared_order'] = ids
        env['_write_json'](env['_UI_PREFS_PATH'], prefs)
        return {'ok': True, 'ids': ids}
