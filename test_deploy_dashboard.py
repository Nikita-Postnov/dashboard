"""Verify repeat-safe dashboard deployment with real git and mocked service commands."""
import os
from pathlib import Path
import subprocess

import pytest

SCRIPT = Path(__file__).with_name("deploy-dashboard.sh")


@pytest.fixture
def deploy_case(tmp_path):
    workdir = tmp_path / "dashboard"
    workdir.mkdir()
    (workdir / "deploy-dashboard.sh").write_bytes(SCRIPT.read_bytes())

    def git(*args):
        return subprocess.check_output(["git", *args], cwd=workdir, text=True).strip()

    git("init", "-q", "-b", "master")
    git("config", "user.name", "Deploy test")
    git("config", "user.email", "deploy-test@example.invalid")
    file = workdir / "version.txt"
    file.write_text("before")
    git("add", ".")
    git("commit", "-qm", "before")
    previous = git("rev-parse", "HEAD")
    file.write_text("after")
    git("commit", "-qam", "after")
    target = git("rev-parse", "HEAD")

    mock_bin = tmp_path / "bin"
    mock_bin.mkdir()
    for name, body in {
        "systemctl": "if [ \"$1\" = is-active ]; then [ \"${MOCK_ACTIVE:-1}\" = 1 ]; else exit 99; fi\n",
        "curl": "printf 200\n",
        "node": "[ \"${MOCK_TEST_FAIL:-0}\" = 0 ]\n",
        "python3": "exit 0\n",
    }.items():
        executable = mock_bin / name
        executable.write_text("#!/usr/bin/env bash\n" + body)
        executable.chmod(0o755)
    mock_safe = tmp_path / "safe-deploy.sh"
    mock_safe.write_text("#!/usr/bin/env bash\nprintf '%s:%s\\n' \"$1\" \"$2\" >> \"$MOCK_DEPLOY_LOG\"\nexit \"${MOCK_DEPLOY_FAIL:-0}\"\n")
    mock_safe.chmod(0o755)
    state_file = tmp_path / "installed.sha"
    deploy_log = tmp_path / "calls.txt"
    env = {
        **os.environ,
        "PATH": str(mock_bin) + os.pathsep + os.environ["PATH"],
        "NPCORE_DASHBOARD_DEPLOY_STATE": str(state_file),
        "NPCORE_DASHBOARD_DEPLOY_LOCK": str(tmp_path / "deploy.lock"),
        "NPCORE_SAFE_DEPLOY_SCRIPT": str(mock_safe),
        "MOCK_DEPLOY_LOG": str(deploy_log),
    }

    def run(*args, **overrides):
        return subprocess.run(
            ["bash", str(workdir / "deploy-dashboard.sh"), *args],
            capture_output=True, text=True, timeout=15,
            env={**env, **{key: str(value) for key, value in overrides.items()}},
        )

    return run, previous, target, state_file, deploy_log


def test_repeated_command_is_a_noop_after_success(deploy_case):
    run, previous, target, state, calls = deploy_case
    first = run(target, previous)
    assert first.returncode == 0, first.stderr + first.stdout
    assert state.read_text().strip() == target
    assert calls.read_text().splitlines() == ["dashboard:" + previous]
    again = run(target, previous)
    assert again.returncode == 0 and "ALREADY DEPLOYED" in again.stdout
    assert calls.read_text().splitlines() == ["dashboard:" + previous]


def test_failure_keeps_command_retryable_and_never_marks_it_installed(deploy_case):
    run, previous, target, state, calls = deploy_case
    failed = run(target, previous, MOCK_TEST_FAIL=1)
    assert failed.returncode != 0 and not state.exists() and not calls.exists()
    completed = run(target, previous)
    assert completed.returncode == 0 and state.read_text().strip() == target


def test_failed_restart_does_not_mark_the_revision_installed(deploy_case):
    run, previous, target, state, calls = deploy_case
    failed = run(target, previous, MOCK_DEPLOY_FAIL=1)
    assert failed.returncode != 0 and not state.exists()
    assert calls.read_text().splitlines() == ["dashboard:" + previous]
    completed = run(target, previous)
    assert completed.returncode == 0 and state.read_text().strip() == target


def test_refuses_untracked_first_deploy_and_bad_sha(deploy_case):
    run, previous, target, state, calls = deploy_case
    assert run(target).returncode == 2
    assert run("master", previous).returncode == 2
    assert not state.exists() and not calls.exists()


def _unrelated_history_marker(state):
    """Create a valid commit SHA which has no common ancestor with master."""
    workdir = state.parent / "dashboard"
    tree = subprocess.check_output(
        ["git", "rev-parse", "HEAD^{tree}"], cwd=workdir, text=True
    ).strip()
    marker = subprocess.check_output(
        ["git", "commit-tree", tree, "-m", "unrelated installed history"],
        cwd=workdir, text=True,
    ).strip()
    state.write_text(marker + "\n")
    return marker


def test_divergent_stored_marker_can_use_explicit_known_good_fallback(deploy_case):
    run, previous, target, state, calls = deploy_case
    stale_marker = _unrelated_history_marker(state)
    assert stale_marker != previous

    result = run(target, previous)
    assert result.returncode == 0, result.stderr + result.stdout
    assert "divergent history" in result.stdout
    assert "using explicit last-working commit" in result.stdout
    assert calls.read_text().splitlines() == ["dashboard:" + previous]
    assert state.read_text().strip() == target


def test_divergent_stored_marker_rejects_missing_or_unsafe_fallback(deploy_case):
    run, previous, target, state, calls = deploy_case
    _unrelated_history_marker(state)

    assert run(target).returncode == 2
    assert run(target, target).returncode == 2
    assert not calls.exists()
