"""Регрессии генерации подарков: независимый JSON-формат и резервный ИИ."""
import asyncio
import json
import unittest
from types import SimpleNamespace
from unittest.mock import patch

import dashboard as D


class BirthdayGiftAIRegressionTests(unittest.TestCase):
    def test_gift_schema_accepts_ideas_without_items(self):
        raw = json.dumps({"ideas": ["Книга о космосе", "Билеты в музей"]}, ensure_ascii=False)
        self.assertTrue(D._gift_valid_json(raw))
        self.assertFalse(D._quick_valid_json(raw))

    def test_gift_schema_rejects_quick_add_and_empty_lists(self):
        self.assertFalse(D._gift_valid_json('{"items":[{"type":"todo","text":"купить подарок"}]}'))
        self.assertFalse(D._gift_valid_json('{"ideas": []}'))
        self.assertFalse(D._gift_valid_json('{"ideas": [{"text":"Не строка"}]}'))
        self.assertFalse(D._gift_valid_json('{"ideas": [" ", ""]}'))

    def test_primary_success_does_not_contact_backup(self):
        valid = '{"ideas":["Настольная игра","Книга"]}'
        with patch.object(D, "_quick_groq_llm", return_value=valid) as primary, \
             patch.object(D, "_quick_openrouter_llm") as backup:
            self.assertEqual(D._gift_llm("пример"), valid)
            primary.assert_called_once_with("пример")
            backup.assert_not_called()

    def test_wrong_primary_schema_uses_backup(self):
        alternate = '{"ideas":["Сертификат на мастер-класс"]}'
        with patch.object(D, "_quick_groq_llm", return_value='{"items":[]}') as primary, \
             patch.object(D, "_quick_openrouter_llm", return_value=alternate) as backup:
            self.assertEqual(D._gift_llm("пример"), alternate)
            primary.assert_called_once()
            backup.assert_called_once()

    def test_primary_network_failure_uses_backup(self):
        alternate = 'Ответ: \\n```json\\n{"ideas":["Билеты на спектакль"]}\\n```'
        with patch.object(D, "_quick_groq_llm", side_effect=TimeoutError("timeout")), \
             patch.object(D, "_quick_openrouter_llm", return_value=alternate):
            self.assertEqual(D._gift_llm("пример"), alternate)

    def test_two_failed_providers_return_error_without_leaking_details(self):
        with patch.object(D, "_quick_groq_llm", side_effect=TimeoutError("secret")), \
             patch.object(D, "_quick_openrouter_llm", side_effect=ConnectionError("private")):
            with self.assertRaises(ValueError) as error:
                D._gift_llm("секретный запрос")
        self.assertNotIn("секрет", str(error.exception))
        self.assertNotIn("private", str(error.exception))

    def test_endpoint_generates_five_ideas_and_excludes_saved(self):
        owner_id = 9102
        items = [
            {"user_id": owner_id, "name": "Ирина", "day": 17,
             "month": 6, "birth_year": 1991, "gifts": ["Настольная игра"]},
            {"user_id": 9103, "name": "Чужой день рождения", "day": 1, "month": 1},
        ]
        raw = json.dumps({"ideas": [
            "Настольная игра", "Книга", "Кофемашина", "Билеты в театр",
            "Наушники", "Мастер-класс"]}, ensure_ascii=False)
        request = SimpleNamespace(state=SimpleNamespace(uid=owner_id))
        with patch.object(D, "_read_birthdays", return_value=items), \
             patch.object(D, "_gift_llm", return_value=raw) as model:
            result = asyncio.run(D.api_birthday_gift_ideas(0, {}, request))
        self.assertTrue(result["ok"])
        self.assertEqual(result["ideas"], [
            "Книга", "Кофемашина", "Билеты в театр", "Наушники", "Мастер-класс"])
        self.assertIn("Ирина", model.call_args.args[0])
        self.assertNotIn("Чужой день рождения", model.call_args.args[0])

    def test_endpoint_hides_other_user_birthdays(self):
        request = SimpleNamespace(state=SimpleNamespace(uid=42))
        with patch.object(D, "_read_birthdays", return_value=[
            {"user_id": 99, "name": "Чужой", "day": 1, "month": 1}
        ]), patch.object(D, "_gift_llm") as model:
            result = asyncio.run(D.api_birthday_gift_ideas(0, {}, request))
        self.assertFalse(result["ok"])
        model.assert_not_called()


if __name__ == "__main__":
    unittest.main()
