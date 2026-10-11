"""Include deferred module changes in the Mini App's existing HTML version."""
import hashlib
import re
from pathlib import Path

root = Path(__file__).resolve().parent
value = hashlib.sha256()
for name in ('miniapp_workspace.js', 'miniapp_records.js', 'miniapp_devtools.js', 'miniapp_qa_tools.js', 'miniapp_receipts.js'):
    value.update(name.encode())
    value.update((root / name).read_bytes())
path = root / 'miniapp.html'
html = re.sub(r'\n?<!-- WORKSPACE-ASSETS:[a-f0-9]+ -->', '', path.read_text())
html = html.replace('</head>', '<!-- WORKSPACE-ASSETS:' + value.hexdigest() + ' -->\n</head>', 1)
path.write_text(html)
