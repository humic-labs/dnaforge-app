# Code fixtures

Hand-written source-code files for the language-aware code viewer and the HTML
viewer. They contain no third-party code or lab data and carry the repository's
license. They are not biological sequence files, so they need no
`PROVENANCE.md` entries.

`large-module.py` (about 1.4 MB) exercises large-file handling and `binary.bin`
exercises binary detection. Every file is byte-stable; the end-to-end workspace
fixture copies them by name (see `e2e/electron/fixtures/git-workspace.ts`).
