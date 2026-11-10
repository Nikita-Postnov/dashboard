"""Проверка изменения адреса и координат сохранённых мест карты."""
import copy
import unittest
from unittest.mock import patch

import dashboard as D


class MapPlaceLocationTests(unittest.IsolatedAsyncioTestCase):
    async def _run(self, places, payload):
        items = copy.deepcopy(places)
        with patch.object(D, "_places_load", return_value=items), \
             patch.object(D, "_per_uid_path", return_value="/fixture/map_places.json"), \
             patch.object(D, "_write_json") as writer:
            result = await D.api_places_location(payload)
        return result, items, writer

    async def test_changes_location_preserving_name_and_extra_fields(self):
        initial = [
            {"name": "Дом", "lat": 55.0, "lon": 37.0,
             "label": "Старый адрес", "custom": {"color": "blue"}},
            {"name": "Работа", "lat": 56.0, "lon": 38.0, "label": "Офис"}
        ]
        result, items, writer = await self._run(initial, {
            "name": "дОМ", "lat": 55.5, "lon": 37.5, "label": "Новый адрес"
        })
        self.assertTrue(result["ok"])
        self.assertTrue(result["changed"])
        self.assertEqual(items[0]["name"], "Дом")
        self.assertEqual(items[0]["custom"], initial[0]["custom"])
        self.assertEqual((items[0]["lat"], items[0]["lon"], items[0]["label"]),
                         (55.5, 37.5, "Новый адрес"))
        self.assertEqual(items[1], initial[1])
        writer.assert_called_once_with("/fixture/map_places.json", items)

    async def test_unmodified_location_does_not_write(self):
        result, _, writer = await self._run(
            [{"name": "Дом", "lat": 55.0, "lon": 37.0, "label": ""}],
            {"name": "Дом", "lat": 55, "lon": 37, "label": ""})
        self.assertTrue(result["ok"])
        self.assertFalse(result["changed"])
        writer.assert_not_called()

    async def test_invalid_coordinates_do_not_write(self):
        for lat, lon in [(91, 0), (0, -181), ("nan", 1),
                         ("inf", 1), ("bad", 2), (None, 0)]:
            result, _, writer = await self._run(
                [{"name": "Дом", "lat": 55.0, "lon": 37.0}],
                {"name": "Дом", "lat": lat, "lon": lon, "label": "Адрес"})
            self.assertFalse(result["ok"])
            writer.assert_not_called()

    async def test_missing_name_and_long_address_do_not_write(self):
        for payload in [
            {"name": "Чужое", "lat": 1, "lon": 2, "label": "Адрес"},
            {"name": "", "lat": 1, "lon": 2, "label": "Адрес"},
            {"name": "Дом", "lat": 1, "lon": 2, "label": "а" * 301},
        ]:
            result, _, writer = await self._run(
                [{"name": "Дом", "lat": 55.0, "lon": 37.0}], payload)
            self.assertFalse(result["ok"])
            writer.assert_not_called()


if __name__ == "__main__":
    unittest.main()
