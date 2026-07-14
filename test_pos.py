"""POS-инструменты: TLV-парсер, справочник кодов/тегов, RRN-декодер."""
import sys, os, asyncio
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import dashboard as D


def test_tlv_basic_tags():
    """Простые теги разбираются: тег, длина, значение."""
    items = D._parse_tlv("9F2608A1B2C3D4E5F607089F270180")
    assert len(items) == 2
    assert items[0]["tag"] == "9F26"
    assert items[0]["len"] == 8
    assert items[0]["value"] == "A1B2C3D4E5F60708"
    assert "ARQC" in items[0]["name"]
    assert items[1]["tag"] == "9F27"
    assert items[1]["value"] == "80"


def test_tlv_single_byte_tag():
    """Однобайтовые теги (95, 9A) распознаются."""
    items = D._parse_tlv("950500000000009A03260714")
    tags = [i["tag"] for i in items]
    assert tags == ["95", "9A"]
    assert items[1]["value"] == "260714"


def test_tlv_ignores_spaces_and_case():
    """Пробелы и регистр не мешают."""
    a = D._parse_tlv("9f 26 08 a1b2c3d4 e5f60708")
    assert a[0]["tag"] == "9F26"
    assert a[0]["value"] == "A1B2C3D4E5F60708"


def test_tlv_nested_template():
    """Конструктивный тег (E1, бит 0x20) разбирается рекурсивно.

    E1 len=4 → внутри 9F27 len=1 val=80
    """
    items = D._parse_tlv("E1049F270180")
    assert items[0]["tag"] == "E1"
    assert items[0]["len"] == 4
    kids = items[0].get("children") or []
    assert len(kids) == 1
    assert kids[0]["tag"] == "9F27"
    assert kids[0]["value"] == "80"


def test_tlv_empty_and_garbage():
    """Мусор не роняет парсер."""
    assert D._parse_tlv("") == []
    assert isinstance(D._parse_tlv("ZZZZ"), list)


def test_tlv_endpoint():
    r = asyncio.run(D.api_pos_tlv({"data": "9F270180"}))
    assert r["ok"] is True
    assert r["items"][0]["tag"] == "9F27"

    bad = asyncio.run(D.api_pos_tlv({"data": ""}))
    assert bad["ok"] is False


def test_lookup_response_code():
    r = asyncio.run(D.api_pos_lookup("05"))
    codes = {c["code"] for c in r["codes"]}
    assert "05" in codes
    row = next(c for c in r["codes"] if c["code"] == "05")
    assert row["kind"] == "decline"


def test_lookup_approved_code_is_ok():
    r = asyncio.run(D.api_pos_lookup("00"))
    row = next(c for c in r["codes"] if c["code"] == "00")
    assert row["kind"] == "ok"
    assert "добрен" in row["desc"]


def test_lookup_emv_tag():
    r = asyncio.run(D.api_pos_lookup("9F26"))
    tags = {t["tag"] for t in r["tags"]}
    assert "9F26" in tags


def test_lookup_by_description():
    """Поиск по описанию, не только по коду."""
    r = asyncio.run(D.api_pos_lookup("средств"))
    descs = " ".join(c["desc"] for c in r["codes"])
    assert "средств" in descs.lower()


def test_rrn_valid():
    r = asyncio.run(D.api_pos_rrn("619500123456"))
    assert r["ok"] is True
    assert r["seq"] == "123456"
    assert len(r["layout"]) == 4


def test_rrn_wrong_length():
    r = asyncio.run(D.api_pos_rrn("123"))
    assert r["ok"] is False
    assert "12" in r["error"]


def test_rrn_warns_on_impossible_hour():
    """Если позиции 5-6 не похожи на час — честно предупреждаем, а не выдумываем."""
    r = asyncio.run(D.api_pos_rrn("512345678901"))
    assert r["ok"] is True
    assert r["warnings"], "нет предупреждения о нестандартной нарезке"
    assert "45" in r["hour"]


def test_rrn_has_disclaimer():
    """Всегда указываем, что формат RRN не стандартизирован."""
    r = asyncio.run(D.api_pos_rrn("619500123456"))
    assert "не закреплён стандартом" in r["note"]
