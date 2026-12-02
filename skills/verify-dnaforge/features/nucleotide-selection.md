# Selecting nucleotides in a track

## Sub-features

Display and copy the original letter case. Select a range of alignment columns and switch between the reference, an aligned sequence and each individual Sanger read.

## How to get to it

Open a mixed-case reference with attached reads in the linear viewer. Zoom until the individual letters are visible. Use an alignment with an insertion or deletion to check gaps.

## Driving it in the desktop app

1. Drag across several called bases on one trace. Check the highlighted row and the name in the read inspection strip. Copy the selection and compare the clipboard with the visible letters.
2. Click another read, then the reference. Each click must keep the same start and end columns, move the highlight to that row and change what Copy returns.
3. Include an insertion. Copy the same columns from both rows. Each result must omit that row’s gaps and preserve uppercase and lowercase letters. A gap-only read selection must stay highlighted, show no bases and leave the clipboard alone.
4. Drag a new range on another read. Change the gain and check that the selected columns and target remain the same.
5. Open a mixed-case indexed FASTA, zoom to individual bases and copy an interval. Compare the display and clipboard with the original file.

## Evidence

Record the drag, row switches and fresh drag. Save a screenshot at base zoom and record the column endpoints, target read and clipboard text for each row. Use a disposable copy when changing source case for the check.
