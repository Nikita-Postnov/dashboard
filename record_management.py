"""Atomic, owner-scoped history, steps and batch changes for notes/tasks."""
import copy
from datetime import datetime
import re

from fastapi import HTTPException, Request

import quick_notes
import quick_note_changes
import record_attachments
import record_history as H
import task_fields
import json_storage


def invalid(message):
    raise HTTPException(422, message)


def list_name(value):
    if not isinstance(value, str) or not value.strip() or len(value) > 200 or any(ord(c) < 32 for c in value):
        invalid('У списка нужно название до 200 символов')
    return value.strip()


def tags(value):
    if not isinstance(value, list) or len(value) > 30:
        invalid('Можно указать до 30 тегов')
    if any(not isinstance(t, str) or not t.strip() or len(t) > 100 for t in value):
        invalid('У тега нужно название до 100 символов')
    return list(dict.fromkeys(t.strip() for t in value))


class Management:
    def __init__(self, env):
        self.env = env

    def path(self, kind):
        if kind not in ('note', 'todo'):
            invalid('Выбрать заметку или задачу')
        return self.env['_NOTES_PATH' if kind == 'note' else '_TODOS_PATH']

    def read(self, uid, kind):
        path = self.path(kind)
        try:
            raw, data = record_attachments._read(path, list if kind == 'note' else dict)
        except (OSError, quick_notes.NoteStorageError) as error:
            raise json_storage.StorageError('Не удалось прочитать записи. Данные сохранены') from error
        if kind == 'note':
            rows = [(None, n) for n in data if isinstance(n, dict) and self.env['_note_owned'](n, uid)]
            container = data
        else:
            container = self.env['_todos_container'](data, uid)
            rows = [(name, n) for name, values in container.items() if isinstance(values, list)
                    for n in values if isinstance(n, dict)]
        return path, raw, data, container, rows

    @staticmethod
    def save(path, raw, data, *, removed_versions=None, trash=None):
        try:
            record_attachments._write(
                path, raw, data, removed_versions=removed_versions, trash=trash
            )
        except quick_notes.NoteConflict as error:
            raise json_storage.StorageConflict('Записи изменились во время сохранения. Обновить список') from error
        except (OSError, quick_notes.NoteStorageError) as error:
            raise json_storage.StorageError('Не удалось сохранить записи. Исходные данные сохранены') from error

    @staticmethod
    def find(rows, rid):
        if type(rid) is not int or rid < 1:
            invalid('Неверный номер записи')
        found = [(name, n) for name, n in rows if n.get('id') == rid]
        if not found:
            raise HTTPException(404, 'Запись удалена или недоступна')
        if len(found) != 1:
            raise HTTPException(409, 'У записей совпадают номера. Обновить список')
        return found[0]

    @staticmethod
    def check(item, kind, name, expected):
        if not isinstance(expected, str) or not re.fullmatch('[a-f0-9]{64}', expected):
            invalid('Нужна текущая версия записи')
        if H.revision(item, kind, name) != expected:
            raise HTTPException(409, 'Запись уже изменилась. Обновить список и повторить выбор')

    def history(self, uid, kind, rid):
        _, _, _, _, rows = self.read(uid, kind)
        name, item = self.find(rows, rid)
        return {'ok': True, 'revision': H.revision(item, kind, name),
                'current': {'state': H.state(item, kind, name),
                            'at': item.get('_history_at') or item.get('edited_at') or item.get('created_at')},
                'versions': list(reversed(item.get('_history') or [])),
                'trimmed': bool(item.get('_history_trimmed'))}

    def delete_history_version(self, uid, kind, rid, body):
        #НП: Удаление версии выполняется под блокировкой хранилища.
        version = body.get('version')
        expected = body.get('expected')
        if not isinstance(version, str) or not version:
            invalid('Нужна версия истории')
        with quick_notes._locked(self.path(kind)):
            path, raw, data, _, rows = self.read(uid, kind)
            name, item = self.find(rows, rid)
            self.check(item, kind, name, expected)
            versions = item.get('_history') or []
            if sum(row.get('version') == version for row in versions) != 1:
                raise HTTPException(404, 'Версия истории не найдена')
            owner = str(item.get('user_id') or H.OWNER) if kind == 'note' else str(uid)
            self.save(path, raw, data, removed_versions={(owner, rid): {version}})
        return {'ok': True, 'deleted': version}


    def restore(self, uid, kind, rid, body):
        with quick_notes._locked(self.path(kind)):
            path, raw, data, container, rows = self.read(uid, kind)
            name, item = self.find(rows, rid)
            self.check(item, kind, name, body.get('expected'))
            found = [v for v in item.get('_history', []) if v.get('version') == body.get('version')]
            if len(found) != 1:
                raise HTTPException(404, 'Этой версии уже нет в истории')
            state = copy.deepcopy(found[0]['state'])
            text = state.get('text')
            if not isinstance(text, str) or (not text.strip() and not item.get('attachments')):
                invalid('В этой версии нет текста, а вложения уже удалены')
            update = {'text': text}
            if kind == 'note':
                update['tags'] = tags(state.get('tags', []))
            else:
                try:
                    update.update(task_fields.normalize(state))
                except ValueError as error:
                    invalid(str(error))
                update['done'] = bool(state.get('done'))
                target = list_name(state.get('list', name))
                if target != name and target in container and not isinstance(container[target], list):
                    raise HTTPException(409, 'Целевой список повреждён')
                if target != name:
                    container[name].remove(item)
                    container.setdefault(target, []).append(item)
                # An undated historical task has no plan fields in its snapshot.
                # A restore replaces that state, unlike a partial task edit.
                if not state.get('plan_day'):
                    item.pop('plan_day', None)
                    item.pop('plan_time', None)
                if update['done'] and state.get('done_at'):
                    update['done_at'] = state['done_at']
                else:
                    item.pop('done_at', None)
            item.update(update)
            item['edited_at'] = datetime.now(task_fields.MSK).isoformat(timespec='seconds')
            self.save(path, raw, data)
        return {'ok': True}

    def step(self, uid, rid, sid, body):
        if type(body.get('done')) is not bool:
            invalid('Нужна отметка выполнения')
        with quick_notes._locked(self.path('todo')):
            path, raw, data, _, rows = self.read(uid, 'todo')
            name, item = self.find(rows, rid)
            self.check(item, 'todo', name, body.get('expected'))
            steps = item.get('subtasks', [])
            found = [s for s in steps if s.get('id') == sid]
            if len(found) != 1:
                raise HTTPException(404, 'Шаг удалён или недоступен')
            if found[0]['done'] != body['done']:
                found[0]['done'] = body['done']
                item['edited_at'] = datetime.now(task_fields.MSK).isoformat(timespec='seconds')
                self.save(path, raw, data)
            return {'ok': True, 'record': H.public(item, 'todo', name)}

    def quick_note_change(self, uid, body):
        try:
            rid, action, value, expected = quick_note_changes.validate_change(body)
        except ValueError as error:
            invalid(str(error))
        with quick_notes._locked(self.path('note')):
            path, raw, data, _, rows = self.read(uid, 'note')
            # Resolve ID across all owned records first; never select an ambiguous ID.
            name, item = self.find(rows, rid)
            if item.get('collection') == 'memes':
                raise HTTPException(404, 'Заметка недоступна')
            self.check(item, 'note', name, expected)
            try:
                update = quick_note_changes.updated(item, action, value)
            except ValueError as error:
                invalid(str(error))
            if not update:
                return {'ok': True, 'count': 0}
            if update.get('pinned') is True and not item.get('pinned'):
                orders = [n.get('pin_order') for _, n in rows if n.get('pinned') and type(n.get('pin_order')) is int]
                update['pin_order'] = max([0] + orders) + 1
            item.update(update)
            item['edited_at'] = datetime.now(task_fields.MSK).isoformat(timespec='seconds')
            self.save(path, raw, data)
        return {'ok': True, 'count': 1}

    def bulk(self, uid, body, *, legacy=False):
        kind, action, ids = body.get('type'), body.get('action'), body.get('ids')
        if kind == 'note' and isinstance(action, str) and action in quick_note_changes.ACTIONS:
            if legacy:
                invalid('Нужен предпросмотр и версия заметки')
            return self.quick_note_change(uid, body)
        self.path(kind)
        if not isinstance(ids, list) or not 1 <= len(ids) <= 100 or any(type(i) is not int or i < 1 for i in ids) or len(set(ids)) != len(ids):
            invalid('Выбрать от 1 до 100 разных записей')
        expected = body.get('expected')
        if not legacy:
            if not isinstance(expected, list) or len(expected) != len(ids) or any(not isinstance(e, dict) or type(e.get('id')) is not int for e in expected):
                invalid('Нужны версии всех выбранных записей')
            expected = {e['id']: e.get('revision') for e in expected}
            if set(expected) != set(ids):
                invalid('Версии не совпадают с выбранными записями')
        update = {}
        if action == 'delete':
            pass
        elif kind == 'todo' and action == 'done':
            if type(body.get('value')) is not bool:
                invalid('Нужен статус задачи')
            update['done'] = body['value']
        elif kind == 'todo' and action == 'list':
            update['list'] = list_name(body.get('value'))
        elif kind == 'todo' and action == 'text':
            value = body.get('value')
            if (legacy or len(ids) != 1 or type(value) is not str or not value.strip()
                    or len(value) > 2000 or any(ord(c) < 32 for c in value)):
                invalid('Нужен новый текст одной задачи и её версия')
            update['text'] = value.strip()
        elif kind == 'todo' and action == 'plan_day':
            if legacy:
                invalid('Нужны версии всех выбранных записей')
            try:
                update = task_fields.normalize({'plan_day': body.get('value')}, partial=True)
            except ValueError as error:
                invalid(str(error))
        elif kind == 'todo' and action == 'shift_deadline':
            if legacy or type(body.get('value')) is not int or not 1 <= abs(body['value']) <= 365:
                invalid('Указать перенос от 1 до 365 дней в любую сторону')
        elif kind == 'todo' and action in ('priority', 'deadline_at'):
            try:
                update = task_fields.normalize({action: body.get('value')}, partial=True)
            except ValueError as error:
                invalid(str(error))
        elif kind == 'note' and action in ('tags_add', 'tags_remove'):
            update['tags'] = tags(body.get('value'))
        else:
            invalid('Неверное групповое действие')
        victims, count = [], 0
        with quick_notes._locked(self.path(kind)):
            path, raw, data, container, rows = self.read(uid, kind)
            selected = [self.find(rows, rid) for rid in ids]
            for name, item in selected:
                if not legacy:
                    self.check(item, kind, name, expected[item['id']])
            if 'list' in update and update['list'] in container and not isinstance(container[update['list']], list):
                raise HTTPException(409, 'Целевой список повреждён')
            now = datetime.now(task_fields.MSK).isoformat(timespec='seconds')
            for name, item in selected:
                before = H.state(item, kind, name)
                if action == 'delete':
                    victims.append(copy.deepcopy(item) if kind == 'note' else {'todo': copy.deepcopy(item), 'list': name})
                    (container if kind == 'note' else container[name]).remove(item)
                    count += 1
                    continue
                if action in ('tags_add', 'tags_remove'):
                    current = tags(item.get('tags') or [])
                    item['tags'] = tags(current + update['tags']) if action == 'tags_add' else [t for t in current if t not in update['tags']]
                elif action == 'plan_day':
                    # A history write creates a stable identity on older rows.
                    # For a legacy deadline without that identity, doing so could
                    # activate an automatic reminder on the next reconciliation.
                    if item.get('plan_day') == update['plan_day']:
                        continue
                    if item.get('deadline_at') and not item.get('record_uid'):
                        raise HTTPException(409, 'У одной старой задачи срок без стабильной связи. Открыть её отдельно и проверить напоминание перед переносом')
                    # Calendar date only: retain every record's own time, list,
                    # deadline, reminder links and all other task fields.
                    try:
                        planning = task_fields.normalize(
                            {'plan_day': update['plan_day'], 'plan_time': item.get('plan_time')}, partial=True
                        )
                    except ValueError as error:
                        invalid('Некорректное время одного из планов. Исправить его перед переносом: ' + str(error))
                    item.update(planning)
                elif action == 'shift_deadline':
                    deadline = task_fields.timestamp(item.get('deadline_at'))
                    if deadline is not None:
                        try:
                            item.update(task_fields.normalize({'deadline_at': deadline + body['value'] * 86400}, partial=True))
                        except ValueError as error:
                            invalid(str(error))
                elif action == 'list':
                    if update['list'] != name:
                        container[name].remove(item)
                        container.setdefault(update['list'], []).append(item)
                else:
                    item.update(update)
                    if action == 'done':
                        if item['done'] and not before['done']:
                            item['done_at'] = now
                        elif not item['done']:
                            item.pop('done_at', None)
                if H.state(item, kind, update.get('list', name)) != before:
                    item['edited_at'] = now
                    count += 1
            if count:
                self.save(path, raw, data, trash=(self.env['DB_PATH'], uid) if action == 'delete' else None)
        # Постнов Никита
        # Синхронизируем автоматические напоминания после массового изменения задач.
        if kind == 'todo' and count and action != 'plan_day':
            for _, item in selected:
                self.env['_todo_sync_reminder'](
                    uid, item, removed=action == 'delete'
                )
        if victims:
            self.env['_undo_record'](kind + '_delete_bulk', {'notes' if kind == 'note' else 'todos': victims},
                                     ('заметок: ' if kind == 'note' else 'задач: ') + str(count))
            if kind == 'note':
                self.env['_cleanup_orphan_attachments']()
        return {'ok': True, 'count': count}


def register(app, env):
    service = Management(env)
    app.state.record_management = service

    @app.get('/api/records/{kind}/{rid}/history')
    async def history(kind: str, rid: int, request: Request):
        return service.history(request.state.uid, kind, rid)

    #НП: Удаляем выбранную историческую версию, сохраняя текущую запись.
    @app.delete('/api/records/{kind}/{rid}/history')
    async def delete_history_version(kind: str, rid: int, body: dict, request: Request):
        return service.delete_history_version(request.state.uid, kind, rid, body)

    @app.post('/api/records/{kind}/{rid}/restore')
    async def restore(kind: str, rid: int, body: dict, request: Request):
        return service.restore(request.state.uid, kind, rid, body)

    @app.put('/api/todos/{rid}/subtasks/{sid}')
    async def step(rid: int, sid: str, body: dict, request: Request):
        return service.step(request.state.uid, rid, sid, body)

    @app.post('/api/records/bulk')
    async def bulk(body: dict, request: Request):
        return service.bulk(request.state.uid, body)
