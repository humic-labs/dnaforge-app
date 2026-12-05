# Saved Track Views

Open a sequence in the desktop app and choose **Saved Track Views** in its right toolbar. The panel lists views associated with that sequence, including views opened through a participating read. An indexed reference uses the same panel.

## Drive the workflow

1. In a temporary project, choose a reference with recorded alignment history and three reads, including two from one sample. Keep the original file digests and make a copy of the project before testing an upgrade.
2. Open the reference and its Saved Track Views panel. Open the existing alignment there. Verify the recorded bases and sample consensus. Save a second view of this reference. Use different names so each can be reopened by name. Compare each row’s local date and its full timestamp on hover with the saved document’s `updatedAt`.
3. Open the first view. Remove an individual read through its gutter. Reopen the first and second views after restarting the app. Verify the first has two reads, the second has three, the consensus still has its recorded contributors, and the original alignment and raw file digests are unchanged. Inspect both a forward and a reverse read over an aligned region with known signal. Verify that the colored peaks and called bases are visible after reopening each layout. Repeat the removal through the saved track instances command using the revision returned by inspection.
4. From another sequence use **Link existing view**. Open the linked view and verify its original reference. Rename it, unlink the explicit association, archive and restore the view. Inspect the reference and input panels after restarting. A link or archive must not remove source data.
5. Save an annotation-only sequence view and an indexed signal view. Reopen each and check its settings and viewport. In a gapped alignment inspect a reverse read at an insertion. A raw sample index, a called base and an alignment column have different meanings.
6. Open a legacy alignment view with missing raw inputs. Verify recorded results remain inspectable and missing sources are identified. Change its presentation. Confirm the new client opens the change from the old path, the original document bytes remain intact, and opening the old file from an older version cannot overwrite the new presentation.

7. Save views from GenBank, SnapGene and FASTQ files. Replace each working file with different content and reopen its saved view. Compare the displayed sequence to the original. For a compressed GFF with a companion FASTA, replace just the FASTA and read bases from the reopened indexed viewer.
8. Save two layouts of the same prepared genome. Open both after a restart, compare their chromosome order and lengths, and verify that changing either layout preserves the other.
9. Reopen a saved sequence track view from a tab previously set to split. Verify the full-width linear tracks appear, Sequence is active, and Map and both split controls are disabled. Open an ordinary sequence and check that its pane controls still work.
10. Drag a read selection ending at a gap. Hover from the reference bases to the ruler, then click the ruler and another read within that selection. Verify continuous gray hover, the same selected columns on each row, keyboard copy, and no bottom selection bar. Open a saved row’s context menu to rename or archive it.

Capture the original and new sidebar, record the removal and reopen interaction, and retain normalized view membership and digests with the receipt. Record unavailable inputs and any steps that could not be exercised.

The native track-session journey generates its own forward and reverse AB1 files and checks their movement against a gapped reference and consensus. To repeat the check with the three-read fixture in an isolated desktop preview at base-call zoom, run `node apps/desktop/scripts/check-sanger-alignment-pan.mjs --cdp "$CDP" --view "$SAVED_VIEW_FILE" --out "$EVIDENCE_DIR"`. Use a group with forward and reverse AB1 reads and a consensus. The check pans through real rendered pixels and compares the horizontal displacement of the reference, consensus, peaks and base calls to within one pixel.
