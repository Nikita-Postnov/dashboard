from record_features import Records

def test_stage2_search_terms_steps_lists_and_account_scope():
    store = Records({})
    data = {
        11: [{'type': 'todo', 'id': 1, 'text': 'Отчёт', 'list': 'Работа',
              'subtasks': [{'text': 'Проверить чертёж'}], 'attachments': [{'name': 'report.pdf'}]}],
        22: [{'type': 'todo', 'id': 2, 'text': 'Чужой секрет', 'list': 'Личное'}],
    }
    store.collection = lambda uid, kind: data.get(uid, []) if kind == 'todo' else []
    assert [r['id'] for r in store.search(11, 'чертеж отчет работа')['todos']] == [1]
    assert [r['id'] for r in store.search(11, 'report.pdf проверить')['todos']] == [1]
    assert store.search(22, 'чертеж отчет')['todos'] == []
    assert store.search(11, 'чужой секрет')['todos'] == []
    assert store.search(11, 'отчет отсутствует')['todos'] == []
    assert store.search(11, 'отчет', {'attachments': 'no'})['todos'] == []
    assert store.search(11, 'отчет', {'kind': 'note'})['todos'] == []
