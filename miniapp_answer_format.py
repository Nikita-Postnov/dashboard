"""Соблюдение формата ответа в чате GPT NPCore MiniApp.

Общие правила действуют для Groq и для всех резервных моделей OpenRouter.
Дополнительная проверка применяется только при явной просьбе пользователя.
"""
from __future__ import annotations

import re


_BASE_PROMPT = (
    "Ты — полезный ИИ-ассистент NPCore. Отвечай ясно, точно и по делу на русском языке. "
    "Используй Markdown, когда он улучшает понимание. "
    "Соблюдай требования к формату в последнем сообщении пользователя. "
    "В контексте NPCore выражение «резервирование ИИ» обычно означает "
    "автоматическое переключение между ИИ-провайдерами при сбое; "
    "не путай его с бронированием мест, если пользователь не говорит о бронировании явно. "
    "Не добавляй приветствий, вводных фраз или необязательных уточняющих вопросов, "
    "когда вопрос уже понятен."
)
_ONE_SENTENCE = re.compile(
    r"(?:\bодним\s+предложением\b|\bв\s+одном\s+предложении\b|"
    r"\bодно\s+предложение\b|\b(?:ровно\s+)?1\s+предложени(?:е|ем)\b|"
    r"\bодной\s+фразой\b|\bв\s+одну\s+фразу\b)",
    re.IGNORECASE,
)
_SHORT = re.compile(r"\b(?:кратко|коротко|покороче|лаконично|сжато)\b", re.IGNORECASE)
_ONLY_RESULT = re.compile(
    r"\b(?:без\s+(?:лишних\s+)?(?:пояснений|объяснений|комментариев)|"
    r"только\s+(?:ответ|результат|перевод|код)|ничего\s+лишнего)\b",
    re.IGNORECASE,
)
_EXPLICIT_ITEMS = re.compile(
    r"\b(?:перечисли|список\s+из|назови\s+\d+|"
    r"\d+\s+(?:пункт\w*|причин\w*|вариант\w*|шаг\w*|пример\w*))\b",
    re.IGNORECASE,
)
_LEADING_FILLER = re.compile(
    r"^(?:(?:привет|здравствуйте|конечно|разумеется|безусловно|хорошо)"
    r"\s*[!,.:\u2014-]+\s*|"
    r"(?:вот\s+(?:краткий\s+)?(?:ответ|объяснение|результат)|краткий\s+ответ)"
    r"\s*:\s*)",
    re.IGNORECASE,
)
_MARKDOWN_PREFIX = re.compile(r"^(?:#{1,6}\s+|[-*•]\s+|\d+[.)]\s+)")
_SENTENCE_EDGE = re.compile(r"[.!?][\"»”']?\s+(?=[«\"А-ЯЁA-Z0-9])")
_ABBREVIATIONS = ("г.", "т. д.", "т. п.", "см.", "стр.", "рис.", "им.", "др.")


def _latest_user(messages):
    for message in reversed(messages):
        if isinstance(message, dict) and message.get("role") == "user":
            value = message.get("content")
            if isinstance(value, str):
                return value
    return ""


def _mode(messages):
    prompt = _latest_user(messages)
    one = bool(_ONE_SENTENCE.search(prompt))
    short = bool(_SHORT.search(prompt))
    only = bool(_ONLY_RESULT.search(prompt))
    listed = bool(_EXPLICIT_ITEMS.search(prompt))
    return one, short, only, listed


def prepare_messages(messages):
    """Формирует системную инструкцию по последнему запросу без подмены истории."""
    one, short, only, listed = _mode(messages)
    rules = [_BASE_PROMPT]
    if one:
        rules.append(
            "Обязательное ограничение: ответ должен содержать ровно одно законченное "
            "предложение. Без приветствия, заголовка, списков и второго предложения."
        )
    elif short:
        if listed:
            rules.append(
                "Пользователь просит краткость и конкретные элементы списка. "
                "Перечисли все запрошенные элементы короткими строками, без лишних объяснений."
            )
        else:
            rules.append(
                "Обязательное ограничение: ответь кратко, обычно 1–3 небольшими "
                "предложениями, суммарно не более 80 слов. Сразу переходи к сути."
            )
    if only:
        rules.append(
            "Пользователь просит без пояснений: верни только требуемый результат. "
            "Никаких предисловий, комментариев о выполнении задачи или заключений."
        )
    return [{"role": "system", "content": "\n".join(rules)}] + list(messages)


def _drop_fillers(text):
    text = text.strip()
    for _ in range(2):
        cleaned = _LEADING_FILLER.sub("", text, count=1).strip()
        if cleaned == text:
            break
        text = cleaned
    return text


def _sentence_endpoints(text):
    """Возвращает границы предложений, учитывая частые сокращения."""
    edges = []
    for match in _SENTENCE_EDGE.finditer(text):
        prefix = text[:match.start() + 1].rstrip().lower()
        if prefix.endswith(_ABBREVIATIONS):
            continue
        edges.append(match.start() + 1)
    return edges


def _first_complete_sentence(text):
    text = _MARKDOWN_PREFIX.sub("", text).strip()
    if "\n" in text:
        first = text.splitlines()[0].strip()
        if first and first[-1] not in ".!?":
            text = first
    edges = _sentence_endpoints(text)
    if edges:
        text = text[:edges[0]].strip()
    return text.strip()


def _limit_concise(text, max_words=80, max_sentences=3):
    """Ограничивает излишне длинный текст, сохраняя границы предложений."""
    words = list(re.finditer(r"\S+", text))
    edges = _sentence_endpoints(text)
    limit = min(max_words, len(words))
    if len(words) <= max_words and len(edges) < max_sentences:
        return text
    hard_end = words[limit - 1].end() if words else len(text)
    good_edges = [edge for edge in edges[:max_sentences]
                  if edge <= hard_end]
    if good_edges:
        end = good_edges[-1]
        if end < len(text):
            return text[:end].rstrip()
    if len(words) > max_words:
        clipped = text[:hard_end].rstrip(" ,;:\n")
        return clipped + ("" if clipped.endswith((".", "!", "?")) else "…")
    return text


def apply_reply_format(reply, messages):
    """Ограничивает только явно запрошенный формат, сохраняя модель и провайдера."""
    one, short, only, listed = _mode(messages)
    if not (one or short or only):
        return reply
    value = reply.get("content")
    if not isinstance(value, str) or not value.strip():
        return reply
    text = _drop_fillers(value)
    # Постнов Никита
    # Код и явно запрошенные перечни не обрезаем: это изменило бы сам результат.
    is_code = (chr(96) * 3) in text or (chr(96) * 3) in _latest_user(messages)
    if one and not is_code:
        text = _first_complete_sentence(text)
    elif short and not (listed or is_code):
        text = _limit_concise(text)
    return {**reply, "content": text or value}
