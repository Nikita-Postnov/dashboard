"""Регрессии переименования сохранённых мест карты, без доступа к реальной БД."""
import copy
import unittest
from unittest.mock import patch

import dashboard as D


class MapPlaceRenameTests(unittest.IsolatedAsyncioTestCase):
    async def _run(self, places, old_name, new_name):
        items = copy.deepcopy(places)
        with patch.object(D, "_places_load", return_value=items), \
             patch.object(D, "_per_uid_path", return_value="/fixture/map_places.json"), \
             patch.object(D, "_write_json") as writer:
            result = await D.api_places_rename({
                "old_name": old_name, "new_name": new_name
            })
        return result, items, writer

    async def test_rename_preserves_coordinates_address_and_extra_fields(self):
        original = [
            {"name": "Дом", "lat": 55.5, "lon": 37.6,
             "label": "ул. Примерная, 1", "custom": {"tag": "важное"}},
            {"name": "Работа", "lat": 56.7, "lon": 38.8, "label": "Офис"}
        ]
        result, updated, writer = await self._run(
            original, "Дом", "Дом родителей")
        self.assertEqual(result, {"ok": True, "name": "Дом родителей", "changed": True})
        self.assertEqual(updated[0]["name"], "Дом родителей")
        for key in ("lat", "lon", "label", "custom"):
            self.assertEqual(updated[0][key], original[0][key])
        self.assertEqual(updated[1], original[1])
        writer.assert_called_once_with("/fixture/map_places.json", updated)

    async def test_duplicate_case_insensitive_name_is_rejected(self):
        original = [{"name": "Дом", "lat": 1, "lon": 2},
                    {"name": "Работа", "lat": 3, "lon": 4}]
        result, updated, writer = await self._run(original, "Дом", "рАбОтА")
        self.assertFalse(result["ok"])
        self.assertIn("существует", result["error"])
        self.assertEqual(updated, original)
        writer.assert_not_called()

    async def test_same_name_is_noop(self):
        original = [{"name": "Дом", "lat": 1, "lon": 2}]
        result, updated, writer = await self._run(original, "Дом", " Дом ")
        self.assertEqual(result, {"ok": True, "name": "Дом", "changed": False})
        self.assertEqual(updated, original)
        writer.assert_not_called()

    async def test_case_only_rename_is_allowed(self):
        original = [{"name": "дом", "lat": 1, "lon": 2}]
        result, updated, writer = await self._run(original, "ДОМ", "Дом")
        self.assertTrue(result["ok"])
        self.assertEqual(updated[0]["name"], "Дом")
        writer.assert_called_once()

    async def test_missing_place_preserves_data(self):
        original = [{"name": "Работа", "lat": 1, "lon": 2}]
        result, updated, writer = await self._run(original, "Дом", "Дача")
        self.assertFalse(result["ok"])
        self.assertEqual(updated, original)
        writer.assert_not_called()

    async def test_empty_or_long_names_do_not_write(self):
        original = [{"name": "Дом", "lat": 1, "lon": 2}]
        for name in ("", "   ", "я" * 61):
            result, updated, writer = await self._run(original, "Дом", name)
            self.assertFalse(result["ok"])
            self.assertEqual(updated, original)
            writer.assert_not_called()

    async def test_no_source_name_is_rejected(self):
        result, _, writer = await self._run([{"name": "Дом"}], " ", "Работа")
        self.assertFalse(result["ok"])
        writer.assert_not_called()


if __name__ == "__main__":
    unittest.main()
