"""Редактирование ранее недоступных типов записей NPCore.

#НП: Новые обработчики сохраняют существующие JSON-форматы без миграции.
"""
import math
from pathlib import Path

from fastapi import Request
from fastapi.responses import JSONResponse



def error(status, message, **extra):
    return JSONResponse(status_code=status, content={"ok": False, "error": message, **extra})


def clean_name(value, maximum=120):
    if not isinstance(value, str):
        return None
    name = value.strip()
    if not name or len(name) > maximum or any(ord(char) < 32 for char in name):
        return None
    return name


def register(app, env):
    @app.get("/miniapp/record-edit.js")
    async def record_edit_script(request: Request):
        return env["_app_html_response"](
            request, str(Path(__file__).with_name("miniapp_record_edit.js")),
            media_type="application/javascript; charset=utf-8", cache="no-cache",
        )

    @app.patch("/api/time/{eid}")
    async def update_time_entry(eid: int, body: dict, request: Request):
        if eid < 1 or not isinstance(body, dict):
            return error(422, "Неверная запись")
        if "label" not in body and "sec" not in body:
            return error(422, "Нечего изменять")
        if "expected_label" not in body or "expected_sec" not in body:
            return error(422, "Обнови запись перед редактированием")
        path = env["_per_uid_path"](env["_TIME_PATH"])
        data = env["_time_load"]()
        matches = [entry for entry in data["items"] if isinstance(entry, dict) and entry.get("id") == eid]
        if not matches:
            return error(404, "Запись не найдена")
        if len(matches) > 1:
            return error(409, "Повторяются идентификаторы записей")
        entry = matches[0]
        if (body["expected_label"] != entry.get("label", "")
                or body["expected_sec"] != entry.get("sec", 0)):
            return error(409, "Запись изменена на другом устройстве. Обнови список", conflict=True)
        label = body.get("label", entry.get("label", ""))
        if not isinstance(label, str) or len(label.strip()) > 120 or any(ord(ch) < 32 for ch in label):
            return error(422, "Название: не более 120 символов")
        value = body.get("sec", entry.get("sec", 0))
        if type(value) is not int or not 0 <= value <= 366 * 86400:
            return error(422, "Длительность: от 0 до 366 суток, целое число секунд")
        end = entry.get("end")
        if type(end) is not int or end < value:
            return error(422, "У записи неверное время завершения")
        entry["label"] = label.strip()
        entry["sec"] = value
        entry["start"] = end - value
        env["_time_save"](data)
        return {"ok": True, "id": eid, "label": entry["label"], "sec": entry["sec"]}

    @app.patch("/api/map/places/{old_name}")
    async def update_saved_place(old_name: str, body: dict, request: Request):
        if not isinstance(body, dict):
            return error(422, "Неверные данные")
        new_name = clean_name(body.get("name"), 60)
        if not new_name:
            return error(422, "Название: от 1 до 60 символов")
        expected = body.get("expected")
        if not isinstance(expected, dict) or set(expected) != {"name", "lat", "lon", "label"}:
            return error(422, "Обнови сохранённые места перед правкой")
        path = env["_per_uid_path"](env["_PLACES_PATH"])
        items = env["_places_load"]()
        matches = [item for item in items if isinstance(item, dict)
                   and str(item.get("name", "")).casefold() == old_name.casefold()]
        if not matches:
            return error(404, "Место не найдено")
        if len(matches) > 1:
            return error(409, "Повторяются названия мест")
        entry = matches[0]
        if any(entry.get(key, "" if key == "label" else None) != expected[key]
               for key in ("name", "lat", "lon", "label")):
            return error(409, "Место изменено на другом устройстве", conflict=True)
        if any(item is not entry and isinstance(item, dict)
               and str(item.get("name", "")).casefold() == new_name.casefold() for item in items):
            return error(409, "Место с таким названием уже существует", conflict=True)
        try:
            lat = float(body.get("lat", entry.get("lat")))
            lon = float(body.get("lon", entry.get("lon")))
        except (TypeError, ValueError, OverflowError):
            return error(422, "Координаты должны быть числами")
        if not math.isfinite(lat) or not math.isfinite(lon) or not -90 <= lat <= 90 or not -180 <= lon <= 180:
            return error(422, "Координаты за пределами допустимого диапазона")
        label = body.get("label", entry.get("label", ""))
        if not isinstance(label, str) or len(label) > 500 or any(ord(ch) < 32 for ch in label):
            return error(422, "Описание места: до 500 символов")
        entry.update(name=new_name, lat=lat, lon=lon, label=label.strip())
        env["_write_json"](path, items)
        return {"ok": True, "item": entry}

    @app.patch("/api/users/{uid}")
    async def update_registered_user(uid: int, body: dict, request: Request):
        #НП: Учётная запись остаётся на прежнем Telegram ID, роли и доступ не меняются.
        if not isinstance(body, dict):
            return error(422, "Неверный запрос")
        name = clean_name(body.get("name"), 120)
        if not name:
            return error(422, "Имя должно содержать от 1 до 120 символов")
        old_name = body.get("expected_name")
        if not isinstance(old_name, str):
            return error(422, "Обнови список пользователей перед редактированием")
        registry = env["_users_read"]()
        key = str(uid)
        if key not in registry or not isinstance(registry[key], dict):
            return error(404, "Пользователь не найден")
        info = registry[key]
        if info.get("name", "") != old_name:
            return error(409, "Имя изменилось на другом устройстве", conflict=True)
        if info.get("name", "") == name:
            return {"ok": True, "id": uid, "name": name, "unchanged": True}
        info["name"] = name
        env["_users_write"](registry)
        return {"ok": True, "id": uid, "name": name}

    @app.post("/api/orders/edit")
    async def update_order_item(body: dict, request: Request):
        if not isinstance(body, dict):
            return error(422, "Неверные данные")
        name = clean_name(body.get("name"), 200)
        index = body.get("idx")
        value = clean_name(body.get("text"), 500)
        if not name or type(index) is not int or index < 0 or not value:
            return error(422, "Нужны название заказа, номер позиции и текст")
        if not isinstance(body.get("expected_text"), str):
            return error(422, "Обнови список перед редактированием")
        path = env["_ORDERS_PATH"]
        data = env["_read_json"](path)
        if not isinstance(data, dict):
            return error(503, "Неверный формат списка заказов")
        own = data.get(str(request.state.uid), {})
        rows = own.get(name) if isinstance(own, dict) else None
        if not isinstance(rows, list) or index >= len(rows) or not isinstance(rows[index], dict):
            return error(404, "Позиция не найдена")
        item = rows[index]
        if item.get("t", "") != body["expected_text"]:
            return error(409, "Позиция была изменена. Обнови список", conflict=True)
        item["t"] = value
        env["_write_json"](path, data)
        return {"ok": True, "text": value, "idx": index}
