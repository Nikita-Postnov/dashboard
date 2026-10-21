# Постнов Никита
# Проверяем сохранение настроек всех 13 разделителей.
from test_creation_attachments import attachment_client
from test_workspace_api import workspace


def test_thirteen_separators_can_be_saved(workspace):
    (client, *_), _, _ = workspace
    before = client.get('/api/workspace/preferences').json()

    today = {
        'order': ['ocr'] + [
            f'separator{i}' for i in range(1, 14)
        ] + ['reminders', 'todos'],
        'hidden': ['separator2', 'separator5', 'separator13'],
        'compact': False,
    }

    response = client.put(
        '/api/workspace/preferences',
        json={'today': today, 'version': before['version']},
    )
    assert response.status_code == 200, response.text
    assert client.get(
        '/api/workspace/preferences'
    ).json()['today'] == today


def test_old_settings_remain_compatible(workspace):
    (client, *_), _, _ = workspace
    before = client.get('/api/workspace/preferences').json()

    today = {
        'order': ['separator1', 'reminders', 'todos'],
        'hidden': ['separator2', 'separator3'],
        'compact': True,
    }

    response = client.put(
        '/api/workspace/preferences',
        json={'today': today, 'version': before['version']},
    )
    assert response.status_code == 200, response.text
    assert response.json()['today'] == today
