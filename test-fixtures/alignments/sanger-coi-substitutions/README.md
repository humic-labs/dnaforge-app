# Adjacent synonymous and missense COI differences

Both original traces from *Drosophila melanogaster* specimen BBDCN941-10 support TCC and GCT at codons 110 and 111 of the *D. yakuba* KJ767248.1 reference. The reference reads TCT and TCA. Serine is preserved at codon 110 and changes to alanine at codon 111. These are interspecies differences. [Sources and attribution](../../PROVENANCE.md#test-fixturesalignmentssanger-coi-substitutions)

The forward and reverse traces disagree on a gap at reference base 10. The six calls in this fixture establish the local substitutions in the annotated reference frame. Only the reverse trace independently supports an uninterrupted frame from the start of this record through these sites.

The desktop regression checks the local observations, the reverse trace’s translated amino acids through residue 111, and the paired consensus’s last supported codon (3) offline. To also verify the observations, quality scores and peak channels against the original AB1s, run from the repository root with jq and curl installed.

```sh
trace_dir="$(mktemp -d)"
jq -r '.reads[] | [.file, .url] | @tsv' test-fixtures/alignments/sanger-coi-substitutions/manifest.json |
  while read -r file url; do curl --fail --silent --show-error --location "$url" -o "$trace_dir/$file" || exit 1; done
(cd apps/desktop && SANGER_COI_AB1_DIR="$trace_dir" pnpm exec vitest run src/features/sequence/components/saved-alignment-coi.real-traces.test.ts)
```
