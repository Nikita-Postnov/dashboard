"""Side-effect-free selection of QuickAdd routes; never invokes models or stores."""
from dataclasses import dataclass
import re
import quick_assistant
import quick_task_changes
import quick_task_delete
import quick_reminder_changes
import quick_reminder_delete
import quick_shared_delete
import quick_note_changes
import quick_note_delete
import quick_expense_changes
import quick_expense_delete
import quick_colleague_changes
import quick_colleague_delete

_DELETE = re.compile(
    r"^(?:(?:пожалуйста|можешь|можете|прошу)[ ,]+)*"
    r"(?:удали(?:ть|те)?|сотри(?:те)?|стереть|очисти(?:ть|те)?)\b", re.I
)

@dataclass(frozen=True)
class Route:
    kind: str
    command: dict | None = None
    action: str | None = None

def select(text, task_now=None, reminder_now=None, *, enabled=True):
    """Route one assistant command, preserving manual capture and direct parsers."""
    if not enabled:
        return Route("capture")
    shared_delete = quick_shared_delete.parse(text)
    if shared_delete is not None:
        return Route("shared_delete_restore", command=shared_delete)
    reminder_delete = quick_reminder_delete.parse(text)
    if reminder_delete is not None:
        return Route("reminder_delete_restore", command=reminder_delete)
    task_delete = quick_task_delete.parse(text)
    if task_delete is not None:
        return Route("task_delete_restore", command=task_delete)
    note_delete = quick_note_delete.parse(text)
    if note_delete is not None:
        return Route("note_delete_restore", command=note_delete)
    expense_delete = quick_expense_delete.parse(text)
    if expense_delete is not None:
        return Route("expense_delete_restore", command=expense_delete)
    restoration = quick_colleague_delete.parse_restore(text)
    if restoration is not None:
        return Route("colleague_restore", command=restoration)
    if re.match(r"^(?:(?:пожалуйста|можешь|можете|прошу)[ ,]+)*(?:восстанови(?:ть|те)?|верни)\b[^\n]{0,100}\bколлег\w*", text.strip(), re.I):
        raise ValueError("Укажи одну удалённую карточку: Восстанови коллегу №42.")
    deletion = quick_colleague_delete.parse(text)
    if deletion is not None:
        return Route('colleague_delete', command=deletion)
    if _DELETE.match(text.strip()):
        raise ValueError("Удаление через ИИ пока не поддерживается. Записи не изменены.")
    colleague_command = quick_colleague_changes.parse(text)
    if colleague_command is not None:
        return Route('colleague_exact', command=colleague_command)
    expense_command = quick_expense_changes.parse(text)
    if expense_command is not None:
        return Route('expense_exact', command=expense_command)
    note_command = quick_note_changes.parse(text)
    if note_command is not None:
        return Route("note_exact", command=note_command)
    try:
        command = quick_task_changes.parse(text, task_now)
    except ValueError:
        if not quick_task_changes.semantic_candidate(text):
            raise
        command = None
    if command is not None:
        return Route("task_exact", command=command)
    if quick_task_changes.semantic_candidate(text):
        if quick_task_changes._BLOCK.search(quick_task_changes._fold(text)):
            raise ValueError("Укажи одну конкретную задачу. Массовые и смешанные операции пока недоступны.")
        return Route("task_semantic")
    command = quick_reminder_changes.parse(text, reminder_now)
    if command is not None:
        return Route("reminder_exact", command=command)
    if quick_reminder_changes.semantic_candidate(text):
        return Route("reminder_semantic")
    action = quick_assistant.classify(text)
    if action:
        return Route("read_exact", action=action)
    if quick_assistant.semantic_candidate(text):
        if quick_assistant.mixed_query(text):
            raise ValueError("Запрос содержит изменение данных. Пока доступны только отдельные команды просмотра.")
        return Route("read_semantic")
    return Route("capture")
