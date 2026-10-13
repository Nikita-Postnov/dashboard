import sqlite3
import pytest
from fastapi import HTTPException
import colleague_import as C
import colleagues


def row(name='Иван Иванов', **kw):
    return dict(name=name,position=kw.get('position','QA'),contact=kw.get('contact','+7 (123) 456-78-90'),notes=kw.get('notes','Кабинет 5'))


def seed(path, uid=1):
    return C.save(path,uid,{'request_id':'a'*32,'items':[row()]})['ids'][0]


def values(path,uid=1):
    with colleagues.connect(path) as db:
        return [dict(r) for r in db.execute('SELECT * FROM colleague_contacts WHERE uid=?',(uid,))]


def test_changed_card_requires_explicit_update_and_lost_reply_is_replayed(tmp_path):
    p=tmp_path/'db';rid=seed(p)
    with pytest.raises(HTTPException) as e:C.save(p,1,{'request_id':'b'*32,'items':[row(position='Разработчик')]})
    assert e.value.status_code==409
    body={'request_id':'c'*32,'items':[dict(row(position='Разработчик'),action='update',id=rid,version=1)]}
    result=C.save(p,1,body)
    assert result['updated']==1 and result['added']==0
    assert C.save(p,1,body)==result
    actual=values(p);assert len(actual)==1 and actual[0]['version']==2 and actual[0]['position']=='Разработчик'


def test_stale_edit_or_foreign_target_rolls_back_the_whole_import(tmp_path):
    p=tmp_path/'db';rid=seed(p);foreign=seed(p,2)
    for target,version,status in [(rid,99,409),(foreign,1,404)]:
        body={'request_id':'b'*32,'items':[dict(row('Новый',contact='new@example.test'),action='add'),dict(row(),action='update',id=target,version=version)]}
        with pytest.raises(HTTPException) as error:C.save(p,1,body)
        assert error.value.status_code==status
        assert len(values(p))==1


def test_same_name_can_be_added_separately_only_by_explicit_choice(tmp_path):
    p=tmp_path/'db';seed(p)
    result=C.save(p,1,{'request_id':'b'*32,'items':[dict(row(contact='other@example.test'),action='add',separate=True)]})
    assert result['added']==1 and len(values(p))==2
    assert len(C.matching_contacts(row(),values(p)))==2
    skipped=C.save(p,1,{'request_id':'c'*32,'items':[dict(row(),action='skip')]})
    assert skipped['skipped']==1


def test_normalized_phone_and_full_name_find_candidates_without_partial_guessing():
    old=[row('Семён  Иванов')]
    assert C.matching_contacts(row('СЕМЕН ИВАНОВ',contact=''),old)==old
    assert C.matching_contacts(row('Другое имя',contact='71234567890'),old)==old
    assert not C.matching_contacts(row('Иван',contact=''),old)


def test_one_card_cannot_be_overwritten_twice_in_one_import(tmp_path):
    p=tmp_path/'db';rid=seed(p)
    updates=[dict(row(position=value),action='update',id=rid,version=1) for value in ['A','B']]
    with pytest.raises(HTTPException):C.save(p,1,{'request_id':'b'*32,'items':updates})
    assert values(p)[0]['position']=='QA' and values(p)[0]['version']==1
