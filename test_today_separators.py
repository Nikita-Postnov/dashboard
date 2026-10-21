# Постнов Никита
# Проверяем серверное сохранение порядка и видимости разделителей.
from test_creation_attachments import attachment_client
from test_workspace_api import workspace


def test_today_separators_save_and_restore(workspace):
    (client, *_), _, _ = workspace
    before = client.get('/api/workspace/preferences').json()

    today = {
        'order': ['reminders', 'separator1', 'todos',
                  'separator2', 'ocr', 'separator3'],
        'hidden': ['separator2', 'separator3'],
        'compact': False,
    }

    response = client.put(
        '/api/workspace/preferences',
        json={'today': today, 'version': before['version']},
    )
    assert response.status_code == 200, response.text
    assert response.json()['today'] == today

    restored = client.get('/api/workspace/preferences').json()
    assert restored['today'] == today
