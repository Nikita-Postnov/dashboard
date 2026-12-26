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


def test_search_exact_tag_date_and_numeric_text():
    store=Records({})
    store.collection=lambda uid,kind:[
        {'type':'todo','id':1,'text':'Отчёт 512','tags':['Работа'],'list':'Моё дело','created_at':'2026-12-20','plan_day':'2026-12-26','subtasks':[{'text':'Чертёж проверить'}]},
        {'type':'todo','id':2,'text':'Работа в отчёте','tags':['Работать'],'list':'Моё дело','created_at':'2026-12-26'},
    ] if kind=='todo' and uid==11 else []
    assert [x['id'] for x in store.search(11,'#работа 26.12.2026')['todos']]==[1]
    assert [x['id'] for x in store.search(11,'проверить чертеж',{'list':'МОЕ ДЕЛО'})['todos']]==[1]
    assert [x['id'] for x in store.search(11,'512')['todos']]==[1]
    match=store.search(11,'',{'after':'2026-12-26','before':'2026-12-26','kind':'todo'})['todos']
    assert match[0]['search_date_label']=='План' and match[1]['search_date_label']=='Создано'
    assert not store.search(22,'#работа')['todos']
