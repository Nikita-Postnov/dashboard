"""Include deferred module changes in the Mini App's existing HTML version."""
import hashlib
import re
import json
from shared_templates import preset_catalog
from pathlib import Path

root = Path(__file__).resolve().parent
value = hashlib.sha256()
for name in ('miniapp_workspace.js', 'miniapp_records.js', 'miniapp_devtools.js', 'miniapp_qa_tools.js', 'miniapp_receipts.js','miniapp_shared_images.js','miniapp_calculator.js','miniapp_today_shared_widget.js'):
    value.update(name.encode())
    value.update((root / name).read_bytes())
path = root / 'miniapp.html'
html = path.read_text()
#НП: При обновлении JavaScript меняем URL скрипта, чтобы Telegram не отдавал старый файл.
html = re.sub(r'(<script src="/miniapp/records\.js)(?:\?v=[a-f0-9]+)?(" defer></script>)',
              lambda match: match.group(1) + '?v=' + value.hexdigest()[:16] + match.group(2), html)
presets = json.dumps(preset_catalog(), ensure_ascii=False, separators=(',', ':')).replace('<', r'\u003c').replace('>', r'\u003e').replace('&', r'\u0026')
html = re.sub(r'// SHARED-PRESETS:START.*?// SHARED-PRESETS:END',
              lambda _: '// SHARED-PRESETS:START\n  var localPresets=' + presets + ';\n  // SHARED-PRESETS:END', html, flags=re.S)
marker = '<!-- WORKSPACE-ASSETS:' + value.hexdigest() + ' -->'
if re.search(r'<!-- WORKSPACE-ASSETS:[a-f0-9]+ -->', html):
    html = re.sub(r'<!-- WORKSPACE-ASSETS:[a-f0-9]+ -->', marker, html, count=1)
else:
    html = html.replace('</head>', marker + '\n</head>', 1)
path.write_text(html)
