import concurrent.futures
import io
import json
from pathlib import Path
import sqlite3
import zipfile

from fastapi import HTTPException
import httpx
import openpyxl
import pytest
import colleague_import as C
from test_signed_account_isolation import signed_accounts, OWNER, OTHER
from test_auth_signatures import keys


def ai_response(items, warnings=None, finish='stop'):
    return httpx.Response(200, json={'choices':[{'finish_reason':finish,'message':{'content':json.dumps({'items':items,'warnings':warnings or []})}}]})


@pytest.mark.parametrize('extension,encoding,separator', [('.csv','utf-8-sig',';'),('.csv','cp1251',';'),('.tsv','utf-16','\t')])
def test_text_table_encoding_preserves_names_and_phone_prefixes(tmp_path, extension, encoding, separator):
    source = ('ФИО'+separator+'Телефон\nИванов Иван Иванович'+separator+'+7 (001) 123-45-67').encode(encoding)
    path = tmp_path / ('contacts'+extension);path.write_bytes(source)
    text = C.prepare(path,extension,1,1)['text']
    assert 'Иванов Иван Иванович' in text and '+7 (001) 123-45-67' in text
    assert json.loads(text.splitlines()[1]) == ['Иванов Иван Иванович','+7 (001) 123-45-67']


def test_xlsx_reads_all_sheets_and_preserves_formatted_leading_zeroes(tmp_path):
    book=openpyxl.Workbook();first=book.active;first.title='Инженеры'
    first.append(['ФИО','Телефон']);first.append(['Иванов И. И.',123]);first['B2'].number_format='000000'
    second=book.create_sheet('QA');second.append(['Петрова Анна','anna@example.test']);
    path=tmp_path/'contacts.xlsx';book.save(path);book.close()
    text=C.prepare(path,'.xlsx',1,1)['text']
    assert 'Инженеры' in text and 'QA' in text and 'Петрова Анна' in text
    assert '000123' in text and 'anna@example.test' in text


def test_legacy_xls_preserves_names_and_phone_number_format(tmp_path):
    import struct
    record=lambda opcode,data:struct.pack('<HH',opcode,len(data))+data
    bof=lambda typ:record(0x809,struct.pack('<HHHHII',0x600,typ,0x0dbb,0x07cc,0,6))
    name=b'Contacts'
    xf=record(0xe0,struct.pack('<HH',0,164)+b'\0'*16)
    fmt=record(0x41e,struct.pack('<HHB',164,6,0)+b'000000')
    bound=lambda offset:record(0x85,struct.pack('<IBBB',offset,0,0,len(name))+b'\0'+name)
    eof=record(0xa,b'')
    prefix=bof(5)+fmt+xf+bound(0)+eof
    prefix=bof(5)+fmt+xf+bound(len(prefix))+eof
    label=lambda row,col,text:record(0x204,struct.pack('<HHHHB',row,col,0,len(text),1)+text.encode('utf-16le'))
    sheet=bof(0x10)+record(0x200,struct.pack('<IIHHH',0,2,0,2,0))+label(0,0,'ФИО')+label(0,1,'Телефон')+label(1,0,'Иванов Иван')+record(0x203,struct.pack('<HHHd',1,1,0,123))+eof
    path=tmp_path/'contacts.xls';path.write_bytes(prefix+sheet)
    text=C.prepare(path,'.xls',1,1)['text']
    assert 'Иванов Иван' in text and '000123' in text


def test_docx_keeps_table_cells_together(tmp_path):
    xml='''<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>
    <w:p><w:r><w:t>Коллеги отдела</w:t></w:r></w:p><w:tbl><w:tr>
    <w:tc><w:p><w:r><w:t>Иванов Иван</w:t></w:r></w:p></w:tc>
    <w:tc><w:p><w:r><w:t>Тестировщик</w:t></w:r></w:p></w:tc>
    <w:tc><w:p><w:r><w:t>00123</w:t></w:r></w:p></w:tc></w:tr></w:tbl></w:body></w:document>'''
    path=tmp_path/'contacts.docx'
    with zipfile.ZipFile(path,'w') as doc:doc.writestr('word/document.xml',xml)
    text=C.prepare(path,'.docx',1,1)['text']
    assert json.loads(text.splitlines()[1]) == ['Иванов Иван','Тестировщик','00123']


@pytest.mark.parametrize('filename,raw', [('broken.xlsx',b'bad zip'),('contacts.xls',b'bad spreadsheet'),('contacts.txt',b''),('contacts.txt',b'a'*(C.MAX_TEXT+1))])
def test_bad_or_excessive_document_is_rejected(tmp_path, filename, raw):
    path=tmp_path/filename;path.write_bytes(raw)
    with pytest.raises(ValueError):C.prepare(path,path.suffix,1,1)


def test_image_uses_transcription_then_field_mapping_and_removes_source(monkeypatch):
    paths=[]
    def prepare(path,*args):
        paths.append(path);assert path.read_bytes()==b'image'
        return {'pages':[{'images':['test-image']}],'total_pages':1}
    monkeypatch.setattr(C,'prepare',prepare)
    monkeypatch.setattr(C.attachment_text,'vision',lambda images,env:('Иванов Иван; QA; 00123','test'))
    def complete(messages, env, **options):
        assert messages[0]['content']==C.PROMPT and messages[1]['content']=='Иванов Иван; QA; 00123'
        return options['parser'](ai_response([{'name':'Иванов Иван','position':'QA','contact':'00123','notes':'Отдел: QA'}])), 'test'
    monkeypatch.setattr(C.attachment_text,'complete',complete)
    result=C.recognize(b'image','photo.jpg',1,1,{})
    assert result['items'][0]['contact']=='00123'
    assert not paths[0].exists()


def test_actual_pdf_selected_pages_are_reported_and_source_is_deleted(tmp_path, monkeypatch):
    import pymupdf
    document=pymupdf.open()
    for text in ('First Person','Second Person','Third Person'):
        page=document.new_page();page.insert_text((50,50),text)
    raw=document.tobytes();document.close()
    seen=[]
    def complete(messages,env,**options):
        seen.append(messages[1]['content'])
        return options['parser'](ai_response([{'name':'Second Person'}])), 'test'
    monkeypatch.setattr(C.attachment_text,'complete',complete)
    result=C.recognize(raw,'contacts.pdf',2,2,{})
    assert 'Second Person' in seen[0] and 'First Person' not in seen[0]
    assert result['warnings']==['Распознаны страницы 2–2 из 3']


@pytest.mark.parametrize('response', [ai_response([{'name':False}]),ai_response([{'name':'x'*151}]),ai_response([{'name':'Иван'}],finish='length'),ai_response([{'name':'Иван'}]*101)])
def test_partial_or_invalid_ai_response_never_becomes_a_partial_import(response):
    with pytest.raises(ValueError):C.parse_ai(response)


def body(token='a'*32, name='Иванов Иван'):
    return {'request_id':token,'items':[{'name':name,'contact':'00123','position':'QA','notes':'Отдел: разработка'}]}


def test_atomic_retry_skip_exact_duplicates_and_keep_other_account_separate(tmp_path):
    path=tmp_path/'db.sqlite'
    first=C.save(path,1,body());assert first['added']==1
    assert C.save(path,1,body())==first
    assert C.save(path,1,body('b'*32))['skipped']==1
    assert C.save(path,2,body())['added']==1
    with pytest.raises(HTTPException) as e:C.save(path,1,body(name='Другой'))
    assert e.value.status_code==409
    with pytest.raises(HTTPException):C.save(path,1,{'request_id':'c'*32,'items':[{'name':'Новый'},{'name':''}]})
    with sqlite3.connect(path) as db:
        assert db.execute('SELECT count(*) FROM colleague_contacts').fetchone()[0]==2
        db.execute('DELETE FROM colleague_contacts WHERE id=?', (first['ids'][0],))
    assert C.save(path,1,body())==first  # A retry never restores a deleted contact.
    with sqlite3.connect(path) as db:assert db.execute('SELECT count(*) FROM colleague_contacts WHERE uid=1').fetchone()[0]==0


def test_concurrent_retry_inserts_each_contact_once(tmp_path):
    path=tmp_path/'db.sqlite'
    with concurrent.futures.ThreadPoolExecutor(max_workers=4) as pool:
        results=list(pool.map(lambda _:C.save(path,1,body()),range(4)))
    assert results==[results[0]]*4
    with sqlite3.connect(path) as db:assert db.execute('SELECT count(*) FROM colleague_contacts').fetchone()[0]==1


def test_signed_preview_is_read_only_then_bulk_save_uses_verified_identity(signed_accounts, tmp_path, monkeypatch):
    import dashboard as D
    monkeypatch.setattr(D,'DB_PATH',str(tmp_path/'db.sqlite'))
    seen=[]
    def recognize(raw,filename,start,end,env):
        seen.append((raw,filename,start,end));return {'items':body()['items'],'warnings':[]}
    monkeypatch.setattr(C,'recognize',recognize)
    client,_,_,proof=signed_accounts
    other={'X-Telegram-Init-Data':proof(OTHER)};owner={'X-Telegram-Init-Data':proof(OWNER)}
    assert client.post('/api/colleagues/import/recognize',files={'file':('contacts.txt',b'data')}).status_code==403
    assert seen==[]
    response=client.post('/api/colleagues/import/recognize',headers=other,files={'file':('contacts.csv',b'name;phone')})
    assert response.json()['items']==body()['items'] and response.headers['cache-control']=='no-store'
    assert client.get('/api/colleagues',headers=other).json()['items']==[]
    result=client.post('/api/colleagues/import/save',headers=other,json=dict(body(),uid=OWNER)).json()
    assert result['added']==1
    assert client.get('/api/colleagues',headers=owner).json()['items']==[]
    assert client.post('/api/colleagues/import/save',headers=other,json=body()).json()==result
    assert client.post('/api/colleagues/import/recognize',headers=other,files={'file':('contacts.exe',b'data')}).status_code==422
    assert len(seen)==1
    assert not any(slot[1]=='colleague-import' for slot in C.attachment_text.RUNNING)


def test_preview_rejects_oversize_before_ai(signed_accounts,tmp_path,monkeypatch):
    client,_,_,proof=signed_accounts
    monkeypatch.setattr(C,'MAX_BYTES',10)
    monkeypatch.setattr(C,'recognize',lambda *args:pytest.fail('AI must not run'))
    result=client.post('/api/colleagues/import/recognize',headers={'X-Telegram-Init-Data':proof(OTHER)},files={'file':('contacts.txt',b'x'*11)})
    assert result.status_code==413
