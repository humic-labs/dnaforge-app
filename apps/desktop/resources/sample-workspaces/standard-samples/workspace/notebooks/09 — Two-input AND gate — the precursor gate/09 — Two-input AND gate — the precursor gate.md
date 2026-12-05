# Two-input AND gate — the precursor gate

<!-- dnaforge:notebook {"codecVersion":1,"formatVersion":2,"id":"corpus-09-two-input-gate","title":"Two-input AND gate — the precursor gate"} -->

<!-- dnaforge:block {"payload":".forge/blocks/c6c768b5891abd7a.json","version":1,"visibleFingerprint":"2e741258f6117fd4"} -->
# Two-input AND gate — the precursor gate
<!-- /dnaforge:block -->

<!-- dnaforge:block {"payload":".forge/blocks/7b5480fd5dcba27b.json","version":1,"visibleFingerprint":"eba87ad4aefbcc9e"} -->
> Directive — Clear the 20-fold criterion at two inputs, which the charter makes a precondition for attempting three.
>
<!-- /dnaforge:block -->

<!-- dnaforge:block {"payload":".forge/blocks/208100b1912a91cf.json","version":1,"visibleFingerprint":"d92b894c8b6ed026"} -->
## Architecture
<!-- /dnaforge:block -->

<!-- dnaforge:block {"payload":".forge/blocks/567d98bca924ae24.json","version":1,"visibleFingerprint":"bc401b615bf58f3b"} -->
Repression-based AND: [R0010 (pLac)](<../../sequences/kits/moclo-cidar/R0010_AB>) and [R0040 (pTet)](<../../sequences/kits/moclo-cidar/R0040_AB>) each drive a repressor, and the output unit is derepressed only when both inputs are present.
<!-- /dnaforge:block -->

<!-- dnaforge:block {"payload":".forge/blocks/d2291530d7324951.json","version":1,"visibleFingerprint":"f9e3bfdb07b9133c"} -->
Regulators [C0012m (LacI)](<../../sequences/kits/moclo-cidar/C0012m_CD>) and [C0040 (TetR)](<../../sequences/kits/moclo-cidar/C0040_CD>); output [E1010m (mRFP)](<../../sequences/kits/moclo-cidar/E1010m_CD>) through [B0034m](<../../sequences/kits/moclo-cidar/B0034m_BC>), terminated by [B0015](<../../sequences/kits/moclo-cidar/B0015_DE>), assembled into [DVK_EF](<../../sequences/kits/moclo-cidar/DVK_EF>).
<!-- /dnaforge:block -->

<!-- dnaforge:block {"payload":".forge/blocks/59e881fbd811ec25.json","version":1,"visibleFingerprint":"df27ef26510ec7f4"} -->
## Why repression rather than a split activator
<!-- /dnaforge:block -->

<!-- dnaforge:block {"payload":".forge/blocks/6aaed9c018ed8fe8.json","version":1,"visibleFingerprint":"e3fa9d4ba81d5b5d"} -->
A split activator gives a sharper transfer function but needs two well-matched expression levels. Entry 03 showed the promoter ladder here is compressed, so matching is unreliable. Repression trades steepness for robustness, which the charter values more.
<!-- /dnaforge:block -->

<!-- dnaforge:block {"payload":".forge/blocks/16889a973320ec23.json","version":1,"visibleFingerprint":"9df5fc96cd5bc03a"} -->
## Result
<!-- /dnaforge:block -->

<!-- dnaforge:block {"payload":".forge/blocks/eb5deaa799c47aa2.json","version":1,"visibleFingerprint":"b50aa9f2814c8d39"} -->
34-fold ON/OFF at mid-exponential. Criterion cleared. The OFF state sits 8 percent above the floor, consistent with the compounded read-through measured in entry 06 — a prediction that held.
<!-- /dnaforge:block -->

<!-- dnaforge:block {"payload":".forge/blocks/5563435e6ac0d3c2.json","version":1,"visibleFingerprint":"e97cbd93c55f8dcf"} -->
## Gate to the next stage
<!-- /dnaforge:block -->

<!-- dnaforge:block {"payload":".forge/blocks/939da10a7589a817.json","version":1,"visibleFingerprint":"a3731187152528b8"} -->
Charter precondition satisfied. Entry 12 attempts three inputs; entry 10 first measures what this gate already costs the host.
<!-- /dnaforge:block -->

<!-- dnaforge:block {"payload":".forge/blocks/72d9f5fd6865a746.json","version":1,"visibleFingerprint":"a8d1bf5286ea4d25"} -->
## Related entries
<!-- /dnaforge:block -->

<!-- dnaforge:block {"payload":".forge/blocks/77ee3dd97ac6664a.json","version":1,"visibleFingerprint":"49efc204d59dcc4e"} -->
- 08 — Assembly verification

- 10 — Host burden of the two-input gate

- 12 — Three-input AND gate
<!-- /dnaforge:block -->
