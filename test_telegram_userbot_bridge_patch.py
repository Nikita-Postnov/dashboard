from scripts.prepare_telegram_userbot_bridge import patched, patched_once_check
import pytest

SOURCE = """def main():
    client = make_client(session)
    @client.on(events.NewMessage(incoming=True))
    async def handler(event):
        await monitor(event)
    async def run():
        await client.start()
        await client.get_me()
        stop_event = asyncio.Event()
        async with _dm_media.read_gate(client, _monitoring_enabled), aiohttp.ClientSession(timeout=timeout) as http:
            worker_task = asyncio.create_task(_outbox_worker(http, client, stop_event))
            try:
                await client.run_until_disconnected()
            finally:
                stop_event.set()
                worker_task.cancel()
    with client:
        client.loop.run_until_complete(run())
"""


def test_preserves_existing_monitor_and_idempotent():
    result = patched(SOURCE)
    assert patched_once_check(result) == 1
    assert result.replace("        import npcore_telegram_bridge\n", "").replace(
        "npcore_telegram_bridge.optional_serve(client), ", "") == SOURCE
    assert patched(result) == result


@pytest.mark.parametrize("old,new", [
    ("client.start()", "client.connect()"),
    ("_dm_media.read_gate", "different_gate"),
    ("async def run()", "async def other()"),
])
def test_unexpected_structure_rejected(old, new):
    with pytest.raises(ValueError):
        patched(SOURCE.replace(old,new))
