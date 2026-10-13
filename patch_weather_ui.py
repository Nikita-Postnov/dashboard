#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
miniapp.html: сетка прогноза на 7 дней в блоке погоды на «Сегодня».
Добавляет _wxIcon(code) + _wxForecastHtml(w) и вставляет сетку между
строкой сегодня/завтра и курсами. Идемпотентно, node --check снаружи.
"""
import os, tempfile

PATH = "/root/dashboard/miniapp.html"

# 1. вставка вызова сетки между _wt и _ratesLine
ANCHOR = (
    "      '<div style=\"font-size:12px;opacity:.55;margin-top:3px;\">' + _wt + '</div>'\n"
    "      + _ratesLine(d.rates) + '</div>';\n"
)
NEW = (
    "      '<div style=\"font-size:12px;opacity:.55;margin-top:3px;\">' + _wt + '</div>'\n"
    "      + _wxForecastHtml(w)\n"
    "      + _ratesLine(d.rates) + '</div>';\n"
)

# 2. функции перед 'var w = d.weather;' — вставим до renderToday? нет, до первого
#    использования. Якорь — начало функции-хоста. Проще: перед 'function _ratesLine'
ANCHOR_FN = "function _ratesLine("
_fn_lines = [
    "function _wxIcon(code) {",
    "  code = Number(code);",
    "  if (code === 0) return '\\u2600\\ufe0f';",
    "  if (code >= 1 && code <= 2) return '\\u26c5';",
    "  if (code === 3) return '\\u2601\\ufe0f';",
    "  if (code >= 45 && code <= 48) return '\\u{1f32b}\\ufe0f';",
    "  if (code >= 51 && code <= 57) return '\\u{1f327}\\ufe0f';",
    "  if (code >= 61 && code <= 67) return '\\u{1f327}\\ufe0f';",
    "  if (code >= 71 && code <= 77) return '\\u2744\\ufe0f';",
    "  if (code >= 80 && code <= 82) return '\\u{1f326}\\ufe0f';",
    "  if (code >= 85 && code <= 86) return '\\u{1f328}\\ufe0f';",
    "  if (code >= 95) return '\\u26c8\\ufe0f';",
    "  return '\\u{1f321}\\ufe0f';",
    "}",
    "function _wxForecastHtml(w) {",
    "  var fc = (w && w.forecast) || [];",
    "  if (!fc.length) return '';",
    "  var cells = fc.map(function (f) {",
    "    return '<div style=\"flex:0 0 auto;text-align:center;min-width:42px;padding:2px 0;\">'",
    "      + '<div style=\"font-size:11px;opacity:.6;\">' + escHtml(String(f.dow || '')) + '</div>'",
    "      + '<div style=\"font-size:17px;line-height:1.4;\">' + _wxIcon(f.code) + '</div>'",
    "      + '<div style=\"font-size:12px;font-weight:600;\">' + escHtml(String(f.max)) + '\\u00b0</div>'",
    "      + '<div style=\"font-size:11px;opacity:.5;\">' + escHtml(String(f.min)) + '\\u00b0</div>'",
    "      + '</div>';",
    "  }).join('');",
    "  return '<div style=\"display:flex;gap:4px;overflow-x:auto;margin-top:8px;"
    "padding-bottom:2px;-webkit-overflow-scrolling:touch;\">' + cells + '</div>';",
    "}",
    "function _ratesLine(",
]
NEW_FN = "\n".join(_fn_lines)


def main():
    src = open(PATH, encoding="utf-8").read()
    if "_wxForecastHtml" in src:
        print("✓ виджет недели уже есть — пропускаю.")
        return
    if src.count(ANCHOR) != 1:
        raise SystemExit(f"❌ якорь вставки count={src.count(ANCHOR)}")
    if src.count(ANCHOR_FN) < 1:
        raise SystemExit(f"❌ якорь _ratesLine не найден")
    src = src.replace(ANCHOR, NEW, 1)
    src = src.replace(ANCHOR_FN, NEW_FN, 1)  # первое вхождение = определение функции
    fd, tmp = tempfile.mkstemp(dir=os.path.dirname(PATH), suffix=".tmp")
    with os.fdopen(fd, "w", encoding="utf-8") as f:
        f.write(src)
    os.replace(tmp, PATH)
    os.chmod(PATH, 0o644)
    print("✅ miniapp.html: сетка прогноза на 7 дней")


if __name__ == "__main__":
    main()
