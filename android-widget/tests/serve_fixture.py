"""Local HTTPS fixture for instrumented tests; never run against production data."""
import json
import os
import sys
from pathlib import Path

root = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(root))
import dashboard as D

data = Path(os.environ['WIDGET_TEST_DIR']).resolve()
data.mkdir(parents=True, exist_ok=True)
D.DB_PATH = str(data / 'fixture.db')
D._SHARED_CORE_PATH = str(root.parent / 'telegram-bot' / 'shared_core.py')
D._shared_mod = None
D._verify_init_data = lambda text: 111 if text == 'fixture:111' else None
D._gate_uid_ok = lambda uid: uid == 111
s = D._shared()
s.USERS_PATH = data / 'users.json'; s.USERS_PATH.write_text(json.dumps({'111': {'name': 'Fixture'}, '222': {'name': 'Анна'}}))
lid = s.create_list(111, 'Купить вместе')
s.add_items(lid, 111, ['Молоко', 'Хлеб'])
lose_add_reply = False
refresh_unavailable = False


@D.app.middleware('http')
async def lost_reply(request, call_next):
    global lose_add_reply
    if refresh_unavailable and request.url.path == '/api/widget/list':
        from fastapi.responses import JSONResponse
        return JSONResponse({'ok': False, 'detail': 'Synthetic temporary outage'}, status_code=503)
    response = await call_next(request)
    if lose_add_reply and request.method == 'POST' and request.url.path == '/api/widget/items' and response.status_code == 200:
        lose_add_reply = False
        from fastapi.responses import JSONResponse
        return JSONResponse({'ok': False}, status_code=503)
    return response


@D.app.get('/fixture')
def state():
    return {'ok': True, 'list_id': lid, 'items': s.list_detail(lid, 111)['items']}


@D.app.post('/fixture/{action}')
def change(action: str):
    global lose_add_reply, refresh_unavailable
    if action == 'refresh-unavailable': refresh_unavailable = True
    elif action == 'refresh-available': refresh_unavailable = False
    elif action == 'add': s.add_items(lid, 111, ['Кофе'])
    elif action == 'manual-change':
        s.rename_list(lid,111,'Список после обновления')
        s.invite(lid,111,222); s.respond_invite(lid,222,True)
    elif action == 'lose-add-reply': lose_add_reply = True
    elif action == 'revoke':
        with s._connect() as db: db.execute('UPDATE widget_devices SET revoked=1')
    else: raise ValueError('unknown fixture action')
    return {'ok': True}


if __name__ == '__main__':
    import uvicorn
    uvicorn.run(D.app, host='127.0.0.1', port=int(os.environ.get('WIDGET_TEST_PORT', '8444')),
                ssl_certfile=str(data / 'ca.pem'), ssl_keyfile=str(data / 'ca.key'), access_log=True, lifespan='off')
