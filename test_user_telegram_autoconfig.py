import importlib.util
from pathlib import Path
import pytest

spec=importlib.util.spec_from_file_location("autoconfig",Path(__file__).parent/"scripts/autoconfigure_npcore_user_telegram.py")
C=importlib.util.module_from_spec(spec)
spec.loader.exec_module(C)

def test_environment_preferred_and_proxy():
    env={"api_id":"123456","api_hash":"a"*32,"ALL_PROXY":"socks5h://127.0.0.1:1086"}
    assert C.choose(env,[{"API_ID":"2222","API_HASH":"b"*32}])==("123456","a"*32,1086)

def test_literal_python_without_execution():
    source='import os\nAPI_ID=int(os.getenv("TG_API_ID","123456"))\nAPI_HASH="a"*32\nproxy=("socks5","127.0.0.1",1086)\nclient=TelegramClient("session", API_ID, API_HASH, proxy=proxy)\nraise RuntimeError("never execute")\n'
    values=C.python_values(source,{})
    assert C.choose({},values)==("123456","a"*32,1086)
    assert C.env_values('API_ID=123456\nAPI_HASH="'+"a"*32+'"\nSESSION=never_read\n')=={"API_ID":"123456","API_HASH":"a"*32}

def test_refuse_ambiguous_values_and_unsupported_proxy():
    with pytest.raises(C.ConfigError,match="AMBIGUOUS_API_CONFIG"):
        C.choose({},[{"API_ID":1,"API_HASH":"a"*32},{"API_ID":2,"API_HASH":"b"*32}])
    with pytest.raises(C.ConfigError,match="API_CONFIG_NOT_FOUND"):
        C.choose({},[])
    with pytest.raises(C.ConfigError,match="UNSUPPORTED_PROXY"):
        C.choose({"API_ID":1,"API_HASH":"a"*32,"ALL_PROXY":"socks5://example.invalid:1080"},[])
    assert C.proxychains_port("strict_chain\n[ProxyList]\nsocks5 127.0.0.1 1086\n")==1086
    with pytest.raises(C.ConfigError,match="AMBIGUOUS_PROXYCHAINS"):
        C.proxychains_port("[ProxyList]\nsocks5 127.0.0.1 1086\nsocks5 127.0.0.1 1087\n")

def test_literal_string_repeat_is_bounded_and_never_executes_calls():
    import ast
    def parse(value):
        return C.literal(ast.parse(value,mode="eval").body,{}, {})
    assert parse('"a"*32')=="a"*32
    assert parse('32*"b"')=="b"*32
    assert parse('"ab"*2048')=="ab"*2048
    for value in ('"ab"*2049','"a"*1000000000','"a"*(-1)','"a"*True','"a"*2.5','2*32','__import__("os").system("false")'):
        assert parse(value) is None
