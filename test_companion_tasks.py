import unittest
from datetime import datetime
from zoneinfo import ZoneInfo

from test_companion_context import ContextTests
from desk_companion import tasks_list_query, tasks_summary


class TaskUnitTests(unittest.TestCase):
    def test_questions(self):
        for q in ('Какие у меня задачи?', 'Покажи мои задачи', 'Список задач', 'Перечисли все задачи'):
            self.assertTrue(tasks_list_query(q), q)
        for q in ('Как закрыть задачу №4?', 'Расскажи о заметках', 'Назначь новую задачу'):
            self.assertFalse(tasks_list_query(q), q)

    def test_task_summary_excludes_completed(self):
        rows = [dict(id=1, text='Отчёт', list='Работа', done=False, priority='high'),
                dict(id=2, text='Проверить почту', done=True, list='Работа'),
                dict(id=3, text='Позвонить', done=False, list='Дом')]
        s = tasks_summary(rows)
        self.assertIn('Активных задач: 2', s)
        self.assertIn('Выполненных: 1', s)
        self.assertIn('Отчёт', s)
        self.assertIn('Позвонить', s)
        self.assertNotIn('Проверить почту', s)

    def test_task_summary_respects_max_items(self):
        rows = [dict(id=i, text=f'Задача {i}', done=False) for i in range(1,200)]
        s = tasks_summary(rows, max_items=2)
        self.assertIn('Активных задач: 199', s)
        self.assertIn('первые 2 из 199', s)
        self.assertNotIn('Задача 199', s)

    def test_empty_tasks_are_reported_correctly(self):
        self.assertIn('Активных задач нет', tasks_summary([]))
        self.assertIn('Выполненных: 1', tasks_summary([dict(id=7,done=True)]))


class TaskEndpointTests(ContextTests):
    def test_lists_all_tasks_without_calling_ai(self):
        self.tasks = [dict(id=1,text='Физика',done=False),
                      dict(id=2,text='Диплом',done=True),
                      dict(id=3,text='Встреча',done=False)]
        response = self.chat('Какие у меня задачи?')
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()['model'], 'npcore-records')
        self.assertIn('Физика', response.json()['content'])
        self.assertIn('Встреча', response.json()['content'])
        self.assertNotIn('Диплом', response.json()['content'])
        self.assertEqual(self.seen, [])


if __name__ == '__main__':
    unittest.main()
