# LIMS import fixtures

Hand-written spreadsheets and flat files for the LIMS import wizard. The lab
data in them is synthetic, with no proprietary content, and they carry the
repository's license.

| File | Shape | Use |
| --- | --- | --- |
| `primers-and-strains-multitab.xlsx` | Two sheets: Primers (9 rows) and Strains (35 rows) | A multi-tab import must not drop the Strains sheet |
| `real-strains.xlsx` | One sheet, 40 rows (Strain / Genotype / Source) | Single-sheet import |
| `messy-multitab-187-sheets.xlsx` | 187 sheets, including banner rows, a headerless DNA grid and blank or note sheets | Sheet triage limits and multi-tab selection in a large workbook |

`walkthrough/` holds one file per import edge case:

| File | Use |
| --- | --- |
| `primers-clean.tsv` | Tab-delimited primers, the TSV form of the clean CSV path |
| `primers-messy.csv` | Primers with 13 columns, most without a schema field; the import maps what it can and keeps the rest visible |
| `wide-strains.csv` | A wide strain table whose columns all map |
| `1-strains.csv`, `2-parent.csv` | An ordered pair: `1-` references parents `MG1655` and `Founder-42`, and `2-` supplies only `MG1655`, so one reference stays pending |
| `DRAG-ME-multifasta-should-fail-closed.fasta` | Two records; a multi-record FASTA must never import only its first record |
