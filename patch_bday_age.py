#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
miniapp.html: показ возраста в карточке ДР (где birth_year заполнен).
Добавляет хелпер _bdayAge(day,month,year) + вывод "· N лет" в bday-when.
Идемпотентно, node --check снаружи.
"""
import os, tempfile

PATH = "/root/dashboard/miniapp.html"

# 1. Вывод возраста в строку bday-when (после when, внутри dateShort-блока)
ANCHOR = ("    const dateShort = b.day + ' ' + (MON_SH[b.month] || '');\n")
NEW = (
    "    const dateShort = b.day + ' ' + (MON_SH[b.month] || '');\n"
    "    const _age = _bdayAge(b.day, b.month, b.birth_year);\n"
    "    const _ageStr = _age !== null ? ' \\u00b7 ' + _age + ' ' + _bdayYearWord(_age) : '';\n"
)

# 2. вставка возраста в разметку: заменяем when-часть
ANCHOR2 = "      '<div class=\"bday-when\">' + dateShort + ' \\u00b7 ' + when + '</div>' +\n"
NEW2 = "      '<div class=\"bday-when\">' + dateShort + ' \\u00b7 ' + when + _ageStr + '</div>' +\n"

# 3. хелперы перед function renderBirthdays()
ANCHOR3 = "function renderBirthdays() {\n"
_helpers = [
    "function _bdayAge(day, month, year) {",
    "  // сколько человеку СЕЙЧАС полных лет; null если год не задан",
    "  if (!year || year < 1900) return null;",
    "  var now = new Date();",
    "  var age = now.getFullYear() - year;",
    "  // если ДР в этом году ещё не наступил — минус год",
    "  var m = now.getMonth() + 1, d = now.getDate();",
    "  if (month > m || (month === m && day > d)) age -= 1;",
    "  return age >= 0 && age < 150 ? age : null;",
    "}",
    "function _bdayYearWord(n) {",
    "  // склонение: 1 год, 2-4 года, 5+ лет (с учётом 11-14)",
    "  var a = Math.abs(n) % 100, b = a % 10;",
    "  if (a > 10 && a < 20) return '\\u043b\\u0435\\u0442';",
    "  if (b === 1) return '\\u0433\\u043e\\u0434';",
    "  if (b >= 2 && b <= 4) return '\\u0433\\u043e\\u0434\\u0430';",
    "  return '\\u043b\\u0435\\u0442';",
    "}",
    "function renderBirthdays() {",
]
NEW3 = "\n".join(_helpers) + "\n"


def main():
    src = open(PATH, encoding="utf-8").read()
    if "_bdayAge" in src:
        print("✓ возраст ДР уже есть — пропускаю.")
        return
    for name, a in (("ANCHOR", ANCHOR), ("ANCHOR2", ANCHOR2), ("ANCHOR3", ANCHOR3)):
        if src.count(a) != 1:
            raise SystemExit(f"❌ якорь {name} count={src.count(a)}")
    src = src.replace(ANCHOR3, NEW3, 1)   # хелперы (до renderBirthdays)
    src = src.replace(ANCHOR, NEW, 1)      # расчёт _age
    src = src.replace(ANCHOR2, NEW2, 1)    # вывод в разметку
    fd, tmp = tempfile.mkstemp(dir=os.path.dirname(PATH), suffix=".tmp")
    with os.fdopen(fd, "w", encoding="utf-8") as f:
        f.write(src)
    os.replace(tmp, PATH)
    os.chmod(PATH, 0o644)
    print("✅ miniapp.html: возраст в карточке ДР (где birth_year задан)")


if __name__ == "__main__":
    main()
