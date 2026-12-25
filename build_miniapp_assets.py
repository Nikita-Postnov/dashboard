"""Include deferred module changes in the Mini App's existing HTML version."""
import re
import json
from shared_templates import preset_catalog
from pathlib import Path
from miniapp_asset_manifest import asset_paths, asset_digest, stamp_html

root = Path(__file__).resolve().parent
path = root / 'miniapp.html'
html = stamp_html(path.read_bytes(), asset_digest(asset_paths(root))).decode("utf-8")
presets = json.dumps(preset_catalog(), ensure_ascii=False, separators=(',', ':')).replace('<', r'\u003c').replace('>', r'\u003e').replace('&', r'\u0026')
html = re.sub(r'// SHARED-PRESETS:START.*?// SHARED-PRESETS:END',
              lambda _: '// SHARED-PRESETS:START\n  var localPresets=' + presets + ';\n  // SHARED-PRESETS:END', html, flags=re.S)
path.write_text(html, encoding='utf-8')
