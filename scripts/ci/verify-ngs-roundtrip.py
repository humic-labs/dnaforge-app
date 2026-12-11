import subprocess
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "apps/api/src"))
from services.ngs_tool_runtime import resolve_app_owned_ngs_tools


def main():
    tools = resolve_app_owned_ngs_tools()
    reference = ROOT / "test-fixtures/indexed/pUC19/pUC19.fa"
    header, *lines = reference.read_text().splitlines()
    name = header.removeprefix(">").split()[0]
    read = "".join(lines)[400:900]
    if len(read) != 500 or not header.startswith(">"):
        raise ValueError("The indexed pUC19 reference is unavailable")
    with tempfile.TemporaryDirectory() as workspace:
        base = Path(workspace)
        fastq = base / "fragment.fastq"
        fastq.write_text(f"@pUC19-fragment\n{read}\n+\n{'I' * len(read)}\n")
        sam = subprocess.check_output([tools.minimap2.path, "-a", reference, fastq])
        bam = base / "fragment.bam"
        subprocess.run([tools.samtools.path, "sort", "-o", bam], input=sam, check=True)
        subprocess.run([tools.samtools.path, "index", bam], check=True)
        rows = subprocess.check_output(
            [tools.samtools.path, "view", "-F", "2308", bam, f"{name}:401-900"], text=True
        ).splitlines()
        if len(rows) != 1:
            raise RuntimeError(f"Expected exactly one indexed primary alignment, found {len(rows)}")
        alignment = rows[0].split("\t")
        if (alignment[2], alignment[3], alignment[5]) != (name, "401", "500M"):
            raise RuntimeError("Native mapping or indexed BAM retrieval returned the wrong alignment")
        if resolve_app_owned_ngs_tools() != tools:
            raise RuntimeError("Native tool identity changed during the round trip")
        print(f"{name}:401-900 mapped and retrieved using {tools.minimap2.path} and {tools.samtools.path}")


if __name__ == "__main__":
    main()
