# Terminator insulation and read-through between adjacent units

<!-- dnaforge:notebook {"codecVersion":1,"formatVersion":2,"id":"corpus-06-terminator-insulation","title":"Terminator insulation and read-through between adjacent units"} -->

<!-- dnaforge:block {"payload":".forge/blocks/6a9b266642bc26c7.json","version":1,"visibleFingerprint":"ab204a230a25e19d"} -->
# Terminator insulation and read-through between adjacent units
<!-- /dnaforge:block -->

<!-- dnaforge:block {"payload":".forge/blocks/6a0e78a906f7d5ff.json","version":1,"visibleFingerprint":"67a7a5d8c501980a"} -->
> Directive — Quantify transcriptional read-through, because a multi-unit gate is only as modular as its terminators.
>
<!-- /dnaforge:block -->

<!-- dnaforge:block {"payload":".forge/blocks/a22b9a6dd36c5b21.json","version":1,"visibleFingerprint":"094215b85a9ef924"} -->
## Why this must precede assembly
<!-- /dnaforge:block -->

<!-- dnaforge:block {"payload":".forge/blocks/1705298915aeb0a4.json","version":1,"visibleFingerprint":"2ba36d980b5b2cdf"} -->
A three-input gate places three transcription units on one plasmid. If unit 1 reads through into unit 2, the gate has an input it was never designed to have — and it will look like crosstalk, or like a bad fusion site, or like anything except what it is.
<!-- /dnaforge:block -->

<!-- dnaforge:block {"payload":".forge/blocks/51a1e63e2c8293ca.json","version":1,"visibleFingerprint":"1548defb684fbe4f"} -->
## Design
<!-- /dnaforge:block -->

<!-- dnaforge:block {"payload":".forge/blocks/ce860a3cc53bd2f4.json","version":1,"visibleFingerprint":"3e5dc5a5a37e16df"} -->
Tandem reporter construct: [J23106](<../../sequences/kits/moclo-cidar/J23106_AB>) to [B0034m](<../../sequences/kits/moclo-cidar/B0034m_BC>) to [E1010m (mRFP)](<../../sequences/kits/moclo-cidar/E1010m_CD>) to the terminator under test, followed by a promoterless [E0040m (GFP)](<../../sequences/kits/moclo-cidar/E0040m_CD>). GFP signal is read-through.
<!-- /dnaforge:block -->

<!-- dnaforge:block {"payload":".forge/blocks/23af0ac22e341479.json","version":1,"visibleFingerprint":"175619d7826ce552"} -->
Terminators tested in their MoClo positions: [B0015 (DE)](<../../sequences/kits/moclo-cidar/B0015_DE>), [B0015 (DF)](<../../sequences/kits/moclo-cidar/B0015_DF>), [B0015 (DG)](<../../sequences/kits/moclo-cidar/B0015_DG>), [B0015 (DH)](<../../sequences/kits/moclo-cidar/B0015_DH>).
<!-- /dnaforge:block -->

<!-- dnaforge:block {"payload":".forge/blocks/16889a973320ec23.json","version":1,"visibleFingerprint":"9df5fc96cd5bc03a"} -->
## Result
<!-- /dnaforge:block -->

<!-- dnaforge:block {"payload":".forge/blocks/34849b0b72412310.json","version":1,"visibleFingerprint":"4f14a75ecb5888a7"} -->
Read-through is 2 to 4 percent for all four positions — low, but not zero. Across three tandem units the compounded leak is enough to lift the OFF state of a gate by roughly 8 percent.
<!-- /dnaforge:block -->

<!-- dnaforge:block {"payload":".forge/blocks/104dbd45d13ea202.json","version":1,"visibleFingerprint":"eaba7b9ed581f1cd"} -->
## Design rule adopted
<!-- /dnaforge:block -->

<!-- dnaforge:block {"payload":".forge/blocks/2cd3c09a72a5a615.json","version":1,"visibleFingerprint":"2187dc13b3628aba"} -->
Transcription units are oriented divergently wherever the vector allows, so read-through terminates into a non-coding region rather than into the next unit.
<!-- /dnaforge:block -->

<!-- dnaforge:block {"payload":".forge/blocks/72d9f5fd6865a746.json","version":1,"visibleFingerprint":"a8d1bf5286ea4d25"} -->
## Related entries
<!-- /dnaforge:block -->

<!-- dnaforge:block {"payload":".forge/blocks/bf7ae81ac01ce4be.json","version":1,"visibleFingerprint":"65cc61587e8036b0"} -->
- 05 — Three-colour reporter calibration and maturation correction

- 07 — Single transcription unit assembly
<!-- /dnaforge:block -->
