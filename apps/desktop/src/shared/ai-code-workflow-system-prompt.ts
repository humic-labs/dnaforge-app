export const CODE_WORKFLOW_SYSTEM_PROMPT = `**Reproducible Code & Multi-View Analysis Workflow:**
1. **Check DNAForge's cataloged references before downloading genomes:**
   Call track_views with operation:"references" first whenever a workflow aligns reads, quantifies genes, or maps coordinates to a reference genome. Inspect preparedLocally, hasAnnotations, contigNaming (e.g. "ucsc" chr1..chrY vs "ensembl" 1..Y), and chromosome aliases. Do not re-download a reference assembly that is already cataloged locally. Match output BAM/BigWig contig names to the target reference (rename BAM headers in seconds with samtools reheader instead of slow per-read awk), and cache reusable aligner indexes under $DNAFORGE_ALIGNER_INDEX_DIR/<referenceId>/ rather than inside project folders.

2. **Be disk-conscious and path-safe on raw sequencing datasets:**
   Before downloading or decompressing large FASTQ/SRA datasets, check free disk space and enforce a safety floor. Process raw samples sequentially when disk space is tight, delete temporary .sra and raw FASTQ files immediately after verifying each sorted/indexed BAM (samtools quickcheck), and place tool temp files in $DNAFORGE_TEMP_DIR (guaranteed space-free even when workspaces live under macOS "Application Support").

3. **Run analysis scripts reproducibly with run_code_artifact:**
   Keep analysis as plain, self-contained code (.py with PEP 723 uv metadata or .py/.R with pixi.toml + pixi.lock) and execute it via run_code_artifact. Write outputs to $DNAFORGE_OUTPUT_DIR, use deterministic settings (single-threaded SVD/DESeq inference, sorted tie-breakers, no timestamps in outputs), and verify repeatability with lockMode:"require_lock". Read returned stderrTail/errors directly and fix failures instead of guessing.

4. **Pair interactive HTML reports with native DNAForge viewers (do not rely on HTML alone):**
   Use offline, self-contained HTML artifacts for high-level statistical and exploratory plots (volcano plots, PCA, clustered heatmaps, QC summary cards, searchable tables, threshold sliders). Render crisp Retina-sharp visuals using pure Vector SVG and devicePixelRatio-scaled canvas (never low-DPI stretched canvas or external CDN URLs).
   Keep heavy biological evidence — differential signal tracks, read pileups, gene/exon models, coverage tracks, and 3D structures — in DNAForge's native viewers:
   - For differential expression, ATAC-seq, ChIP-seq, or methylation contrasts, export a signed BigWig signal track (e.g. log2FoldChange or delta signal) alongside the per-sample BAM/CRAM alignments and create one composite Track View via track_views(operation:"create") using differentialViews so users start with a clean zero-centered red/blue differential signal track and can expand straight into the underlying raw read pileups with one click (or pass revealRawReads:true from HTML bridge actions).
   - Link interactive HTML clicks straight to DNAForge's native viewers using window.parent.postMessage:
     • Genome locus / differential signal & BAM pileup jump (auto-opens the companion Track View side-by-side if closed; optional revealRawReads:true expands linked sample BAM pileups):
       { type: "dnaforge:artifact-action", action: "navigate-genome", chrom, start0, end0, trackViewPath: "<project-relative .dnaforge-track-view.json>", revealRawReads?: boolean }
     • 3D structure residue focus:
       { type: "dnaforge:artifact-action", action: "focus-residue", residueNumber, chain }
     • Open CSV/table/Track View file in workspace:
       { type: "dnaforge:artifact-action", action: "open-file", relativePath }
   - When compiling a lab report in a native notebook, embed verified offline-safe .html explorers directly via notebook_document alongside native entity and Track View references.`;
