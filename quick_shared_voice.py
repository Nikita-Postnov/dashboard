"""Разбор адресной команды для общего списка."""

import re


_COMMAND = re.compile(
    r"^\s*(?:допиши(?:те)?|дописать|добавь(?:те)?|добавить|"
    r"дополни(?:те)?|дополнить)\s+"
    r"в\s+общий\s+список\s+(.+?)\s+"
    r"с\s+пользователем\s+(.+?)\s*:\s*(.+?)\s*$",
    re.IGNORECASE | re.DOTALL,
)


def _norm(value):
    return " ".join(str(value or "").casefold().split())


def parse_command(text):
    """Возвращает название, участника и текст либо None."""
    match = _COMMAND.fullmatch(str(text or ""))
    if not match:
        return None
    title, person, addition = (part.strip() for part in match.groups())
    if not all((title, person, addition)):
        return None
    return {
        "title": title,
        "person": person,
        "text": addition,
    }


def _name_forms(name):
    """Консервативные варианты творительного падежа."""
    value = _norm(name)
    forms = {value}

    if value.endswith("ия"):
        forms.add(value[:-2] + "ией")
    elif value.endswith("я"):
        forms.add(value[:-1] + "ей")
        forms.add(value[:-1] + "ёй")
    elif value.endswith("а"):
        forms.add(value[:-1] + "ой")
        forms.add(value[:-1] + "ою")
    elif value.endswith("й"):
        forms.add(value[:-1] + "ем")
    elif value.endswith("ь"):
        forms.add(value[:-1] + "ем")
        forms.add(value[:-1] + "ью")
    elif value and value[-1] in "бвгджзклмнпрстфхцчшщ":
        forms.add(value + "ом")
        forms.add(value + "ем")

    return forms


def match_lists(lists, title, person):
    """Возвращает все совпадения, не выбирая первое."""
    wanted_title = _norm(title)
    wanted_person = _norm(person)
    found = []

    for item in lists:
        if not isinstance(item, dict):
            continue
        if _norm(item.get("title")) != wanted_title:
            continue

        list_id = item.get("id")
        if type(list_id) is not int or list_id <= 0:
            continue

        members = item.get("members")
        if not isinstance(members, list):
            continue

        matching = [
            member for member in members
            if isinstance(member, dict)
            and member.get("status") == "active"
            and member.get("me") is False
            and type(member.get("uid")) is int
            and wanted_person in _name_forms(member.get("name"))
        ]

        for member in matching:
            found.append({
                "id": list_id,
                "title": item["title"],
                "kind": item.get("kind"),
                "participant_uid": member["uid"],
                "participant_name": member["name"],
            })

    return found
