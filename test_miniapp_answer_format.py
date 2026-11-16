"""Проверки формата ответов NPCore MiniApp без подключения к внешним ИИ."""
import unittest
from unittest.mock import patch

import httpx
import miniapp_ai_resilience as R
import miniapp_answer_format as F


def dialog(question):
    return [{"role": "user", "content": question}]


class FormatRulesTest(unittest.TestCase):
    def test_short_prompt_adds_explicit_limit(self):
        messages = F.prepare_messages(dialog(
            "Привет! Расскажи кратко, как работает резервирование ИИ."))
        self.assertEqual(messages[0]["role"], "system")
        self.assertIn("не более 80 слов", messages[0]["content"])
        self.assertIn("резервирование ИИ", messages[1]["content"])

    def test_one_sentence_adds_strict_format(self):
        messages = F.prepare_messages(dialog("Объясни одним предложением."))
        self.assertIn("ровно одно законченное", messages[0]["content"])

    def test_no_explanation_adds_strict_format(self):
        messages = F.prepare_messages(dialog("Переведи текст без пояснений."))
        self.assertIn("только требуемый результат", messages[0]["content"])

    def test_only_latest_user_request_controls_format(self):
        messages = [
            {"role": "user", "content": "Ответь кратко."},
            {"role": "assistant", "content": "Краткий ответ."},
            {"role": "user", "content": "Расскажи подробно и приведи примеры."},
        ]
        prepared = F.prepare_messages(messages)
        self.assertNotIn("не более 80 слов", prepared[0]["content"])
        self.assertEqual(prepared[1:], messages)

    def test_one_sentence_removes_greeting_and_second_sentence(self):
        value = {"content": "Привет! Конечно! Резервирование ИИ переключает провайдеров при сбое. "
                            "Поэтому чат продолжает работать.", "model": "x"}
        result = F.apply_reply_format(value, dialog("Объясни одним предложением."))
        self.assertEqual(result["content"],
                         "Резервирование ИИ переключает провайдеров при сбое.")
        self.assertEqual(result["model"], "x")
        self.assertEqual(value["content"].split()[0], "Привет!")

    def test_one_sentence_accepts_alternate_phrase(self):
        result = F.apply_reply_format(
            {"content": "Первое предложение. Второе предложение."},
            dialog("В одном предложении объясни причину."))
        self.assertEqual(result["content"], "Первое предложение.")

    def test_one_sentence_removes_numbering(self):
        result = F.apply_reply_format(
            {"content": "1. Резервирование защищает от отказов. Второй пункт."},
            dialog("Одним предложением."))
        self.assertEqual(result["content"], "Резервирование защищает от отказов.")

    def test_short_response_is_limited(self):
        long_text = "Понятное объяснение. " + " ".join(["Подробность"] * 145)
        result = F.apply_reply_format(
            {"content": long_text}, dialog("Объясни кратко."))
        self.assertLessEqual(len(result["content"].split()), 80)
        self.assertEqual(result["content"], "Понятное объяснение.")

    def test_short_reasonable_response_preserved(self):
        text = "Резервирование переключает запрос на запасную модель при отказе основной."
        result = F.apply_reply_format(
            {"content": text}, dialog("Расскажи кратко про отказоустойчивость."))
        self.assertEqual(result["content"], text)

    def test_short_requested_list_preserved(self):
        text = "\n".join(str(i) + ". Причина " + str(i)
                         for i in range(1, 11))
        result = F.apply_reply_format(
            {"content": text}, dialog("Кратко перечисли 10 причин."))
        self.assertEqual(result["content"], text)

    def test_code_preserved_when_no_explanations(self):
        text = "def run():\n    return 1"
        result = F.apply_reply_format(
            {"content": text}, dialog("Дай код без пояснений."))
        self.assertEqual(result["content"], text)

    def test_code_fences_are_not_cut_by_sentence_limit(self):
        fence = chr(96) * 3
        text = fence + "python\nprint('1. Hello')\n" + fence
        result = F.apply_reply_format(
            {"content": text}, dialog("Напиши код одним предложением."))
        self.assertEqual(result["content"], text)

    def test_without_explanations_removes_preamble(self):
        result = F.apply_reply_format(
            {"content": "Конечно! Вот ответ: 42"},
            dialog("Назови число без пояснений."))
        self.assertEqual(result["content"], "42")

    def test_unconstrained_long_response_not_modified(self):
        text = "Привет! " + "Подробность. " * 100
        value = {"content": text, "model": "groq"}
        self.assertIs(F.apply_reply_format(value, dialog("Расскажи подробно.")), value)

    def test_latest_history_does_not_impose_previous_limit(self):
        messages = [
            {"role": "user", "content": "Объясни одним предложением."},
            {"role": "assistant", "content": "Первая мысль."},
            {"role": "user", "content": "Теперь подробнее."},
        ]
        value = {"content": "Первая мысль. Вторая мысль."}
        self.assertEqual(F.apply_reply_format(value, messages)["content"],
                         value["content"])


class ProviderFormattingTest(unittest.TestCase):
    class FakeClient:
        calls = []
        replies = []

        def __init__(self, **kwargs):
            pass

        def __enter__(self):
            return self

        def __exit__(self, *args):
            return False

        def post(self, url, headers=None, json=None):
            self.calls.append((url, json))
            code, value = self.replies.pop(0)
            return httpx.Response(
                code,
                request=httpx.Request("POST", url),
                json={"model": json["model"],
                      "choices": [{"message": {"content": value}}]},
            )

    def setUp(self):
        R._COOLDOWNS.clear()
        self.FakeClient.calls = []
        self.FakeClient.replies = []
        self.patcher = patch.object(R, "_key", return_value="TEST-KEY")
        self.patcher.start()

    def tearDown(self):
        self.patcher.stop()
        R._COOLDOWNS.clear()

    def test_groq_one_sentence_uses_format_contract(self):
        self.FakeClient.replies = [
            (200, "Конечно! Резервирование переключает модели при сбоях. Дополнительно...")
        ]
        result = R.ask(dialog("Объясни одним предложением."),
                       client_factory=self.FakeClient)
        self.assertEqual(result["provider"], "groq")
        self.assertEqual(result["content"], "Резервирование переключает модели при сбоях.")
        body = self.FakeClient.calls[0][1]
        self.assertIn("ровно одно законченное", body["messages"][0]["content"])

    def test_openrouter_fallback_keeps_short_format(self):
        self.FakeClient.replies = [
            (403, None),
            (200, "Привет! " + "Детали " * 120)
        ]
        result = R.ask(dialog("Объясни кратко про резервирование ИИ."),
                       client_factory=self.FakeClient)
        self.assertEqual(result["provider"], R.FREE_MODELS[0])
        self.assertLessEqual(len(result["content"].split()), 80)
        self.assertIn("не более 80 слов",
                      self.FakeClient.calls[1][1]["messages"][0]["content"])

    def test_unconstrained_answer_unmodified(self):
        text = "Первое предложение. Второе предложение. Третье предложение."
        self.FakeClient.replies = [(200, text)]
        result = R.ask(dialog("Расскажи подробно про резервирование ИИ."),
                       client_factory=self.FakeClient)
        self.assertEqual(result["content"], text)


if __name__ == "__main__":
    unittest.main()
