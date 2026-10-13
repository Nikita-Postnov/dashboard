import base64
import concurrent.futures
import io
import json
import subprocess
import threading
from pathlib import Path
from types import SimpleNamespace

import pymupdf
import pytest
from PIL import Image
import attachment_text as A
import colleague_import as C
import document_ocr as O


def test_pdf_timeout_is_bounded_and_never_exposes_the_decoder_command(tmp_path, monkeypatch):
    path=tmp_path/'contacts.pdf';path.write_bytes(b'%PDF-1.4')
    calls=[]
    def timeout(command,**kw):
        calls.append(kw['timeout']);raise subprocess.TimeoutExpired(command,kw['timeout'])
    monkeypatch.setattr(O.subprocess,'run',timeout)
    for prepare in (lambda:C.prepare(path,'.pdf',1,3),lambda:A.prepare(path,1,3)):
        with pytest.raises(ValueError) as error:prepare()
        text=str(error.value)
        assert 'одну страницу' in text and 'Command' not in text and str(path) not in text
    assert calls==[120,120]


def test_attachment_and_colleague_decoding_share_one_preparation_slot(monkeypatch):
    entered=threading.Event();release=threading.Event();second=threading.Event();calls=[]
    def decode(command,**kw):
        calls.append(command)
        if len(calls)==1:
            entered.set();assert release.wait(3)
        else:second.set()
        return SimpleNamespace(returncode=0,stdout=b'{"text":"Ready"}')
    monkeypatch.setattr(O.subprocess,'run',decode)
    with concurrent.futures.ThreadPoolExecutor(max_workers=2) as pool:
        first=pool.submit(O.worker,['first'],45);assert entered.wait(2)
        later=pool.submit(O.worker,['second'],45)
        try:assert not second.wait(.05)
        finally:release.set()
        assert first.result()==later.result()=={'text':'Ready'}
    assert calls==[['first'],['second']]


def test_three_scanned_pdf_pages_keep_order_edges_and_bounded_tiles(tmp_path):
    path=tmp_path/'scans.pdf'
    with pymupdf.open() as doc:
        for n in range(3):
            im=Image.new('RGB',(900,4500),'white')
            from PIL import ImageDraw
            draw=ImageDraw.Draw(im);draw.rectangle((0,0,899,59),fill='red');draw.rectangle((0,4440,899,4499),fill='blue')
            draw.text((40,100),f'Contact page {n+1}',fill='black')
            raw=io.BytesIO();im.save(raw,format='PNG');page=doc.new_page(width=300,height=1500);page.insert_image(page.rect,stream=raw.getvalue())
            if n==2:page.set_rotation(90)
        doc.save(path,deflate=True)
    result=C.prepare(path,'.pdf',1,3)
    assert [p['page'] for p in result['pages']]==[1,2,3]
    for page in result['pages']:
        tiles=[Image.open(io.BytesIO(base64.b64decode(b))) for b in page['images']]
        assert all(t.width<=O.WIDTH and t.height<=O.HEIGHT+1 for t in tiles)
        if page['page']==3:
            assert len(tiles)==1
            r,g,b=tiles[0].getpixel((10,tiles[0].height//2));assert b>200 and r<25 and g<25
            r,g,b=tiles[0].getpixel((tiles[0].width-10,tiles[0].height//2));assert r>200 and b<25 and g<25
            continue
        assert len(tiles)==2
        r,g,b=tiles[0].getpixel((450,10));assert r>200 and g<25 and b<25
        r,g,b=tiles[-1].getpixel((450,tiles[-1].height-10));assert b>200 and r<25 and g<25


def test_pdf_opens_from_file_without_full_python_byte_copies(tmp_path,monkeypatch):
    import resource
    path=tmp_path/'text.pdf'
    with pymupdf.open() as doc:
        doc.new_page().insert_text((30,30),'Ordinary digital document');doc.save(path,deflate=True)
    monkeypatch.setattr(resource,'setrlimit',lambda *a:None)
    monkeypatch.setattr(Path,'read_bytes',lambda *a:pytest.fail('PDF must not be copied into a Python bytes buffer'))
    result=O.prepare_file(path,1,1,max_text=20000)
    assert result['pages'][0]['text']=='Ordinary digital document'
