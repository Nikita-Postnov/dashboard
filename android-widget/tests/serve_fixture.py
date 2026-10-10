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
s.USERS_PATH = data / 'users.json'; s.USERS_PATH.write_text(json.dumps({'111': {'name': 'Fixture'}}))
lid = s.create_list(111, 'Купить вместе')
s.add_items(lid, 111, ['Молоко', 'Хлеб'])


@D.app.get('/fixture')
def state():
    return {'ok': True, 'list_id': lid, 'items': s.list_detail(lid, 111)['items']}


@D.app.post('/fixture/{action}')
def change(action: str):
    if action == 'add': s.add_items(lid, 111, ['Кофе'])
    elif action == 'revoke':
        with s._connect() as db: db.execute('UPDATE widget_devices SET revoked=1')
    else: raise ValueError('unknown fixture action')
    return {'ok': True}


if __name__ == '__main__':
    import uvicorn
    uvicorn.run(D.app, host='127.0.0.1', port=int(os.environ.get('WIDGET_TEST_PORT', '8444')),
                ssl_certfile=str(data / 'ca.pem'), ssl_keyfile=str(data / 'ca.key'), access_log=False)
