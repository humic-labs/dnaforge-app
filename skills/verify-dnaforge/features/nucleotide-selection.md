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

10. Open a reference with three read files. Choose **Align…**, assign two reads to the same sample, and leave the third separate. Run the alignment. Zoom in to individual bases. Check that the reference is first, that the grouped sample shows consensus bases on its name row with both individual reads beneath it, and that the independent read appears once. Compare the copied consensus around a disagreement or insertion with the two member reads at those same columns. Reopen the reference and check the same sample names, membership and consensus.

11. Inspect the same three-read result in Track View. Count three individual traces and one consensus. Check that the sample name and consensus share one row, and that each read filename appears only in the gutter. Follow the sample boundary through its two member traces. The independent trace must sit outside it. Find an insertion in one read and look down the same columns in the other rows. At base zoom, a covered alignment gap should show a hyphen. Space before a read starts or after it ends should stay empty.
12. Move the pointer out of the gutter, then onto each type of row. Only the hovered row should reveal its settings. Reach settings with the keyboard, adjust a read, and return to the resting gutter.
13. Grab a read off-center, move a few pixels vertically, then drag it past its sibling. Both its label and trace should follow the pointer before it reaches another slot. The neighboring row should slide away as the dragged edge passes its midpoint. Reverse direction and cancel with Escape, then repeat and release. Check the order on the canvas and after reopening the saved view. Repeat with the entire sample and verify that its consensus and reads move together.

14. Open a reference with a CDS and other annotation types, then inspect it with the grouped reads. Reference features and the CDS translation must stay aligned to the reference as you switch reads. Turn the complementary strand off and on with the display preference. At base zoom, compare the two reference lines across a gap. The first sample row should sit directly below the ruler on both annotated and unannotated references. Select and copy bases on the sample name row, drag the sample, and reopen the saved view.

## Start a clone check from chat

Use an isolated project with a single known reference and a folder containing two matching Sanger reads on opposite strands and one unrelated read. Record the three file hashes before starting.

1. Open a new project chat, drop the reads folder into the composer and wait for its attachment chip. Send “Check these clones.”
2. Confirm that the app opens one saved Track View with the two matching traces. The answer should name the unresolved read and ask for its reference. Check any reported differences against the saved result. Two reads matching one reference do not establish that they came from the same sample.
3. Click the saved view in the answer and verify the reference and both traces. Close it, reopen it from the project and compare. Repeat the request and check that the view and session IDs are the same. Compare all three original file hashes.
4. In a separate disposable project, supply two equally good reference candidates for the same reads. Expect clarification with both candidates and no new result for those reads.

## Evidence

Record the drag, row switches and fresh drag. Save a screenshot at base zoom and record the column endpoints, target read and clipboard text for each row. Use a disposable copy when changing source case for the check.
