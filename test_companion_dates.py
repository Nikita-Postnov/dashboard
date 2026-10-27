"""Date-specific desktop chat must examine all authorized reminders before truncation."""
import unittest
from datetime import date, datetime, timedelta
from zoneinfo import ZoneInfo

from test_companion_context import ContextTests
from desk_companion import reminder_day_query, reminders_for_date


class DateUnitTests(unittest.TestCase):
    def test_relative_dates(self):
        today = date(2026, 10, 27)
        self.assertEqual(reminder_day_query('Какие напоминания на завтра?', today), date(2026, 10, 28))
        self.assertEqual(reminder_day_query('Напоминания послезавтра', today), date(2026, 10, 29))
        self.assertEqual(reminder_day_query('Напоминания сегодня', today), today)
        self.assertEqual(reminder_day_query('Напоминания на 28 октября', today), date(2026, 10, 28))
        self.assertEqual(reminder_day_query('Напоминания 28.10.2026', today), date(2026, 10, 28))
        self.assertEqual(reminder_day_query('Напоминания 2026-10-28', today), date(2026, 10, 28))
        self.assertIsNone(reminder_day_query('Какие заметки на завтра?', today))
        self.assertIsNone(reminder_day_query('Напоминания 32.10.2026', today))

    def test_all_503_examined_before_reply(self):
        today = date(2026, 10, 27)
        rows = [dict(id=i, text=f'Другое напоминание {i}', enabled=1,
                     due='2026-11-11 10:00 МСК') for i in range(1, 503)]
        rows.append(dict(id=503, text='Редкая запись о страховке', enabled=1,
                         due='2026-10-28 09:20 МСК'))
        response = reminders_for_date('Какие напоминания на завтра?', rows, today)
        self.assertIn('09:20 — Редкая запись о страховке [№503]', response)
        self.assertIn('2026', response)
        self.assertNotIn('Другое напоминание 1', response)

    def test_states(self):
        rows = [dict(id=1, text='Рабочее', enabled=1, due='2026-10-28 11:00 МСК'),
                dict(id=2, text='На паузе', enabled=2, due='2026-10-28 14:00 МСК'),
                dict(id=3, text='Отключено', enabled=0, due='2026-10-28 18:00 МСК')]
        answer = reminders_for_date('Напоминания на завтра', rows, date(2026,10,27))
        self.assertIn('Напоминания на 28.10.2026 (МСК): 2', answer)
        self.assertIn('Рабочее', answer)
        self.assertIn('На паузе [№2] (приостановлено)', answer)
        self.assertNotIn('Отключено', answer)

    def test_empty_says_no_active_not_no_data(self):
        a = reminders_for_date('Напоминания завтра',
                               [dict(id=20,text='Бывшее',enabled=0,due='2026-10-28 08:00 МСК')],
                               date(2026,10,27))
        self.assertIn('активных или приостановленных напоминаний нет', a)
        self.assertIn('Отключённые не учитываются', a)

    def test_limit_is_honest(self):
        rows=[dict(id=i,text=f'Запись {i}',enabled=1,due='2026-10-28 09:00 МСК') for i in range(100)]
        a=reminders_for_date('Напоминания завтра',rows,date(2026,10,27),max_items=2)
        self.assertIn('100',a)
        self.assertIn('первые 2 из 100',a)
        self.assertNotIn('Запись 99',a)


class DateEndpointTests(ContextTests):
    def test_date_endpoint_uses_complete_data_without_ai(self):
        tomorrow=(datetime.now(ZoneInfo('Europe/Moscow')).date()+timedelta(days=1)).isoformat()
        self.reminders=[dict(id=i,text=f'Не завтра {i}',enabled=1,due='2027-01-01 10:00 МСК') for i in range(1,503)]
        self.reminders.append(dict(id=503,text='Принести бумаги',enabled=1,due=tomorrow+' 13:20 МСК'))
        r=self.chat('Какие у меня напоминания на завтра?')
        self.assertEqual(r.status_code,200)
        self.assertEqual(r.json()['sources']['reminders'],503)
        self.assertIn('Принести бумаги',r.json()['content'])
        self.assertEqual(r.json()['model'],'npcore-records')
        self.assertEqual(self.seen,[])

    def test_date_endpoint_does_not_see_disabled(self):
        tomorrow=(datetime.now(ZoneInfo('Europe/Moscow')).date()+timedelta(days=1)).isoformat()
        self.reminders=[dict(id=1,text='Старое',enabled=0,due=tomorrow+' 09:20 МСК')]
        r=self.chat('Какие у меня напоминания на завтра?')
        self.assertIn('активных или приостановленных напоминаний нет',r.json()['content'])

    def test_other_sections_still_use_ai(self):
        r=self.chat('Что у меня в заметках?')
        self.assertEqual(r.status_code,200)
        self.assertEqual(r.json()['model'],'test')
        self.assertEqual(len(self.seen),1)

if __name__=='__main__':
    unittest.main()
