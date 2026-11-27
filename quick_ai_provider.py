"""Local, closed Groq output schemas; no credentials, network, or user data here."""
import re
import math
import time
import threading
from datetime import timezone
from email.utils import parsedate_to_datetime
import quick_operation_registry as registry

_KINDS = frozenset({"read", "task", "reminder", "creation", "colleague", "ocr"})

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
    elif kind == "ocr":
        from ocr_semantic_drafts import TYPES
        schema = _items({
            "type": _enum(TYPES), "text": {"type": "string"},
            "when": {"type": ["string", "null"]},
            "amount": {"type": ["string", "null"]},
        })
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
        seconds = retry_delay(retry_after)
        self.retry_after = str(seconds) if seconds is not None else None
        super().__init__("Ошибка HTTP провайдера")

def safe_failure(error):
    if isinstance(error, ProviderHTTPError):
        result = "HTTP " + str(error.status) if error.status else "HTTP error"
        if error.retry_after is not None:
            result += " retry_after_seconds=" + error.retry_after
        return result
    # Never include arbitrary exception strings, headers, response bodies or prompts.
    return type(error).__name__


def retry_delay(value, wall_clock=time.time):
    """Retry-After delta seconds or HTTP date; never retain raw header data."""
    if not isinstance(value, str) or len(value) > 100:
        return None
    if re.fullmatch(r"[0-9]{1,10}", value):
        return int(value)
    try:
        dt = parsedate_to_datetime(value)
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=timezone.utc)
        return max(0, math.ceil(dt.timestamp() - wall_clock()))
    except (ValueError, TypeError, OverflowError, OSError):
        return None


class ProviderGate:
    """Process-local circuit state. No sleeping, retrying or network calls."""
    def __init__(self, clock=time.monotonic):
        self._clock = clock
        self._lock = threading.Lock()
        self._until = {}
        self._busy = set()

    def acquire(self, name):
        with self._lock:
            remaining = self._until.get(name, 0) - self._clock()
            if remaining > 0:
                return "cooldown_seconds=" + str(math.ceil(remaining))
            if name in self._busy:
                return "busy"
            self._busy.add(name)
            return None

    def release(self, name, error=None):
        # Only service-wide failures open the circuit; invalid JSON and
        # HTTP 400 may be specific to a single prompt/schema.
        delay = 0
        if isinstance(error, ProviderHTTPError):
            if error.status == 429:
                delay = max(1, int(error.retry_after)) if error.retry_after is not None else 60
            elif error.status in (401, 402, 403, 404):
                delay = 300
            elif error.status in (408, 425) or (error.status is not None and 500 <= error.status <= 599):
                delay = max(30, int(error.retry_after or 0))
        elif error is not None:
            import httpx
            if isinstance(error, (httpx.TransportError, TimeoutError, ConnectionError)):
                delay = 30
        with self._lock:
            if delay:
                self._until[name] = max(self._until.get(name, 0), self._clock() + delay)
            else:
                self._until.pop(name, None)
            self._busy.discard(name)
        return delay
