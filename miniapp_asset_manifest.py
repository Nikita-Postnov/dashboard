"""One asset fingerprint for the build and the served MiniApp page."""
from pathlib import Path
import hashlib
import re

# The root-level JavaScript files are MiniApp modules (including Android,
# calendar and lazy-loaded modules). Sort names for deterministic builds.
def asset_paths(root):
    return tuple(sorted(Path(root).glob("*.js"), key=lambda path: path.name))


def asset_digest(paths):
    value = hashlib.sha256()
    for path in paths:
        value.update(path.name.encode("utf-8"))
        value.update(b"\0")
        value.update(path.read_bytes())
        value.update(b"\0")
    return value.hexdigest()


_RECORDS_URL = re.compile(rb'(<script\s+src="/miniapp/records\.js)(?:\?v=[^"\s]*)?(")')
_VAULT_URL = re.compile(rb"(/miniapp/vault-tools\.js\?v=)[a-f0-9]{16}")
_COLD_URL = re.compile(rb'(/miniapp/(?:reference|watch|words|storage-tools|performance)\.js\?v=)[a-f0-9]{16}')
_MARKER = re.compile(rb'WORKSPACE-ASSETS:[a-f0-9]{64}')


def stamp_html(raw, digest):
    """Replace both version signals; accept legacy named release tags."""
    encoded = digest.encode("ascii")
    raw, count = _MARKER.subn(b"WORKSPACE-ASSETS:" + encoded, raw)
    if count != 1:
        raise ValueError("miniapp.html: expected one WORKSPACE-ASSETS marker")
    raw, count = _RECORDS_URL.subn(lambda m: m.group(1) + b"?v=" + encoded[:16] + m.group(2), raw)
    if count != 1:
        raise ValueError("miniapp.html: expected one records script")
    raw, count = _VAULT_URL.subn(lambda m: m.group(1) + encoded[:16], raw)
    if count != 1:
        raise ValueError("miniapp.html: expected one vault-tools URL")
    raw, count = _COLD_URL.subn(lambda m: m.group(1) + encoded[:16], raw)
    if count != 5:
        raise ValueError("miniapp.html: expected cold module and performance URLs")
    return raw
