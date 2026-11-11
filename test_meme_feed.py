import hashlib
import sqlite3
import tempfile
import unittest
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from unittest.mock import patch

import meme_feed as feed


def item(number):
    return {"image": "https://example.org/meme/" + str(number) + ".jpg"}


def normalize(rows, kind, uid):
    return [
        {"id": hashlib.sha256(row["image"].encode()).hexdigest()[:16],
         "kind": kind, "title": "Meme", "url": row["image"]}
        for row in rows
    ]


class MemeFeedTests(unittest.TestCase):
    def setUp(self):
        self.folder = tempfile.TemporaryDirectory()
        self.path = Path(self.folder.name) / "meme_feed.sqlite3"
        self.random = patch.object(feed.secrets, "randbelow", return_value=0)
        self.random.start()

    def tearDown(self):
        self.random.stop()
        self.folder.cleanup()

    def next(self, uid, provider, kind="image", query="", seed=()):
        return feed.next_batch(
            uid, query, kind, None, provider, normalize,
            db_path=self.path, seed_ids=seed,
        )

    def test_first_visit_moves_to_new_page_after_reopen(self):
        requests = []

        def provider(query, kind, page, proxy):
            requests.append((query, page))
            return [item(page)]

        first = self.next(111, provider)
        after_relaunch = self.next(111, provider)
        self.assertNotEqual(first["items"][0]["id"], after_relaunch["items"][0]["id"])
        self.assertEqual(requests, [("смешные мемы", 1), ("смешные мемы", 2)])
        self.assertTrue(self.path.exists())

    def test_video_search_has_bounded_attempts_and_starts_on_first_page(self):
        requests = []

        def provider(query, kind, page, proxy):
            requests.append((query, kind, page))
            return []

        result = self.next(111, provider, kind="video")
        self.assertTrue(result["exhausted"])
        self.assertEqual(result["attempts"], 2)
        self.assertEqual(len(requests), 2)
        self.assertTrue(all(kind == "video" and page == 1
                            for _, kind, page in requests))

    def test_repeated_provider_results_never_reappear(self):
        def provider(*_):
            return [item("same")]

        first = self.next(111, provider)
        second = self.next(111, provider)
        self.assertEqual(len(first["items"]), 1)
        self.assertEqual(second["items"], [])
        self.assertTrue(second["exhausted"])

    def test_seed_from_previous_telegram_session(self):
        ident = normalize([item("old")], "image", 111)[0]["id"]

        def provider(*_):
            return [item("old")]

        result = self.next(111, provider, seed=[ident])
        self.assertEqual(result["items"], [])

    def test_queries_rotate_after_ten_visits(self):
        queries = []

        def provider(query, kind, page, proxy):
            queries.append((query, page))
            return [item(str(len(queries)))]

        for _ in range(11):
            self.assertEqual(len(self.next(111, provider)["items"]), 1)
        self.assertEqual(queries[9], ("смешные мемы", 10))
        self.assertEqual(queries[10], ("новые мемы", 1))

    def test_isolation_by_user_and_type_and_query(self):
        def provider(*_):
            return [item("same")]

        self.assertEqual(len(self.next(111, provider)["items"]), 1)
        self.assertEqual(len(self.next(222, provider)["items"]), 1)
        self.assertEqual(len(self.next(111, provider, kind="gif")["items"]), 1)
        self.assertEqual(len(self.next(111, provider, query="кошки")["items"]), 1)
        self.assertEqual(self.next(111, provider)["items"], [])

    def test_database_contains_only_hashes_and_cursor(self):
        def provider(*_):
            return [item("secret-url")]

        self.next(111, provider, query="приватный запрос")
        database = self.path.read_bytes()
        self.assertNotIn(b"example.org", database)
        self.assertNotIn("приватный запрос".encode(), database)
        with sqlite3.connect(self.path) as db:
            self.assertEqual(db.execute("SELECT COUNT(*) FROM meme_feed_seen").fetchone()[0], 1)

    def test_concurrent_requests_do_not_duplicate_items(self):
        def provider(*_):
            return [item("same")]

        with ThreadPoolExecutor(max_workers=4) as pool:
            results = list(pool.map(lambda _: self.next(111, provider), range(4)))
        self.assertEqual(sum(len(row["items"]) for row in results), 1)

    def test_provider_failure_does_not_reuse_previous_results(self):
        def failed(*_):
            raise RuntimeError("Source unavailable")

        with self.assertRaises(RuntimeError):
            self.next(111, failed)

        def recovered(query, kind, page, proxy):
            return [item(page)]

        batch = self.next(111, recovered)
        self.assertEqual(len(batch["items"]), 1)


if __name__ == "__main__":
    unittest.main()
