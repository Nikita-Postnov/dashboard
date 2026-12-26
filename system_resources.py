"""Fresh resource snapshots for the owner-only dashboard (Linux, no shell pipelines)."""
from __future__ import annotations

import asyncio
import os
import math
import re
import time

CPU_SAMPLE_SECONDS = 1.0
COMMAND_TIMEOUT_SECONDS = 2.0
# Linux /proc/stat CPU counters: user, nice, system, idle, iowait, irq,
# softirq, steal. guest and guest_nice are already contained in user/nice.
CPU_FIELDS = 8


def _proc_line(path: str) -> str:
    with open(path, encoding="ascii") as source:
        return source.readline().strip()


def cpu_counters(line: str) -> tuple[int, ...]:
    fields = line.split()
    if not fields or fields[0] != "cpu" or len(fields) < CPU_FIELDS + 1:
        raise ValueError("Missing aggregate Linux CPU counters")
    counters = tuple(int(value) for value in fields[1:CPU_FIELDS + 1])
    if any(value < 0 for value in counters):
        raise ValueError("Negative CPU counter")
    return counters


def cpu_metrics(before: tuple[int, ...], after: tuple[int, ...], seconds: float) -> dict:
    """Percent of aggregate capacity not idle/iowait, with steal explicitly included.

    A lower counter (even iowait, which Linux documents can decrease), zero
    total delta, missing data or reset cannot establish utilization. Never
    substitute an idle or busy value for such a sample.
    """
    unknown = {"cpu": "", "cpu_pct": None, "cpu_steal_pct": None, "cpu_sample_seconds": None}
    if len(before) != CPU_FIELDS or len(after) != CPU_FIELDS or not math.isfinite(seconds) or not seconds > 0:
        return unknown
    delta = tuple(new - old for old, new in zip(before, after))
    total = sum(delta)
    if total <= 0 or any(value < 0 for value in delta):
        return unknown
    busy = total - delta[3] - delta[4]
    pct = round(busy * 100 / total, 1)
    return {
        "cpu": f"{pct:.1f}", "cpu_pct": pct,
        "cpu_steal_pct": round(delta[7] * 100 / total, 1),
        "cpu_sample_seconds": round(seconds, 3),
    }


async def _sample_cpu() -> dict:
    try:
        before = cpu_counters(_proc_line("/proc/stat"))
        started = time.monotonic()
        await asyncio.sleep(CPU_SAMPLE_SECONDS)
        after = cpu_counters(_proc_line("/proc/stat"))
        return cpu_metrics(before, after, time.monotonic() - started)
    except (OSError, ValueError):
        return cpu_metrics((), (), 0)


async def _command(*args: str) -> str:
    """Run one read-only resource utility without a shell or unbounded wait."""
    try:
        proc = await asyncio.create_subprocess_exec(
            *args, stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.DEVNULL,
            env={**os.environ, "LC_ALL": "C"},
        )
    except OSError:
        return ""
    try:
        out, _ = await asyncio.wait_for(proc.communicate(), COMMAND_TIMEOUT_SECONDS)
        return out.decode(errors="replace").strip() if proc.returncode == 0 else ""
    except (asyncio.TimeoutError, asyncio.CancelledError) as failure:
        if proc.returncode is None:
            try:
                proc.kill()
            except ProcessLookupError:
                pass
            try:
                await asyncio.wait_for(proc.wait(), 0.2)
            except asyncio.TimeoutError:
                pass
        if isinstance(failure, asyncio.CancelledError):
            raise
        return ""


def _memory(value: str) -> tuple[str, int | None]:
    for row in value.splitlines():
        fields = row.split()
        if fields and fields[0] == "Mem:" and len(fields) >= 3:
            try:
                total, used = int(fields[1]), int(fields[2])
                if total > 0 and 0 <= used <= total:
                    return f"{used}/{total}", round(used * 100 / total)
            except ValueError:
                pass
            break
    return "", None


def _disk(value: str) -> tuple[str, int | None]:
    rows = value.splitlines()
    fields = rows[-1].split() if len(rows) >= 2 else []
    # df -P uses one row per filesystem; take the final five fields so the
    # filesystem-device column need not be a single token.
    if len(fields) >= 6 and fields[-1] == "/" and re.fullmatch(r"\d+%", fields[-2]):
        pct = int(fields[-2][:-1])
        return f"{fields[-4]}/{fields[-5]} ({pct}%)", pct
    return "", None


def _uptime_short(value: str) -> str:
    parts = []
    for unit, suffix in (("week", "н"), ("day", "д"), ("hour", "ч"), ("minute", "м")):
        found = re.search(r"(\d+)\s+" + unit, value)
        if found:
            parts.append(found.group(1) + suffix)
    return " ".join(parts[:3])


def _load() -> str:
    try:
        fields = _proc_line("/proc/loadavg").split()[:3]
        if len(fields) == 3 and all(re.fullmatch(r"\d+(?:\.\d+)?", field) for field in fields):
            return " ".join(fields)
    except (OSError, ValueError):
        pass
    return ""


async def _collect() -> dict:
    # CPU measurement runs concurrently with the independent utility reads;
    # LC_ALL=C preserves the existing strings and numeric parsing everywhere.
    cpu, mem_value, disk_value, uptime = await asyncio.gather(
        _sample_cpu(), _command("free", "-m"), _command("df", "-hP", "/"),
        _command("uptime", "-p"),
    )
    mem, mem_pct = _memory(mem_value)
    disk, disk_pct = _disk(disk_value)
    return {**cpu, "mem": mem, "mem_pct": mem_pct, "disk": disk, "disk_pct": disk_pct,
            "uptime": uptime, "uptime_short": _uptime_short(uptime), "load": _load()}


_inflight: asyncio.Task | None = None


async def get_system() -> dict:
    """Coalesce simultaneous callers, but never serve a completed cached sample.

    Shield the shared in-progress measurement so one disconnected client does
    not cancel it for the others. Each caller gets its own result dictionary.
    """
    global _inflight
    if (_inflight is None or _inflight.done()
            or _inflight.get_loop() is not asyncio.get_running_loop()):
        _inflight = asyncio.create_task(_collect())
    return dict(await asyncio.shield(_inflight))
