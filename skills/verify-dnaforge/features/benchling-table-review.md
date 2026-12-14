# Review exported tables during a Benchling migration

## Sub-features

Check both bulk choices, individual overrides and the empty-project warning.
Use an isolated desktop profile as described in the verification skill.

## How to get to it

From Home, choose **Migrate from Benchling**. Drop a ZIP containing a notebook,
two tables with a Name or Record Name column, a malformed TSV and an unreadable
CSV. Include a text code such as `001` and a numeric quantity. Use a second ZIP
with the same tables and no notebook.

## Driving it with Playwright

1. Open the tables-only ZIP first. In **Review exported tables**, check the
   counts and select **Keep all in ZIP**. No empty project can be created.
2. Go back, open the mixed ZIP and select **Keep all in ZIP**. Import should
   be enabled without typing a reason for each table.
3. Select **Convert eligible tables**. Confirm two tables will become Registry
   records. Both errors should remain visible with their tables kept in the ZIP.
4. Under **Review columns**, check the record name and text defaults. Set
   Quantity to Number. Select **Keep remaining in ZIP**, then **Convert eligible
   tables** again. Confirm the individual change survives both actions.
5. Import into a new project. Check the completion count and open the project
   or read the saved records. Verify all expected names, the leading zeros in
   the code and the numeric quantity. Check that the original ZIP is unchanged.

## Gotchas

Each table needs a decision before import. Automatic conversion requires
exactly one recognized name column with a value in every row, including rows
outside the preview. Keep the original screen recording, screenshots and
source revision outside the checkout.
