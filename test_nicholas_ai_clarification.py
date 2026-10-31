import json
import unittest

from desk_companion import (
    WINDOWS_NLU_ACTIONS,
    WINDOWS_NLU_GUIDE,
    voice_intent,
    windows_nlu_response,
)


class NicholasAiClarificationTests(unittest.TestCase):
    def test_familiar_phrase_follows_regular_fast_intent(self):
        proposal = {"content": '{"intent":"task_create","text":"Проверить отчёт"}'}
        self.assertEqual(
            voice_intent("Создай задачу проверить отчёт", proposal),
            {"intent": "task_create", "text": "Проверить отчёт"},
        )

    def test_uncertain_voice_command_requests_clarification_without_action(self):
        proposal = {"content": json.dumps({
            "intent": "clarify",
            "question": "Добавить задачу или напоминание?",
        }, ensure_ascii=False)}
        self.assertEqual(
            voice_intent("Запиши мне про звонок", proposal),
            {
                "intent": "clarify",
                "question": "Добавить задачу или напоминание?",
                "text": "Запиши мне про звонок",
            },
        )

    def test_voice_clarification_question_is_length_limited(self):
        proposal = {"content": json.dumps({"intent":"clarify","question":"x" * 1200})}
        result = voice_intent("Создай что-нибудь", proposal)
        self.assertEqual(result["intent"], "clarify")
        self.assertEqual(len(result["question"]), 160)

    def test_invalid_voice_question_fails_to_chat(self):
        for question in ([], {}, "", "да", None):
            payload = {"content": json.dumps({"intent":"clarify","question":question})}
            self.assertEqual(
                voice_intent("Создай что-нибудь", payload)["intent"],
                "chat",
            )

    def test_task_done_requires_explicit_done_intent_and_matching_number(self):
        payload = {"content": '{"intent":"task_done","id":12}'}
        for spoken in ("Покажи задачу 12", "Что с задачей 12?", "Не меняй задачу 12"):
            self.assertEqual(voice_intent(spoken, payload)["intent"], "chat")
        self.assertEqual(
            voice_intent("Отметь задачу 12 выполненной", payload)["intent"],
            "task_done",
        )
        self.assertEqual(
            voice_intent("Отметь задачу 15 выполненной", payload)["intent"],
            "chat",
        )

    def test_windows_intent_can_classify_safe_window_and_media_actions(self):
        self.assertTrue({"focus_browser", "window_minimize", "media_next"}.issubset(WINDOWS_NLU_ACTIONS))
        for spoken, action in (
            ("Выведи мой браузер на передний план", "focus_browser"),
            ("Сверни активное окно", "window_minimize"),
            ("Переключи на следующую песню", "media_next"),
        ):
            parsed = windows_nlu_response(
                spoken, {"content": json.dumps({"intent": "windows", "action": action})}
            )
            self.assertEqual(parsed, {"intent": "windows", "action": action})

    def test_ambiguous_windows_intent_must_not_be_executed(self):
        result = windows_nlu_response(
            "Сделай это с окном",
            {"content": '{"intent":"clarify","question":"Свернуть окно или закрыть?"}'},
        )
        self.assertEqual(result, {
            "intent": "clarify", "question": "Свернуть окно или закрыть?",
        })
        explicit = windows_nlu_response(
            "Сделай это с окном",
            {"content": '{"intent":"windows","action":"window_close","needs_clarification":true}'},
        )
        self.assertEqual(explicit["intent"], "clarify")
        self.assertNotIn("action", explicit)

    def test_deferred_conditional_and_quoted_actions_remain_chat(self):
        examples = (
            ("Когда вернусь, открой калькулятор", "calculator"),
            ("Если понадобится, закрой окно", "window_close"),
            ("Завтра сверни окно", "window_minimize"),
            ("Через 10 минут открой блокнот", "notepad"),
            ("Можешь ли закрыть окно?", "window_close"),
            ("Я сказал «закрой калькулятор»", "window_close"),
        )
        for spoken, action in examples:
            with self.subTest(spoken=spoken):
                proposal = {"content": json.dumps({"intent": "windows", "action": action})}
                self.assertEqual(windows_nlu_response(spoken, proposal), {"intent": "chat"})

    def test_named_action_must_be_current_not_future_or_quoted(self):
        for spoken in ("Когда понадобится, закрой Telegram",
                       "Завтра закрой Telegram",
                       "Я сказал «закрой Telegram»"):
            with self.subTest(spoken=spoken):
                proposal = {"content": json.dumps({
                    "intent": "windows_target", "action": "window_close", "target": "Telegram",
                })}
                self.assertEqual(windows_nlu_response(spoken, proposal), {"intent": "chat"})

    def test_immediate_named_action_still_allowed(self):
        proposal = {"content": json.dumps({
            "intent": "windows_target", "action": "window_close", "target": "Telegram",
        })}
        self.assertEqual(windows_nlu_response("Закрой Telegram", proposal), {
            "intent": "windows_target", "action": "window_close", "target": "telegram",
        })

    def test_ai_cannot_invent_unapproved_action(self):
        answer = {"content": '{"intent":"windows","action":"shell_execute"}'}
        self.assertEqual(windows_nlu_response("Запусти неизвестную программу", answer), {"intent":"chat"})

    def test_safe_windows_prompt_mentions_speech_errors_and_clarification(self):
        self.assertIn("ошибки распознавания русской речи", WINDOWS_NLU_GUIDE)
        self.assertIn("clarify", WINDOWS_NLU_GUIDE)


if __name__ == "__main__":
    unittest.main()
