import base64
import io
import wave
from unittest.mock import patch
from fastapi import FastAPI, HTTPException
from fastapi.testclient import TestClient
import test_companion_context
import desk_companion
import desk_link


def pcm(rate=16000, seconds=0.75):
    buff = io.BytesIO()
    with wave.open(buff, 'wb') as f:
        f.setnchannels(1)
        f.setsampwidth(2)
        f.setframerate(rate)
        f.writeframes(b'\x00\x00' * int(rate * seconds))
    return {'audio_b64': base64.b64encode(buff.getvalue()).decode('ascii')}


def client_for(transcribe=None, interpret=None):
    app = FastAPI()
    desk_companion.install(app, lambda: None, lambda uid: uid==17,
                           lambda uid: [], lambda uid, tid: {'ok':True},
                           lambda uid, text: {'ok':True}, lambda uid,messages:{'content':'test'},
                           transcribe=transcribe, interpret=interpret)
    return TestClient(app)


def test_no_auth_and_no_transcription():
    with patch.object(desk_link,'token_uid',side_effect=lambda store,token,allowed: 17 if token=='secret' else (_ for _ in ()).throw(HTTPException(401,'unauthorized'))):
        called=[]
        client=client_for(lambda uid,raw:called.append(uid) or 'Привет')
        assert client.post('/api/desk/voice',json=pcm()).status_code==401
        assert called == []


def test_recognition_and_ai_classification():
    with patch.object(desk_link,'token_uid',return_value=17):
        observed=[]
        def stt(uid, raw):
            observed.append(('stt',uid,len(raw)))
            return 'Создай задачу проверить отчёт'
        def ai(uid, text):
            observed.append(('ai',uid,text))
            return {'content':'{"intent":"task_create","text":"Проверить отчёт"}'}
        client=client_for(stt, ai)
        r=client.post('/api/desk/voice',headers={'Authorization':'Bearer secret'},json=pcm())
        assert r.status_code==200, r.text
        assert r.json()['text']=='Создай задачу проверить отчёт'
        assert r.json()['action']=={'intent':'task_create','text':'Проверить отчёт'}
        assert [x[0] for x in observed]==['stt','ai']


def test_rejects_corrupted_and_long_audio():
    with patch.object(desk_link,'token_uid',return_value=17):
        c=client_for(lambda uid,audio:'whatever')
        for data in ({'audio_b64':'x'*2000},pcm(seconds=0.1),pcm(seconds=21),pcm(rate=8000)):
            assert c.post('/api/desk/voice',json=data).status_code==422


def test_transcription_failure_fails_explicitly():
    with patch.object(desk_link,'token_uid',return_value=17):
        client=client_for(lambda uid,audio:'')
        r=client.post('/api/desk/voice',json=pcm())
        assert r.status_code==503


def test_voice_diagnostic_proxy_failure_is_explained():
    with patch.object(desk_link, 'token_uid', return_value=17):
        client = client_for(
            lambda uid, audio: {'ok': False, 'code': 'proxy',
                                'error': 'secret internal proxy url'},
        )
        response = client.post('/api/desk/voice', json=pcm())
        assert response.status_code == 503
        assert 'VPN-прокси NPCore' in response.json()['detail']
        assert 'secret' not in response.text


def test_voice_diagnostic_success_keeps_existing_intent():
    with patch.object(desk_link, 'token_uid', return_value=17):
        client = client_for(
            lambda uid, audio: {'ok': True, 'text': 'Создай задачу проверить отчет'},
            lambda uid, phrase: {'content': '{"intent":"task_create","text":"Проверить отчет"}'},
        )
        response = client.post('/api/desk/voice', json=pcm())
        assert response.status_code == 200
        assert response.json()['action']['intent'] == 'task_create'
        assert response.json()['text'] == 'Создай задачу проверить отчет'


def test_voice_diagnostic_rate_limit_is_429():
    with patch.object(desk_link, 'token_uid', return_value=17):
        client = client_for(lambda uid, audio: {'ok': False, 'code': 'rate_limit'})
        response = client.post('/api/desk/voice', json=pcm())
        assert response.status_code == 429
        assert 'Groq' in response.json()['detail']


def test_voice_diagnostic_empty_stays_error():
    with patch.object(desk_link, 'token_uid', return_value=17):
        client = client_for(lambda uid, audio: {'ok': True, 'text': '   '})
        response = client.post('/api/desk/voice', json=pcm())
        assert response.status_code == 503



def test_openrouter_voice_credit_failure_is_reported_safely():
    with patch.object(desk_link, 'token_uid', return_value=17):
        client = client_for(
            lambda uid, audio: {'ok': False, 'code': 'or_credits',
                                'error': 'internal private error'},
        )
        response = client.post('/api/desk/voice', json=pcm())
        assert response.status_code == 503
        assert 'OpenRouter' in response.json()['detail']
        assert 'средств' in response.json()['detail']
        assert 'private' not in response.text


def test_openrouter_voice_result_keeps_existing_intent():
    with patch.object(desk_link, 'token_uid', return_value=17):
        client = client_for(
            lambda uid, audio: {'ok': True, 'text': 'Проверь задачи',
                                'provider': 'openrouter'},
            lambda uid, phrase: {'content': '{"intent":"chat"}'},
        )
        response = client.post('/api/desk/voice', json=pcm())
        assert response.status_code == 200
        assert response.json()['text'] == 'Проверь задачи'



def test_local_vosk_failure_is_reported_without_private_details():
    with patch.object(desk_link, 'token_uid', return_value=17):
        client = client_for(
            lambda uid, audio: {'ok': False, 'code': 'local_timeout',
                                'error': 'private worker details'},
        )
        response = client.post('/api/desk/voice', json=pcm())
        assert response.status_code == 503
        assert 'Vosk' in response.json()['detail']
        assert 'private' not in response.text


def test_local_vosk_result_preserves_voice_intent():
    with patch.object(desk_link, 'token_uid', return_value=17):
        client = client_for(
            lambda uid, audio: {'ok': True, 'text': 'Создай задачу проверить отчёт',
                                'provider': 'vosk'},
            lambda uid, phrase: {'content': '{"intent":"task_create","text":"Проверить отчёт"}'},
        )
        response = client.post('/api/desk/voice', json=pcm())
        assert response.status_code == 200
        assert response.json()['text'] == 'Создай задачу проверить отчёт'
        assert response.json()['action']['intent'] == 'task_create'


def test_ai_failure_falls_back_to_read_only_chat():
    with patch.object(desk_link,'token_uid',return_value=17):
        client=client_for(lambda uid,audio:'Напомни позвонить',lambda uid,txt: {'content':'Ошибка AI'})
        r=client.post('/api/desk/voice',json=pcm())
        assert r.status_code==200
        assert r.json()['action']['intent']=='chat'


def test_done_id_must_be_in_transcription():
    allowed={'content':'{"intent":"task_done","id":55}'}
    assert desk_companion.voice_intent('Заверши задачу №55',allowed)['intent']=='task_done'
    assert desk_companion.voice_intent('Заверши задачу №5',allowed)['intent']=='chat'
    assert desk_companion.voice_intent('Привет',allowed)['intent']=='chat'


def test_quick_note_and_reminder_intents():
    note=desk_companion.voice_intent('Запиши заметку',{'content':'{"intent":"quick_save","mode":"note","text":"Заказать бетон"}'})
    assert note['mode']=='note'
    remind=desk_companion.voice_intent('Напомни завтра',{'content':'```json\n{"intent":"quick_save","mode":"auto","text":"завтра в 9 позвонить"}\n```'})
    assert remind['mode']=='auto'
