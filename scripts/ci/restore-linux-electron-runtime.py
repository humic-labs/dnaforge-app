import argparse
import hashlib
import json
import os
import subprocess
import tarfile
from pathlib import Path


def require(ok, message):
    if not ok:
        raise ValueError(message)


def restore(archive, manifest, root):
    with archive.open("rb") as file:
        digest = hashlib.file_digest(file, "sha256").hexdigest()
    require(manifest["schema"] == 1 and manifest["repository"] == "humic-labs/dnaforge-app"
            and manifest["platform"] == "linux-x64" and manifest["archiveSha256"] == digest
            and manifest["archiveBytes"] == archive.stat().st_size, "Runtime archive differs")
    head = subprocess.check_output(["git", "-C", str(root), "rev-parse", "HEAD"], text=True).strip()
    origin = subprocess.check_output(["git", "-C", str(root), "remote", "get-url", "origin"], text=True).strip()
    require(head == manifest["source"] and origin.removesuffix(".git") == "https://github.com/humic-labs/dnaforge-app",
            "Runtime needs the exact official checkout")
    total = count = 0
    with subprocess.Popen(["zstd", "-d", "-c", str(archive)], stdout=subprocess.PIPE) as proc:
        with tarfile.open(fileobj=proc.stdout, mode="r|") as tar:
            for entry in tar:
                parts = Path(entry.name).parts
                allowed = "node_modules" in parts or parts[:3] in (
                    ("apps", "desktop", "out"), ("apps", "desktop", "resources"), ("apps", "api", ".venv"),
                )
                require(parts and allowed and not ({"..", "/", ".git", ".github"} & set(parts)),
                        f"Unexpected runtime member: {entry.name}")
                total += entry.size
                count += 1
                require(total <= 24 * 1024**3 and count <= 1200000, "Runtime exceeds its limits")
                tar.extract(entry.replace(mtime=None), root, filter="data")
        require(proc.wait() == 0, "Invalid compressed runtime")
    electron = root / "node_modules/electron/dist/electron"
    python = root / "apps/api/.venv/bin/python3"
    helpers = root / "apps/desktop/resources/helpers"
    subprocess.run([str(python), "-I", "-c", "import fastapi, mappy, pysam, uvicorn"], check=True)
    probe = 'const D=require("better-sqlite3"); if(new D(":memory:").prepare("SELECT 7 AS n").get().n!==7)process.exit(1)'
    subprocess.run([str(electron), "-e", probe], env={**os.environ, "ELECTRON_RUN_AS_NODE": "1"},
                   cwd=root, check=True)
    print(json.dumps({
        "source": head, "electron": str(electron), "python": str(python),
        "indexer": str(helpers / "dna-indexer-x86_64-unknown-linux-musl"),
        "coverage": str(helpers / "dna-coverage-x86_64-unknown-linux-musl"),
    }))


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("archive", type=Path)
    parser.add_argument("manifest", type=Path)
    parser.add_argument("checkout", type=Path)
    args = parser.parse_args()
    restore(args.archive, json.loads(args.manifest.read_text()), args.checkout.resolve())
