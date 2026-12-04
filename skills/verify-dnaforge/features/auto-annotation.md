# Auto-annotate a sequence

Open the bundled 2,686-base pUC19 example. Open Annotations, select pLannotate
and click Run pLannotate. With the reference files installed, the review lists
11 candidates. Repeat offline with the same files and compare the results.

Use a separate empty app profile for first use. Start online and click Run
once. The drawer should reach review after setup. In a second empty profile,
block downloads and try a selected range. The drawer should explain why setup
failed. Restore connectivity and click Retry. Check that the document, range
and returned positions match the original request.

In a prepared profile, enable Annotate selection only. Leave the end blank,
reverse the endpoints and enter an end beyond 2,686. Run must remain disabled
in each case. For an interval crossing the circular origin, check that the
drawer asks for a supported range. The user can explicitly clear the checkbox
to analyze the whole plasmid.

Run positions 101 through 101. After the empty result, change the end to 300
and rerun from the same drawer. Compare the two returned candidates with a
fresh run of 101 through 300. Edit the document and verify the rerun form
preserves the submitted coordinates or requires an explicit choice when the
original range cannot be recovered.

For the managed job size boundary, prefix the example with 16,777,216 bases
and select the same 200-base region at its new position. Check that the feature
names and strands match the small control, that both query coordinates shift
by exactly the prefix length, and that the result reports the full document
length.
