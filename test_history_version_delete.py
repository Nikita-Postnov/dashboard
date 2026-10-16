#НП: Проверяем удаление одной версии истории и сохранность остальных.
import pytest
from test_creation_attachments import attachment_client
from test_record_features import records


def test_delete_one_note_history_version(records):
    client, notes, *_ = records
    rid = 1
    for value in ('Версия 2', 'Версия 3'):
        response = client.put(f'/api/notes/{rid}', json={'text': value})
        assert response.status_code == 200, response.text

    url = f'/api/records/note/{rid}/history'
    history = client.get(url).json()
    assert len(history['versions']) >= 2

    selected = history['versions'][0]['version']
    preserved = history['versions'][1]['version']

    result = client.request(
        'DELETE', url,
        json={'version': selected, 'expected': history['revision']}
    )
    assert result.status_code == 200
    assert result.json()['deleted'] == selected

    updated = client.get(url).json()
    remaining = [v['version'] for v in updated['versions']]
    assert selected not in remaining
    assert preserved in remaining
    assert updated['current']['state']['text'] == 'Версия 3'

    #НП: Удалённая версия не должна появляться после нового сохранения.
    response = client.put(f'/api/notes/{rid}', json={'text': 'Версия 4'})
    assert response.status_code == 200

    history = client.get(url).json()
    assert selected not in [v['version'] for v in history['versions']]
    assert preserved in [v['version'] for v in history['versions']]


def test_delete_todo_history_version_and_conflicts(records):
    #НП: Проверяем историю задач, конфликты и сохранность записей.
    client, _, todos, *_ = records
    url = '/api/records/todo/1/history'

    assert client.put(
        '/api/todos/1',
        json={'text': 'Задача — версия 2', 'list': 'Работа'}
    ).json()['ok']

    assert client.put(
        '/api/todos/1',
        json={'text': 'Задача — версия 3', 'list': 'Работа'}
    ).json()['ok']

    history = client.get(url).json()
    assert len(history['versions']) >= 2

    selected = history['versions'][0]['version']
    preserved = history['versions'][1]['version']

    #НП: При устаревшей ревизии удаление отклоняется.
    assert client.put(
        '/api/todos/1',
        json={'text': 'Задача — версия 4', 'list': 'Работа'}
    ).json()['ok']

    response = client.request(
        'DELETE', url,
        json={'version': selected, 'expected': history['revision']}
    )
    assert response.status_code == 409

    current = client.get(url).json()

    #НП: С корректной ревизией удаляется одна выбранная версия.
    response = client.request(
        'DELETE', url,
        json={'version': selected, 'expected': current['revision']}
    )
    assert response.status_code == 200, response.text

    updated = client.get(url).json()
    versions = [v['version'] for v in updated['versions']]
    assert selected not in versions
    assert preserved in versions
    assert updated['current']['state']['text'] == 'Задача — версия 4'

    #НП: У пользователя 333 есть своя задача с ID 1.
    #НП: Проверяем запрет доступа на уникальном ID 2 пользователя 111.
    client.headers['X-Telegram-Init-Data'] = 'uid:333'
    response = client.request(
        'DELETE', '/api/records/todo/2/history',
        json={'version': preserved, 'expected': updated['revision']}
    )
    assert response.status_code == 404
