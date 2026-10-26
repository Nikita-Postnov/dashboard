"""Операции корзины с компенсацией ошибок сохранения исходных данных."""
import copy

class TrashConflict(RuntimeError):
    pass

def delete_note(store, owner_uid, note_id, read_notes, write_notes, owned):
    # Постнов Никита
    # Архивируем запись до изменения основного JSON.
    notes = read_notes()
    matches = [item for item in notes if isinstance(item, dict)
               and item.get("id") == note_id and owned(item, owner_uid)]
    if len(matches) != 1:
        raise TrashConflict("Заметка отсутствует или неоднозначна")
    victim = copy.deepcopy(matches[0])
    trash_id = store.put(owner_uid, "note", victim)
    updated = [item for item in notes if item is not matches[0]]
    try:
        write_notes(updated)
    except Exception:
        # Постнов Никита
        # Основная запись осталась; не показываем ложное удаление в корзине.
        store.discard(owner_uid, trash_id)
        raise
    return trash_id

def restore_note(store, owner_uid, trash_id, read_notes, write_notes, owned):
    # Постнов Никита
    # Проверяем владельца и конфликт ID до изменения основного JSON.
    entry = store.get(owner_uid, trash_id)
    if entry is None or entry[0] != "note":
        raise TrashConflict("Запись не найдена в корзине")
    victim = copy.deepcopy(entry[1])
    if not owned(victim, owner_uid):
        raise TrashConflict("Владелец записи не совпадает")
    notes = read_notes()
    if any(isinstance(item, dict) and item.get("id") == victim["id"]
           and owned(item, owner_uid) for item in notes):
        raise TrashConflict("Идентификатор уже занят")
    notes.append(victim)
    notes.sort(key=lambda item: item.get("id", 0)
               if isinstance(item, dict) else 0)
    write_notes(notes, restored=(victim.get("record_uid"),)
                if victim.get("record_uid") else ())
    if not store.mark_restored(owner_uid, trash_id):
        # Восстановленная запись уже сохранена, не повторяем запись.
        raise TrashConflict("Состояние корзины изменилось")
    return victim
