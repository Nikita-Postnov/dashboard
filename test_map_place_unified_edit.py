"""Проверка единой формы изменения сохранённого места на карте."""
import copy
import unittest
from unittest.mock import patch

import dashboard as D


class MapPlaceUnifiedEditTests(unittest.IsolatedAsyncioTestCase):
    async def run_edit(self, places, payload):
        items = copy.deepcopy(places)
        with patch.object(D, "_places_load", return_value=items), \
             patch.object(D, "_per_uid_path", return_value="/fixture/map_places.json"), \
             patch.object(D, "_write_json") as writer:
            result = await D.api_places_edit(payload)
        return result, items, writer

    async def test_edits_name_address_and_position_in_one_write(self):
        places = [
            {"name": "Дом", "label": "Старый адрес", "lat": 55.0, "lon": 37.0,
             "extra": {"pin": "red"}},
            {"name": "Работа", "label": "Офис", "lat": 56.0, "lon": 38.0},
        ]
        response, items, writer = await self.run_edit(places, {
            "old_name": "дом", "new_name": "Новый дом", "label": "Новый адрес",
            "lat": 55.8, "lon": 37.7,
        })
        self.assertTrue(response["ok"])
        self.assertTrue(response["changed"])
        self.assertEqual(items[0], {
            "name": "Новый дом", "label": "Новый адрес", "lat": 55.8,
            "lon": 37.7, "extra": {"pin": "red"},
        })
        self.assertEqual(items[1], places[1])
        writer.assert_called_once()

    async def test_duplicate_name_does_not_change_any_field(self):
        places = [
            {"name": "Дом", "label": "Домашний", "lat": 55.0, "lon": 37.0},
            {"name": "Работа", "label": "Офис", "lat": 56.0, "lon": 38.0},
        ]
        result, items, writer = await self.run_edit(places, {
            "old_name": "Дом", "new_name": "РАБОТА", "label": "Новый адрес",
            "lat": 1, "lon": 2,
        })
        self.assertFalse(result["ok"])
        self.assertEqual(items, places)
        writer.assert_not_called()

    async def test_unchanged_fields_do_not_write(self):
        places = [{"name": "Дом", "label": "Адрес", "lat": 55.0, "lon": 37.0}]
        result, items, writer = await self.run_edit(places, {
            "old_name": "Дом", "new_name": "Дом", "label": "Адрес",
            "lat": 55.0, "lon": 37.0,
        })
        self.assertTrue(result["ok"])
        self.assertFalse(result["changed"])
        writer.assert_not_called()

    async def test_invalid_inputs_do_not_change_data(self):
        places = [{"name": "Дом", "label": "Адрес", "lat": 55.0, "lon": 37.0}]
        examples = [
            {"new_name": ""},
            {"new_name": "а" * 61},
            {"label": "а" * 301},
            {"lat": 200},
            {"lon": float("inf")},
            {"lat": "abc"},
            {"old_name": "Удалённое место"},
        ]
        for changes in examples:
            data = {"old_name": "Дом", "new_name": "Дом",
                    "label": "Адрес", "lat": 55.0, "lon": 37.0}
            data.update(changes)
            result, items, writer = await self.run_edit(places, data)
            self.assertFalse(result["ok"], data)
            self.assertEqual(items, places)
            writer.assert_not_called()


if __name__ == "__main__":
    unittest.main()
