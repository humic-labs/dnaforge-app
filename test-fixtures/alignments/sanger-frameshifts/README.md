# Zebrafish amer1 Sanger frameshifts

Two independently sequenced embryos provide an insertion and a deletion in the same annotated coding sequence. Coordinates are one-based within the 700-base GenBank reference and follow the reference strand.

| Sample | Original traces | Difference from reference | First affected codon | First sample stop |
| --- | --- | --- | --- | --- |
| Insertion | AB1065, AB1071 | A between bases 326 and 327 | 7 (TGT) | TGA at residue 8, bases 323–325 |
| Deletion | AB1041, AB1046 | ACCTCAC missing at bases 320–326 | 7 (TGT) | TGA at residue 10, bases 309–311 |

The coding sequence runs toward decreasing reference coordinates. Starting at its annotated start codon, the samples translate to `MEIATRL*` and `MEIATRLVQ*`. The reference translates through both positions. Both reads from each embryo independently support its stop. All twelve contributing calls have Phred quality of at least 37. These are frameshift-induced stops. Neither case establishes an independent synonymous or missense substitution before its stop.

`manifest.json` identifies the original files, their checksums, and the expected alleles. `observations.json` records each instrument's full base calls in acquisition order and the desktop aligner's gapped output over reference bases 20–350. Each excerpt starts at the recorded one-based call index after orienting the read to the reference. The insertion pair includes a reverse read. The CDS itself is on the reverse strand in both cases. [Data sources and attribution](../../PROVENANCE.md#test-fixturesalignmentssanger-frameshifts)

The aligner regression starts from the four instrument sequences, aligns them to the GenBank record and checks the resulting local alignments and variant calls. The desktop regression projects the measured alignments onto each trace and its sample consensus and checks the affected codons. In the 20–350 excerpt, both frameshifts start at codon 7 and extend leftward through codon 68 in the consensus. At codon 69 the paired traces disagree on the presence of a base, so the reading frame becomes uncertain. Both regressions run offline.

```sh
(cd apps/api && python -m pytest -q tests/test_sanger_frameshift_fixtures.py)
(cd apps/desktop && pnpm exec vitest run src/features/sequence/components/saved-alignment-cds.real-traces.test.ts)
```

To additionally verify every base call against the original instrument files, retrieve them into a local cache. The desktop tests also check the measured peak channels and quality scores around each junction.

```sh
trace_dir="$(mktemp -d)"
node test-fixtures/alignments/sanger-frameshifts/fetch-traces.mjs "$trace_dir"
(cd apps/desktop && SANGER_FRAMESHIFT_AB1_DIR="$trace_dir" pnpm exec vitest run src/features/sequence/components/saved-alignment-cds.real-traces.test.ts)
```
