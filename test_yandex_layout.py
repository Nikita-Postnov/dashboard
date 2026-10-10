"""Flatten the application folder with real Disk API requests and resumable failures."""
import asyncio
import subprocess
import sys
from types import SimpleNamespace

import httpx
import pytest
from fastapi import HTTPException

import yandex_disk as Y
from test_yandex_disk import storage, owner, add  # noqa: F401 -- shared fixture


def legacy(remote):
    remote.dirs = {Y.ROOT, Y.LEGACY_ROOT, Y.LEGACY_ROOT + '/Files',
                   Y.LEGACY_ROOT + '/Files/Фото', Y.LEGACY_ROOT + '/.uploads'}
    remote.files = {Y.LEGACY_ROOT + '/Files/Фото/семья.png': b'private picture',
                    Y.LEGACY_ROOT + '/Files/readme.txt': b'my text',
                    Y.LEGACY_ROOT + '/.uploads/interrupted': b'pending bytes'}


def run():
    return asyncio.run(Y.flatten('private-test-token'))


def test_existing_layout_remains_available_before_flatten(storage):
    api, remote, _ = storage; legacy(remote)
    response = api.get('/api/storage/yandex/list', headers=owner())
    assert response.status_code == 200
    assert add(api, 'new.txt', b'new').status_code == 200
    assert remote.files[Y.LEGACY_ROOT + '/Files/new.txt'] == b'new'
    assert Y.ROOT + '/Files' not in remote.dirs


@pytest.mark.parametrize('flat', [False, True])
def test_all_file_routes_use_the_selected_layout(storage, flat):
    api, remote, _ = storage; legacy(remote)
    if flat: run()
    root = Y.ROOT if flat else Y.LEGACY_ROOT
    assert api.get('/api/storage/yandex/raw', params={'path': 'readme.txt'}, headers=owner()).content == b'my text'
    assert api.post('/api/storage/yandex/mkdir', headers=owner(), json={'path': '', 'name': 'Новое'}).status_code == 200
    assert root + '/Files/Новое' in remote.dirs
    assert add(api, 'nested.txt', b'nested', 'Новое').status_code == 200
    assert remote.files[root + '/Files/Новое/nested.txt'] == b'nested'
    assert api.delete('/api/storage/yandex/delete', params={'path': 'Новое/nested.txt'}, headers=owner()).status_code == 200
    assert root + '/Files/Новое/nested.txt' not in remote.files


@pytest.mark.parametrize('lost_ack,async_move', [(False, False), (True, False), (False, True)])
def test_flatten_preserves_every_byte_and_is_idempotent(storage, lost_ack, async_move):
    api, remote, _ = storage; legacy(remote)
    expected = {Y.ROOT + path[len(Y.LEGACY_ROOT):]: data for path, data in remote.files.items()}
    remote.move_lost, remote.async_move = lost_ack, async_move
    assert run() is True
    assert remote.files == expected
    assert not any(path == Y.LEGACY_ROOT or path.startswith(Y.LEGACY_ROOT + '/') for path in remote.dirs | remote.files.keys())
    moves = [r for r in remote.requests if r.url.path.endswith('/resources/move')]
    assert len(moves) == 2 and all(r.url.params['overwrite'] == 'false' for r in moves)
    removals = [r for r in remote.requests if r.method == 'DELETE']
    assert len(removals) == 1 and removals[0].url.params['path'] == Y.LEGACY_ROOT
    assert removals[0].url.params['permanently'] == 'false'
    assert run() is False and remote.files == expected
    assert api.get('/api/storage/yandex/list', headers=owner()).status_code == 200
    assert api.get('/api/storage/yandex/raw', params={'path': 'readme.txt'}, headers=owner()).content == b'my text'
    assert add(api, 'new.txt', b'after move').status_code == 200
    assert remote.files[Y.ROOT + '/Files/new.txt'] == b'after move'


@pytest.mark.parametrize('name,kind', [('Files', 'dir'), ('.uploads', 'dir'), ('Files', 'file')])
def test_name_conflict_stops_before_any_move_or_delete(storage, name, kind):
    _api, remote, _ = storage; legacy(remote)
    if kind == 'dir': remote.dirs.add(Y.ROOT + '/' + name)
    else: remote.files[Y.ROOT + '/' + name] = b'do not overwrite'
    before = dict(remote.files)
    with pytest.raises(HTTPException) as error: run()
    assert error.value.status_code == 409 and remote.files == before
    assert not any(r.method in ('POST', 'PUT', 'DELETE') for r in remote.requests)


def test_partial_transfer_can_resume_and_uploads_use_moved_staging(storage, monkeypatch):
    api, remote, _ = storage; legacy(remote)
    handle = remote.handle
    async def fail_second(request):
        if request.url.path.endswith('/resources/move') and request.url.params.get('from') == Y.LEGACY_ROOT + '/Files':
            return httpx.Response(503, json={})
        return await handle(request)
    monkeypatch.setattr(remote, 'handle', fail_second)
    with pytest.raises(HTTPException): run()
    assert Y.ROOT + '/.uploads' in remote.dirs and Y.LEGACY_ROOT + '/Files' in remote.dirs
    assert Y.LEGACY_ROOT + '/.uploads' not in remote.dirs
    assert api.get('/api/storage/yandex/list', headers=owner()).status_code == 200
    assert add(api, 'after-error.txt', b'still works').status_code == 200
    assert remote.files[Y.LEGACY_ROOT + '/Files/after-error.txt'] == b'still works'
    assert Y.LEGACY_ROOT + '/.uploads' not in remote.dirs
    monkeypatch.setattr(remote, 'handle', handle)
    assert run() is True
    assert remote.files[Y.ROOT + '/Files/after-error.txt'] == b'still works'


def test_unknown_legacy_contents_are_not_deleted_or_moved(storage):
    _api, remote, _ = storage; legacy(remote)
    remote.files[Y.LEGACY_ROOT + '/other.json'] = b'unknown'
    before = dict(remote.files)
    with pytest.raises(HTTPException): run()
    assert remote.files == before
    assert not any(r.method in ('POST', 'DELETE') for r in remote.requests)


def test_late_content_prevents_legacy_folder_deletion(storage, monkeypatch):
    _api, remote, _ = storage; legacy(remote); handle = remote.handle
    async def concurrent(request):
        response = await handle(request)
        if request.url.path.endswith('/resources/move') and request.url.params.get('from') == Y.LEGACY_ROOT + '/Files':
            remote.files[Y.LEGACY_ROOT + '/concurrent.txt'] = b'keep me'
        return response
    monkeypatch.setattr(remote, 'handle', concurrent)
    with pytest.raises(HTTPException): run()
    assert remote.files[Y.LEGACY_ROOT + '/concurrent.txt'] == b'keep me'
    assert Y.LEGACY_ROOT in remote.dirs
    assert not any(r.method == 'DELETE' for r in remote.requests)


def test_two_data_roots_never_silently_hide_existing_files(storage):
    api, remote, _ = storage; legacy(remote)
    remote.dirs.add(Y.ROOT + '/Files')
    assert api.get('/api/storage/yandex/list', headers=owner()).status_code == 409
    assert add(api, 'new.txt', b'no').status_code == 409


def test_cli_refuses_live_dashboard_before_reading_credentials(monkeypatch):
    monkeypatch.setattr(sys, 'argv', ['yandex_disk.py', '--flatten'])
    monkeypatch.setattr(subprocess, 'run', lambda *a, **k: SimpleNamespace(stdout='active\n', returncode=0))
    monkeypatch.setattr(Y, 'load_config', lambda: pytest.fail('must check service before credentials'))
    assert Y.main() == 1


def test_connection_check_keeps_legacy_files_without_creating_a_second_root(storage):
    _api, remote, _ = storage; legacy(remote); before = dict(remote.files)
    asyncio.run(Y.check('private-test-token'))
    assert remote.files == before and Y.ROOT + '/Files' not in remote.dirs


def test_lost_ack_with_wrong_identity_does_not_delete_legacy_root(storage, monkeypatch):
    _api, remote, _ = storage; legacy(remote); remote.move_lost = True; handle = remote.handle
    async def altered(request):
        response = await handle(request)
        if request.method == 'GET' and request.url.params.get('path') == Y.ROOT + '/.uploads' and response.status_code == 200:
            data = response.json(); data['resource_id'] = 'different-resource'
            return httpx.Response(200, json=data)
        return response
    monkeypatch.setattr(remote, 'handle', altered)
    with pytest.raises(HTTPException) as error: run()
    assert error.value.status_code == 504 and Y.LEGACY_ROOT in remote.dirs
    assert remote.files[Y.LEGACY_ROOT + '/Files/readme.txt'] == b'my text'
    assert not any(r.method == 'DELETE' for r in remote.requests)
