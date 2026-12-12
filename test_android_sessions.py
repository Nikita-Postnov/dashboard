import concurrent.futures
import sqlite3

import pytest

from android_sessions import AccessDenied, DeviceLimit, Store, PAIR_TTL, SESSION_TTL, MAX_DEVICES


@pytest.fixture
def env(tmp_path):
    now = [1000000]
    allowed = {1, 2}
    path = tmp_path / "android_sessions.db"
    store = Store(path, allowed.__contains__, lambda: now[0])
    return store, now, allowed, path


def enroll(store, uid=1, name="Android"):
    return store.pair(store.issue(uid)["code"], name)


def test_pair_and_hashes(env):
    store, _, _, path = env
    code = store.issue(1)["code"]
    assert len(code) == 32
    result = store.pair(code, "  Xiaomi   Phone  ")
    token = result["token"]
    assert len(token) == 43
    assert store.authenticate(token) == 1
    assert store.devices(1)[0]["name"] == "Xiaomi Phone"
    assert "digest" not in store.devices(1)[0]
    with sqlite3.connect(path) as c:
        assert c.execute("SELECT COUNT(*) FROM android_codes").fetchone()[0] == 0
        digest = c.execute("SELECT digest FROM android_devices").fetchone()[0]
        assert len(digest) == 64 and digest != token
    assert token.encode() not in path.read_bytes()
    assert code.encode() not in path.read_bytes()
    with pytest.raises(AccessDenied):
        store.pair(code, "Again")


def test_reissue_and_expiry(env):
    store, now, _, _ = env
    old = store.issue(1)["code"]
    current = store.issue(1)["code"]
    with pytest.raises(AccessDenied):
        store.pair(old, "Phone")
    now[0] += PAIR_TTL
    with pytest.raises(AccessDenied):
        store.pair(current, "Phone")
    result = enroll(store)
    now[0] += SESSION_TTL
    with pytest.raises(AccessDenied):
        store.authenticate(result["token"])
    assert store.devices(1) == []


def test_revoke_and_isolation(env):
    store, _, _, _ = env
    a = enroll(store, 1)
    b = enroll(store, 2)
    assert store.revoke(2, a["device_id"]) is False
    assert store.authenticate(a["token"]) == 1
    assert store.revoke(1, a["device_id"]) is True
    with pytest.raises(AccessDenied):
        store.authenticate(a["token"])
    assert store.authenticate(b["token"]) == 2
    store.disconnect(b["token"])
    with pytest.raises(AccessDenied):
        store.authenticate(b["token"])


def test_account_removed_and_revoke_all(env):
    store, _, allowed, _ = env
    a = enroll(store)
    pending = store.issue(1)["code"]
    allowed.remove(1)
    with pytest.raises(AccessDenied):
        store.authenticate(a["token"])
    with pytest.raises(AccessDenied):
        store.pair(pending, "Phone")
    allowed.add(1)
    store.revoke_all(1)
    with pytest.raises(AccessDenied):
        store.authenticate(a["token"])
    with pytest.raises(AccessDenied):
        store.pair(pending, "Phone")


def test_limit_does_not_consume_code(env):
    store, _, _, _ = env
    enrolled = [enroll(store) for _ in range(MAX_DEVICES)]
    code = store.issue(1)["code"]
    with pytest.raises(DeviceLimit):
        store.pair(code, "Extra")
    assert len(store.devices(1)) == MAX_DEVICES
    store.revoke(1, enrolled[0]["device_id"])
    assert store.pair(code, "Extra")["token"]


def test_concurrent_pair_single_winner(env):
    store, _, _, path = env
    code = store.issue(1)["code"]

    def attempt(_):
        other = Store(path, lambda uid: uid == 1, store.clock)
        try:
            return other.pair(code, "Phone")
        except AccessDenied:
            return None

    with concurrent.futures.ThreadPoolExecutor(max_workers=8) as pool:
        results = list(pool.map(attempt, range(8)))
    assert sum(result is not None for result in results) == 1
    assert len(store.devices(1)) == 1


@pytest.mark.parametrize("bad", [None, "", "x"*43, "я"*43, 123, "x"*44])
def test_bad_token(env, bad):
    with pytest.raises(AccessDenied):
        env[0].authenticate(bad)


def test_invalid_identity_and_name(env):
    store, _, _, _ = env
    for uid in (0, True, 3, "1"):
        with pytest.raises(AccessDenied):
            store.issue(uid)
    code = store.issue(1)["code"]
    for name in ("", " "*4, "a"*65, None):
        with pytest.raises(ValueError):
            store.pair(code, name)
    assert store.pair(code, "Phone")["token"]


def test_user_link_retries_are_atomic_and_secrets_not_stored(env):
    import hashlib
    import secrets
    store, _, _, path = env
    proof = secrets.token_urlsafe(32)
    challenge = hashlib.sha256(proof.encode("ascii")).hexdigest()
    assert store.redeem_user_link(proof,"Phone") == {"pending":True}
    store.approve_user_link(1,challenge)
    store.approve_user_link(1,challenge)
    with pytest.raises(AccessDenied):
        store.approve_user_link(2,challenge)
    with concurrent.futures.ThreadPoolExecutor(max_workers=8) as pool:
        results = list(pool.map(lambda _: Store(path, store.allowed, store.clock).redeem_user_link(proof,"Phone"), range(8)))
    assert len({r["token"] for r in results}) == 1
    assert len({r["device_id"] for r in results}) == 1
    token = results[0]["token"]
    assert token != proof and store.authenticate_full(token) == 1
    assert len(store.devices(1)) == 1
    assert proof.encode() not in path.read_bytes()
    assert token.encode() not in path.read_bytes()
    assert store.revoke(1,results[0]["device_id"])
    with pytest.raises(AccessDenied):
        store.redeem_user_link(proof,"Phone")


def test_user_link_expiry_and_revoke_all(env):
    import hashlib
    import secrets
    from android_sessions import LINK_TTL
    store, now, allowed, _ = env
    proof = secrets.token_urlsafe(32)
    challenge = hashlib.sha256(proof.encode("ascii")).hexdigest()
    store.approve_user_link(1,challenge)
    now[0] += LINK_TTL-1
    store.approve_user_link(1,challenge)  # Must not extend the approval.
    now[0] += 1
    with pytest.raises(AccessDenied):
        store.redeem_user_link(proof,"Phone")
    with pytest.raises(AccessDenied):
        store.approve_user_link(1,challenge)
    second = secrets.token_urlsafe(32)
    c2 = hashlib.sha256(second.encode("ascii")).hexdigest()
    store.approve_user_link(1,c2)
    allowed.remove(1)
    with pytest.raises(AccessDenied):
        store.redeem_user_link(second,"Phone")
    allowed.add(1)
    store.revoke_all(1)
    with pytest.raises(AccessDenied):
        store.redeem_user_link(second,"Phone")
    with pytest.raises(AccessDenied):
        store.approve_user_link(1,c2)


def test_user_link_device_limit(env):
    import hashlib
    import secrets
    store, _, _, _ = env
    devices = [enroll(store) for _ in range(MAX_DEVICES)]
    proof = secrets.token_urlsafe(32)
    store.approve_user_link(1,hashlib.sha256(proof.encode("ascii")).hexdigest())
    with pytest.raises(DeviceLimit):
        store.redeem_user_link(proof,"Phone")
    store.revoke(1,devices[0]["device_id"])
    assert store.authenticate_full(store.redeem_user_link(proof,"Phone")["token"]) == 1
