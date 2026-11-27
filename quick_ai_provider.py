"""Local, closed Groq output schemas; no credentials, network, or user data here."""
import re
import quick_operation_registry as registry

_KINDS = frozenset({"read", "task", "reminder", "creation", "colleague"})

class _TypedPrompt(str):
    def __new__(cls, kind, text):
        if kind not in _KINDS or type(text) is not str:
            raise ValueError("Некорректный тип запроса ИИ")
        instance = super().__new__(cls, text)
        instance.kind = kind
        return instance

def typed_prompt(kind, text):
    return _TypedPrompt(kind, text)

def _object(properties):
    return {"type": "object", "properties": properties,
            "required": list(properties), "additionalProperties": False}

def _enum(values):
    return {"type": "string", "enum": sorted(values)}

def _items(properties):
    return _object({"items": {"type": "array", "items": _object(properties)}})

def response_format(prompt):
    # Untyped legacy requests have the creation shape. Never inspect prompt text.
    kind = prompt.kind if isinstance(prompt, _TypedPrompt) else "creation"
    if kind not in _KINDS:
        raise ValueError("Некорректный тип запроса ИИ")
    if kind in ("read", "task", "reminder"):
        actions = {"read": registry.READ_DESCRIPTIONS,
                   "task": registry.TASK_ACTIONS,
                   "reminder": registry.REMINDER_ACTIONS}[kind]
        properties = {"action": _enum(set(actions) | {"unsupported"})}
        if kind != "read":
            properties["target"] = {"type": "string"}
        schema = _object(properties)
    elif kind == "colleague":
        schema = _items({
            "type": _enum({"colleague"}), "text": {"type": "string"},
            "needs_review": {"type": "boolean"},
            "review_reason": {"type": ["string", "null"]},
        })
    else:
        schema = _items({
            "type": _enum(registry.CREATE_TYPES), "text": {"type": "string"},
            "when": {"type": ["string", "null"]},
            "amount": {"type": ["number", "null"]},
            "category": {"type": ["string", "null"]},
            "needs_review": {"type": "boolean"},
            "review_reason": {"type": ["string", "null"]},
            "alternatives": {"type": "array", "items": _enum(registry.CREATE_TYPES)},
        })
    return {"type": "json_schema", "json_schema": {
        "name": "npcore_" + kind, "strict": True, "schema": schema}}

class ProviderHTTPError(ValueError):
    def __init__(self, status, retry_after=None):
        self.status = status if type(status) is int and 100 <= status <= 599 else None
        self.retry_after = (retry_after if isinstance(retry_after, str)
                            and re.fullmatch(r"[0-9]{1,10}", retry_after) else None)
        super().__init__("Ошибка HTTP провайдера")

def safe_failure(error):
    if isinstance(error, ProviderHTTPError):
        result = "HTTP " + str(error.status) if error.status else "HTTP error"
        if error.retry_after is not None:
            result += " retry_after_seconds=" + error.retry_after
        return result
    # Never include arbitrary exception strings, headers, response bodies or prompts.
    return type(error).__name__
