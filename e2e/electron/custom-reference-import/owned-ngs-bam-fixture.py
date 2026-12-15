import hashlib
import json
import subprocess
import sys
from dataclasses import asdict
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[3] / "apps" / "api" / "src"))
from services.ngs_tool_runtime import resolve_app_owned_ngs_tools

reference, read_file, output, reference_name = sys.argv[1:]
tools = resolve_app_owned_ngs_tools()


def sha(path):
    return hashlib.sha256(Path(path).read_bytes()).hexdigest()


originals = {path: sha(path) for path in (reference, read_file)}
sam = subprocess.run(
    [str(tools.minimap2.path), "-a", reference, read_file],
    check=True,
    capture_output=True,
).stdout
subprocess.run(
    [str(tools.samtools.path), "sort", "-o", output, "-"],
    input=sam,
    check=True,
    capture_output=True,
)
subprocess.run(
    [str(tools.samtools.path), "index", output], check=True, capture_output=True
)
subprocess.run(
    [str(tools.samtools.path), "quickcheck", output], check=True, capture_output=True
)
records = subprocess.run(
    [str(tools.samtools.path), "view", "-F", "2308", output],
    check=True,
    capture_output=True,
    text=True,
).stdout.splitlines()
if (
    len(records) != 1
    or records[0].split("\t")[2:4] != [reference_name, "8200"]
    or records[0].split("\t")[5] != "384M"
):
    raise RuntimeError(
        "Owned NGS tool fixture failed its independent exact alignment oracle"
    )
if tools != resolve_app_owned_ngs_tools() or originals != {
    path: sha(path) for path in originals
}:
    raise RuntimeError("Owned tool or input bytes changed during fixture creation")
Path(output + ".provenance.json").write_text(
    json.dumps(
        {
            "tools": asdict(tools),
            "inputs": originals,
            "outputs": {output: sha(output), output + ".bai": sha(output + ".bai")},
            "oracle": {
                "reference": reference_name,
                "start1": 8200,
                "cigar": "384M",
                "primaryCount": 1,
            },
            "scope": "tiny-source-app-integration",
        },
        default=str,
        indent=2,
    )
    + "\n"
)
