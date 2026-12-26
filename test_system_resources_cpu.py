"""CPU formula, sampling and actual dashboard resource API with synthetic inputs."""
import asyncio
import json

import pytest

import dashboard as D
import system_resources as R


def stat(fields):
    return "cpu  " + " ".join(map(str, fields))


def test_linux_cpu_uses_all_eight_fields_and_does_not_double_count_guest():
    before = R.cpu_counters(stat([100, 20, 30, 200, 40, 5, 10, 4, 50, 5]))
    after = R.cpu_counters(stat([120, 25, 45, 250, 50, 10, 15, 14, 70, 10]))
    # user=20 nice=5 system=15 idle=50 iowait=10 irq=5 softirq=5 steal=10
    # busy=60 / total=120; 25 guest ticks are already included in user/nice.
    assert R.cpu_metrics(before, after, 1.037) == {
        "cpu": "50.0", "cpu_pct": 50.0, "cpu_steal_pct": 8.3, "cpu_sample_seconds": 1.037
    }


@pytest.mark.parametrize("index,expected", [(0, 100.0), (1, 100.0), (2, 100.0),
    (3, 0.0), (4, 0.0), (5, 100.0), (6, 100.0), (7, 100.0)])
def test_each_linux_cpu_category_has_correct_meaning(index, expected):
    first = (100,) * 8
    second = list(first)
    second[index] += 100
    result = R.cpu_metrics(first, tuple(second), 1.0)
    assert result["cpu_pct"] == expected
    assert result["cpu_steal_pct"] == (100.0 if index == 7 else 0.0)
    assert result["cpu"] == f"{expected:.1f}"


@pytest.mark.parametrize("second,seconds", [
    ((100,) * 8, 1),  # no total delta
    ((0,) * 8, 1),  # reset or reboot
    ((110, 110, 110, 110, 99, 110, 110, 110), 1),  # iowait can decrease
    ((110,) * 8, 0),
    ((110,) * 8, float("nan")),
    ((110,) * 8, float("inf")),
    ((110,) * 4, 1),
])
def test_unreliable_sample_does_not_fabricate_zero(second, seconds):
    assert R.cpu_metrics((100,) * 8, second, seconds) == {
        "cpu": "", "cpu_pct": None, "cpu_steal_pct": None, "cpu_sample_seconds": None
    }


@pytest.mark.parametrize("line", ["cpu0 1 2 3 4 5 6 7 8", "cpu 1 2 3 4",
    "cpu 1 2 3 4 5 6 7 bad", "cpu -1 2 3 4 5 6 7 8", ""])
def test_malformed_proc_stat_line_is_rejected(line):
    with pytest.raises(ValueError):
        R.cpu_counters(line)


@pytest.mark.parametrize("failure", [False, True])
def test_cpu_sampler_reads_twice_over_one_second_and_reports_actual_time(monkeypatch, failure):
    reads, sleeps = [], []
    ticks = iter([100.0, 101.031])
    def read(path):
        assert path == "/proc/stat"
        reads.append(path)
        if failure and len(reads) == 2:
            raise OSError("fixture: unavailable")
        return stat([100] * 8 if len(reads) == 1 else [120,100,100,180,100,100,100,100])

    async def sleep(seconds):
        sleeps.append(seconds)

    # Replace the module reference rather than the shared time/asyncio module.
    from types import SimpleNamespace
    monkeypatch.setattr(R, "_proc_line", read)
    monkeypatch.setattr(R, "time", SimpleNamespace(monotonic=lambda: next(ticks)))
    monkeypatch.setattr(R, "asyncio", SimpleNamespace(sleep=sleep))
    result = asyncio.run(R._sample_cpu())
    assert reads == ["/proc/stat", "/proc/stat"] and sleeps == [1.0]
    assert result["cpu_pct"] == (None if failure else 20.0)
    assert result["cpu_sample_seconds"] == (None if failure else 1.031)


def test_overlapping_calls_share_fresh_snapshot_but_next_refresh_samples_again(monkeypatch):
    async def scenario():
        started, release = asyncio.Event(), asyncio.Event()
        measurements = []
        async def collect():
            measurements.append(len(measurements)+1)
            started.set()
            await release.wait()
            return {"cpu": str(measurements[-1])}
        monkeypatch.setattr(R, "_collect", collect)
        monkeypatch.setattr(R, "_inflight", None)
        first = asyncio.create_task(R.get_system())
        await started.wait()
        cancelled = asyncio.create_task(R.get_system())
        second = asyncio.create_task(R.get_system())
        await asyncio.sleep(0)
        cancelled.cancel()
        with pytest.raises(asyncio.CancelledError):
            await cancelled
        assert measurements == [1]
        release.set()
        a, b = await asyncio.gather(first, second)
        assert a == b == {"cpu": "1"} and a is not b
        a["cpu"] = "mutated locally"
        assert b["cpu"] == "1"
        assert await R.get_system() == {"cpu": "2"}
        assert measurements == [1, 2]
    asyncio.run(scenario())


def test_api_system_resources_uses_cpu_sample_and_parallel_commands(monkeypatch):
    async def scenario():
        command_calls = set()
        ready = asyncio.Event()
        values = {
            ("free", "-m"): "total used free shared buff/cache available\nMem: 2000 500 800 0 700 1500",
            ("df", "-hP", "/"): "Filesystem Size Used Avail Capacity Mounted on\n/dev/vda 20G 14G 6G 70% /",
            ("uptime", "-p"): "up 1 week, 2 days, 3 hours, 4 minutes",
        }
        samples = []
        async def cpu():
            samples.append(True)
            await asyncio.wait_for(ready.wait(), 1)
            return R.cpu_metrics((100,) * 8, (125,100,100,175,100,100,100,100), 1.02)
        async def command(*args):
            command_calls.add(args)
            if command_calls == set(values):
                ready.set()
            await asyncio.wait_for(ready.wait(), 1)
            return values[args]
        monkeypatch.setattr(R, "_sample_cpu", cpu)
        monkeypatch.setattr(R, "_command", command)
        monkeypatch.setattr(R, "_proc_line", lambda path: "0.12 0.34 0.56 1/100 120")
        monkeypatch.setattr(R, "_inflight", None)
        response = await D.api_system_resources()
        data = json.loads(response.body)
        assert response.headers["cache-control"].startswith("no-store")
        assert data["system"] == {
            "cpu": "25.0", "cpu_pct": 25.0, "cpu_steal_pct": 0.0, "cpu_sample_seconds": 1.02,
            "mem": "500/2000", "mem_pct": 25, "disk": "14G/20G (70%)", "disk_pct": 70,
            "uptime": "up 1 week, 2 days, 3 hours, 4 minutes",
            "uptime_short": "1н 2д 3ч", "load": "0.12 0.34 0.56",
        }
        assert data["ts"] and samples == [True] and command_calls == set(values)
    asyncio.run(scenario())


def test_unknown_cpu_api_and_legacy_view_never_show_fake_zero(monkeypatch):
    async def cpu():
        return R.cpu_metrics((), (), 0)
    async def command(*args):
        return ""
    monkeypatch.setattr(R, "_sample_cpu", cpu)
    monkeypatch.setattr(R, "_command", command)
    monkeypatch.setattr(R, "_proc_line", lambda path: "")
    monkeypatch.setattr(R, "_inflight", None)
    response = asyncio.run(D.api_system_resources())
    system = json.loads(response.body)["system"]
    assert system["cpu"] == "" and system["cpu_pct"] is None
    assert system["cpu_sample_seconds"] is None and system["cpu_steal_pct"] is None
    assert system["mem_pct"] is None and system["disk_pct"] is None
    html = D._render_system(system)
    assert 'CPU</span><span class="metric-val">—</span>' in html


def test_timed_out_resource_utility_is_killed_and_not_reported(monkeypatch):
    async def scenario():
        class Process:
            returncode = None
            killed = False
            async def communicate(self):
                await asyncio.Event().wait()
            def kill(self):
                self.killed = True
                self.returncode = -9
            async def wait(self):
                return self.returncode
        proc = Process()
        async def create(*args, **kwargs):
            assert args == ("df", "-hP", "/")
            assert kwargs["env"]["LC_ALL"] == "C"
            return proc
        monkeypatch.setattr(R.asyncio, "create_subprocess_exec", create)
        monkeypatch.setattr(R, "COMMAND_TIMEOUT_SECONDS", 0.001)
        assert await R._command("df", "-hP", "/") == ""
        assert proc.killed
    asyncio.run(scenario())
