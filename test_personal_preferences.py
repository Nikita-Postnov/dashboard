"""Preferences through authentication, validation and real atomic storage."""
import json

import pytest
from fastapi.testclient import TestClient

import dashboard as D


@pytest.fixture
def api(monkeypatch, tmp_path):
    path = tmp_path / 'prefs.json'
    path.write_text(json.dumps({str(D._ADMIN_USER_ID): {'tab_order': ['system', 'today'], 'details': {'shared-widget': False}}}))
    monkeypatch.setattr(D, '_UI_PREFS_PATH', str(path))
    monkeypatch.setattr(D, '_verify_init_data', lambda s: int(s[4:]) if s.startswith('uid:') else None)
    monkeypatch.setattr(D, '_gate_uid_ok', lambda uid: uid in (D._ADMIN_USER_ID, 333))
    client = TestClient(D.app)
    def call(method, path, body=None, uid=D._ADMIN_USER_ID):
        return client.request(method, path, json=body, headers={'X-Telegram-Init-Data': f'uid:{uid}'} if uid else {})
    call.path = path
    return call

def test_independent_fields_preserve_other_preferences_and_users(api):
    assert api('GET', '/api/ui_prefs').json()['personal'] == {'hidden_tabs': [], 'rest_seconds': 90}
    result = api('PATCH', '/api/ui_prefs/personal', {'hidden_tabs': ['map', 'map', 'game']})
    assert result.json()['personal']['hidden_tabs'] == ['map', 'game']
    assert api('PATCH', '/api/ui_prefs/personal', {'rest_seconds': 45}).status_code == 200
    data = api('GET', '/api/ui_prefs').json()
    assert data['personal'] == {'hidden_tabs': ['map', 'game'], 'rest_seconds': 45}
    assert data['tab_order'] == ['system', 'today'] and data['details'] == {'shared-widget': False}
    assert api('PATCH', '/api/ui_prefs/personal', {'rest_seconds': 120}, uid=333).status_code == 200
    assert api('GET', '/api/ui_prefs', uid=333).json()['personal'] == {'hidden_tabs': [], 'rest_seconds': 120}
    assert api('GET', '/api/ui_prefs').json()['personal']['rest_seconds'] == 45

@pytest.mark.parametrize('body', [{}, {'hidden_tabs': ['system']}, {'hidden_tabs': ['today']}, {'hidden_tabs': ['unknown']}, {'hidden_tabs': 'map'}, {'hidden_tabs': [None]}, {'rest_seconds': True}, {'rest_seconds': 0}, {'rest_seconds': 3601}, {'rest_seconds': 1.5}, {'rest_seconds': '90'}, {'unknown': 1}, {'hidden_tabs': ['map'], 'rest_seconds': 0}])
def test_invalid_patch_does_not_change_settings(api, body):
    before = api('GET', '/api/ui_prefs').json()
    assert api('PATCH', '/api/ui_prefs/personal', body).status_code == 422
    assert api('GET', '/api/ui_prefs').json() == before

def test_auth_and_owner_only_tabs(api):
    assert api('PATCH', '/api/ui_prefs/personal', {'rest_seconds': 30}, uid=None).status_code == 403
    assert api('PATCH', '/api/ui_prefs/personal', {'hidden_tabs': []}, uid=333).status_code == 403
    assert api('GET', '/api/ui_prefs', uid=333).json()['personal']['hidden_tabs'] == []

@pytest.mark.parametrize('seconds', [1, 59, 60, 3600])
def test_duration_boundaries(api, seconds):
    assert api('PATCH', '/api/ui_prefs/personal', {'rest_seconds': seconds}).json()['personal']['rest_seconds'] == seconds

def test_transport_never_calls_car_router(api, monkeypatch):
    monkeypatch.setattr(D, '_ors_key', lambda: pytest.fail('transport must not call ORS'))
    result = api('POST', '/api/map/route', {'profile': 'public-transport', 'points': [{'lat': 55, 'lon': 37}, {'lat': 56, 'lon': 38}]})
    assert result.status_code == 200 and result.json()['ok'] is False
    assert 'пересадки' in result.json()['error']


def test_old_hidden_today_is_restored_without_losing_other_settings(api):
    data = json.loads(api.path.read_text())
    data[str(D._ADMIN_USER_ID)]['personal'] = {'hidden_tabs': ['today', 'system', 'map'], 'rest_seconds': 45}
    api.path.write_text(json.dumps(data))
    prefs = api('GET', '/api/ui_prefs').json()
    assert prefs['personal'] == {'hidden_tabs': ['map'], 'rest_seconds': 45}
    assert prefs['tab_order'] == ['system', 'today']
    result = api('PATCH', '/api/ui_prefs/personal', {'rest_seconds': 60})
    assert result.json()['personal'] == {'hidden_tabs': ['map'], 'rest_seconds': 60}
    saved = json.loads(api.path.read_text())
    assert saved[str(D._ADMIN_USER_ID)]['personal']['hidden_tabs'] == ['map']
