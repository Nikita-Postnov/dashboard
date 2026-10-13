"""No fake save responses: browser workflow talks to the real signed API and isolated SQLite."""
import io
import json
import shutil
import socket
import subprocess
import threading
import time
from datetime import date
from pathlib import Path

import pytest
import uvicorn
from PIL import Image

import attachment_text
import dashboard as D
import receipt_ocr


def test_browser_recognize_save_and_reopen_real_http(monkeypatch,tmp_path):
    node=shutil.which('node')
    if not node:
        pytest.skip('Node.js required for browser integration')
    monkeypatch.setattr(D,'DB_PATH',str(tmp_path/'expenses.db'))
    monkeypatch.setattr(D,'_exp_today',lambda uid:date(2026,10,11))
    monkeypatch.setattr(D,'_verify_init_data',lambda value:111 if value=='uid:111' else None)
    monkeypatch.setattr(D,'_gate_uid_ok',lambda uid:uid==111)
    monkeypatch.setattr(attachment_text,'vision',lambda *args,**kwargs:('Магазин\n10.10.2026\nМолоко 100,00\nИТОГО 123,45 RUB','synthetic'))
    monkeypatch.setattr(receipt_ocr,'extract',lambda *args:{'merchant':'Магазин','day':'2026-10-10','amount':'123.45','currency':'RUB','items':[{'name':'Молоко','amount':'100'}]})
    image=tmp_path/'receipt.png';Image.new('RGB',(300,900),'white').save(image)
    with socket.socket() as sock:
        sock.bind(('127.0.0.1',0));port=sock.getsockname()[1]
    server=uvicorn.Server(uvicorn.Config(D.app,host='127.0.0.1',port=port,log_level='error',lifespan='off'))
    thread=threading.Thread(target=server.run,daemon=True);thread.start()
    try:
        for _ in range(100):
            if server.started:break
            time.sleep(.02)
        assert server.started
        result=subprocess.run([node,str(Path(__file__).with_name('receipt_http_integration.cjs')),f'http://127.0.0.1:{port}',str(image)],capture_output=True,text=True,timeout=45)
        assert result.returncode==0,result.stdout+result.stderr
        assert 'PASS: real receipt' in result.stdout
        with D._exp_db() as connection:
            assert connection.execute('SELECT COUNT(*) FROM expenses').fetchone()[0]==1
            details=json.loads(connection.execute('SELECT details FROM expense_receipts').fetchone()[0])
            assert details['reviewed'] is True and 'Молоко' in details['text']
    finally:
        server.should_exit=True;thread.join(5)
