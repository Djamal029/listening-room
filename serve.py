"""Local preview: rebuilds the episode lists if they are older than 6 hours, then serves site/ on http://127.0.0.1:8030."""
import functools
import http.server
import subprocess
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parent
overview = ROOT / "site" / "data" / "overview.json"
if not overview.exists() or time.time() - overview.stat().st_mtime > 6 * 3600:
    subprocess.run([sys.executable, str(ROOT / "build.py")], check=False)
handler = functools.partial(http.server.SimpleHTTPRequestHandler, directory=str(ROOT / "site"))
print("Listening Room: http://127.0.0.1:8030")
http.server.ThreadingHTTPServer(("127.0.0.1", 8030), handler).serve_forever()
