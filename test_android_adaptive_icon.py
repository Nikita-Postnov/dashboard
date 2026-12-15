from pathlib import Path
import math
import re
import xml.etree.ElementTree as ET

ROOT = Path(__file__).parent / "android-app"
A = "{http://schemas.android.com/apk/res/android}"


def points(data):
    tokens = re.findall(r"[MLQAZ]|-?\d+(?:\.\d+)?", data)
    i = 0
    current = start = (0., 0.)
    while i < len(tokens):
        op = tokens[i]
        i += 1
        n = {"M":2, "L":2, "Q":4, "A":7, "Z":0}[op]
        values = list(map(float, tokens[i:i+n]))
        i += n
        if op == "M":
            current = start = tuple(values)
        elif op == "L":
            current = tuple(values)
        elif op == "Q":
            x, y = current
            cx, cy, ex, ey = values
            for j in range(101):
                t = j / 100
                yield ((1-t)**2*x+2*t*(1-t)*cx+t*t*ex, (1-t)**2*y+2*t*(1-t)*cy+t*t*ey)
            current = (ex, ey)
        elif op == "A":
            rx, ry, angle, large, sweep, ex, ey = values
            assert rx == ry == 4 and angle == 0 and ex == current[0] == 54
            assert abs(ey-current[1]) == 8
            for j in range(361):
                t = math.radians(j)
                yield (54+4*math.cos(t),25+4*math.sin(t))
            current = (ex, ey)
        else:
            current = start
        yield current


def test_adaptive_geometry_and_layers():
    for layer in ("foreground","monochrome"):
        root = ET.parse(ROOT / "res/drawable" / f"npcore_adaptive_{layer}.xml").getroot()
        assert root.get(A+"width") == root.get(A+"height") == "108dp"
        assert root.get(A+"viewportWidth") == root.get(A+"viewportHeight") == "108"
        p = [xy for node in root.findall("path") for xy in points(node.get(A+"pathData"))]
        assert p
        assert max(math.hypot(x-54,y-54) for x,y in p) <= 33
        assert max(x for x,y in p)-min(x for x,y in p) >= 60
        assert max(y for x,y in p)-min(y for x,y in p) >= 60
    for api in (26,33):
        for name in ("npcore_adaptive","npcore_adaptive_round"):
            root = ET.parse(ROOT / f"res/mipmap-anydpi-v{api}/{name}.xml").getroot()
            assert root.tag == "adaptive-icon"
            assert root.find("background").get(A+"drawable") == "@drawable/npcore_adaptive_background"
            assert root.find("foreground").get(A+"drawable") == "@drawable/npcore_adaptive_foreground"
            if api == 33:
                assert root.find("monochrome").get(A+"drawable") == "@drawable/npcore_adaptive_monochrome"
            else:
                assert root.find("monochrome") is None
    bg = ET.parse(ROOT / "res/drawable/npcore_adaptive_background.xml").getroot()
    assert bg.find("path").get(A+"fillColor").startswith("#FF")
    assert bg.find("path").get(A+"pathData") == "M0,0 L108,0 L108,108 L0,108 Z"


def test_owner_manifest_and_shortcuts():
    app = ET.parse(ROOT / "AndroidManifest.xml").getroot().find("application")
    assert app.get(A+"icon") == "@mipmap/npcore_adaptive"
    assert app.get(A+"roundIcon") == "@mipmap/npcore_adaptive_round"
    shortcuts = ET.parse(ROOT / "res/xml/npcore_shortcuts.xml").getroot()
    assert all(x.get(A+"icon") == "@mipmap/npcore_adaptive" for x in shortcuts)
    release = (ROOT / "build-direct-release.sh").read_text()
    assert "version_code=29" in release and "version_name=1.0.9" in release
    user_variant = release.split("  user)", 1)[1].split("    ;;", 1)[0]
    assert "package=ru.npcore.user" in user_variant
    assert "version_code=13" in user_variant and "version_name=1.0.10" in user_variant
    assert "replace('@mipmap/npcore_adaptive" not in release
