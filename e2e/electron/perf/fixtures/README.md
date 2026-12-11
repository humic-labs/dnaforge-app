# Notebook perf fixtures

`notebook-large.json` is the TipTap document that
`../notebook-typing-regression.e2e.ts` loads to measure typing latency. It is
committed so the measurement uses the same document on every machine.

The benchmark depends on the document's shape, not its prose. It has about 3,300
words in 81 paragraphs and 17 headings, 10 mention nodes and one `structure3d`
embed (PDB 4OO8). `gen-fixture.mjs` generates it from generic lab-notebook
templates. It contains no notebook content from any user.

Regenerate it with:

```bash
node e2e/electron/perf/fixtures/gen-fixture.mjs > e2e/electron/perf/fixtures/notebook-large.json
```
