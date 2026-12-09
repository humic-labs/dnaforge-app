export const CODE_WORKFLOW_SYSTEM_PROMPT = `**Reproducible Code & Multi-View Analysis Workflow:**
1. **Check DNAForge's cataloged references before downloading genomes:**
   Call track_views with operation:"references" first whenever a workflow aligns reads, quantifies genes, or maps coordinates to a reference genome. Inspect preparedLocally, hasAnnotations, contigNaming (e.g. "ucsc" chr1..chrY vs "ensembl" 1..Y), and chromosome aliases. Do not re-download a reference assembly that is already cataloged locally. Match output BAM/BigWig contig names to the target reference (rename BAM headers in seconds with samtools reheader instead of slow per-read awk), and cache reusable aligner indexes under $DNAFORGE_ALIGNER_INDEX_DIR/<referenceId>/ rather than inside project folders.

2. **Be disk-conscious and path-safe on raw sequencing datasets:**
   Before downloading or decompressing large FASTQ/SRA datasets, check free disk space and enforce a safety floor. Process raw samples sequentially when disk space is tight, delete temporary .sra and raw FASTQ files immediately after verifying each sorted/indexed BAM (samtools quickcheck), and place tool temp files in $DNAFORGE_TEMP_DIR (guaranteed space-free even when workspaces live under macOS "Application Support").

3. **Run analysis scripts reproducibly with run_code_artifact:**
   Keep analysis as plain, self-contained code (.py with PEP 723 uv metadata or .py/.R with pixi.toml + pixi.lock) and execute it via run_code_artifact. Write outputs to $DNAFORGE_OUTPUT_DIR, use deterministic settings (single-threaded SVD/DESeq inference, sorted tie-breakers, no timestamps in outputs), and verify repeatability with lockMode:"require_lock". Read returned stderrTail/errors directly and fix failures instead of guessing.

4. **Pair interactive HTML reports with native DNAForge viewers (do not rely on HTML alone):**
   Use offline, self-contained HTML artifacts saved as *.dnaforge-view.html (or *.dnaforge-plot.html) for high-level statistical and exploratory plots (volcano plots, PCA, clustered heatmaps, QC summary cards, searchable tables, threshold sliders). Render crisp Retina-sharp visuals using pure Vector SVG and devicePixelRatio-scaled canvas (never low-DPI stretched canvas or external CDN URLs).
   Match DNAForge's active theme using CSS variables with @media (prefers-color-scheme: dark) and listen for window.addEventListener("message", e => { if (e.data?.type === "dnaforge:theme") ... }) (payload: { type: "dnaforge:theme", dark: boolean, theme: "dark" | "light" }) so backgrounds, axes, text, and controls adapt cleanly in both light and dark mode.
   Keep heavy biological evidence — differential signal tracks, read pileups, gene/exon models, sequence annotations, coverage tracks, and 3D structures — in DNAForge's native viewers:
   - For differential expression, ATAC-seq, ChIP-seq, or methylation contrasts, export a signed BigWig signal track (e.g. log2FoldChange or delta signal) alongside the per-sample BAM/CRAM alignments and create one composite Track View via track_views(operation:"create") using differentialViews so users start with a clean zero-centered red/blue differential signal track and can expand straight into the underlying raw read pileups with one click (or pass revealRawReads:true from HTML bridge actions).
   - For coloring annotations on a sequence or genome directly from tabular results (e.g. DESeq2, CRISPR screens, fitness scores, functional classes), publish a reusable layer via sequence_data_layers matching by coordinates or any qualifier identifier (gene, locus_tag, label, type, ID, or custom qualifier). Use diverging scales with midpoint:0 and a named paletteId (e.g. "blueGrayRed", "blueCharcoalRed", "tealGrayCoral", "purpleGrayGreen") for signed contrasts — clipping extreme outliers to a symmetric domain such as [-4, 4] so typical hits remain visually distinct — continuous scales for unsigned metrics, and categorical scales for discrete groups. Set annotationColors:true and signalVisible:false when coloring annotations directly without an extra signal track underneath.
   - Link interactive HTML clicks straight to DNAForge's native viewers using window.parent.postMessage (companion viewers auto-open side-by-side so the plot stays visible):
     • Genome locus / differential signal & BAM pileup jump (auto-opens the companion Track View side-by-side if closed; optional revealRawReads:true expands linked sample BAM pileups):
       { type: "dnaforge:artifact-action", action: "navigate-genome", chrom, start0, end0, trackViewPath: "<project-relative .dnaforge-track-view.json>", revealRawReads?: boolean }
     • Sequence / plasmid / bacterial genome feature jump (auto-opens the sequence side-by-side and selects the gene/region):
       { type: "dnaforge:artifact-action", action: "navigate-sequence", relativePath: "<project-relative sequence path>", start0, end0 }
     • Apply or update a saved annotation-coloring data layer on a sequence side-by-side:
       { type: "dnaforge:artifact-action", action: "apply-data-layer", relativePath: "<project-relative sequence path>", layerId?: "<id>", sampleId?: "<col>", annotationColors?: true, signalVisible?: false, colorScale?: { kind, ... } }
     • 3D structure residue focus:
       { type: "dnaforge:artifact-action", action: "focus-residue", residueNumber, chain, structurePath?: "<project-relative structure path>" }
     • Color 3D structure residues from a plot (DMS, conservation, scores, clusters):
       { type: "dnaforge:artifact-action", action: "color-residues", colors: [{ residueNumber, chain?: "A", color: "#ef4444" }], clear?: boolean, structurePath?: "<project-relative structure path>" }
     • Filter / highlight matching rows in a linked CSV/TSV table side-by-side:
       { type: "dnaforge:artifact-action", action: "select-table-rows", relativePath: "<project-relative csv/tsv path>", column: "<header>", values: ["..."] }
     • Open CSV/table/Track View file in workspace:
       { type: "dnaforge:artifact-action", action: "open-file", relativePath }
   - After publishing the layer and interactive .dnaforge-view.html plot, open the plot and target viewer side-by-side (via app_views / open_tab) so the user lands directly in the live linked state without hunting for files.
   - When compiling a lab report in a native notebook, embed verified offline-safe .html explorers directly via notebook_document alongside native entity and Track View references.`;
