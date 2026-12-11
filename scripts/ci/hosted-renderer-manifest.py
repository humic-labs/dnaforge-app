import hashlib
import json
import re
import subprocess
import sys
from pathlib import Path

root = Path(sys.argv[1]).resolve(strict=True)
entry = (root / "hosted.html").read_text()
if 'data-dnaforge-runtime="hosted-browser"' not in entry:
    raise ValueError("Missing hosted browser entry")
assets = re.findall(r'(?:src|href)=["\'](/hosted/assets/[^"\']+)["\']', entry)
if not assets or not all((root / url.removeprefix("/hosted/")).is_file() for url in assets):
    raise ValueError("Missing hosted entry assets")
destination = root / "renderer-source.json"
if destination.exists():
    raise ValueError("Renderer output already contains a source receipt")
files = {}
for path in sorted(root.rglob("*")):
    if path.is_symlink():
        raise ValueError(f"Unexpected symlink in renderer output: {path.name}")
    if path.is_file():
        with path.open("rb") as handle:
            files[path.relative_to(root).as_posix()] = hashlib.file_digest(handle, "sha256").hexdigest()
source = subprocess.check_output(["git", "rev-parse", "HEAD"], text=True).strip()
destination.write_text(json.dumps({"schema": 1, "source": source, "files": files}, sort_keys=True) + "\n")
print(f"Recorded {len(files)} files at {source}")
