# Selecting nucleotides in a track

## Sub-features

Display and copy the original letter case. Select a range of alignment columns and switch between the reference, an aligned sequence and each individual Sanger read.

## How to get to it

Open a mixed-case reference with attached reads in the linear viewer. Zoom until the individual letters are visible. Use an alignment with an insertion or deletion to check gaps.

## Driving it in the desktop app

1. Hover over the reference letters and read letters before clicking. The pointer should be an I-beam. Drag across several called bases on one trace. Check the highlighted row and the name in the read inspection strip. Copy the selection and compare the clipboard with the visible letters.
2. Right-click inside the selected read and check that the menu opens with both range endpoints and the same read still selected. Close with Escape, reopen, and compare Copy Sequence and Copy Sequence (Reverse Complement) with that read. Before clicking, hover inside the selected columns on another read and then the reference. The same columns should have a faint gray preview only on the prospective target. Move into the gutter to clear the preview. Then click those same columns on another read and on the reference. Each click must keep the same start and end columns, move the highlight to that row and change what Copy returns.
3. Include an insertion. Copy the same columns from both rows. Each result must omit that row’s gaps and preserve uppercase and lowercase letters. A gap-only read selection must stay highlighted, show no bases and leave the clipboard alone.
4. Hover beyond the last selected column on a different read. There should be no gray preview. Click once and check that the highlight and read inspection clear. Repeat on the same read, the reference and blank viewer space. Drag a new range on another read. Change the gain and check that the selected columns and target remain the same.
5. Drag over identical columns on each of the reference’s two strand lines. Both gestures should shade the same full-height reference band through the ruler and copy the same mixed-case forward bases. Click a Sanger read in those columns and check that only its track is shaded. Right-click and choose **Copy Sequence (Reverse Complement)** to copy the reverse complement. An aligned query and each attached read must still copy their own bases.
6. On pointer-open, the first menu action should have no focus outline. Use the arrow keys and check that keyboard focus is visible. Move the pointer directly between two sequence menu actions. On the first painted frame, the new action should have its full hover color and the previous action should be clear. Check that the keyboard shortcut uses the menu’s typeface.
7. Open a mixed-case indexed FASTA, zoom to individual bases and copy an interval. Compare the display and clipboard with the original file.
8. Open two reads that extend different distances before reference base 1. At the start of the reference, compare the peaks and calls with the original chromatograms. Each read’s last upstream call should touch its first aligned call. Any unused columns should precede the shorter read. Select and copy across that boundary.
9. Click **Align…** in the reference header. With two attached reads, both filenames should be checked. Run **Create & Align** with one read selected, then with both. Compare the completed results with the selected filenames. With no attached reads, **Align…** should open the file chooser.

10. Open a reference with three read files. Choose **Align…**, assign two reads to the same sample, and leave the third separate. Run the alignment. Zoom in to individual bases. Check that the reference is first, that the grouped sample shows its consensus and both reads, and that the independent read appears once. Compare the copied consensus around a disagreement or insertion with the two member reads at those same columns. Reopen the reference and check the same sample names, membership and consensus.

## Evidence

Record the drag, row switches and fresh drag. Save a screenshot at base zoom and record the column endpoints, target read and clipboard text for each row. Use a disposable copy when changing source case for the check.
