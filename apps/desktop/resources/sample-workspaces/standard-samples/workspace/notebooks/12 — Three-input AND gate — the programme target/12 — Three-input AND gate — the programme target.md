# Three-input AND gate — the programme target

<!-- dnaforge:notebook {"codecVersion":1,"formatVersion":2,"id":"corpus-12-three-input-gate","title":"Three-input AND gate — the programme target"} -->

<!-- dnaforge:block {"payload":".forge/blocks/b3cef5eced7a98d3.json","version":1,"visibleFingerprint":"76ea9ec9493e3c41"} -->
# Three-input AND gate — the programme target
<!-- /dnaforge:block -->

<!-- dnaforge:block {"payload":".forge/blocks/b00a9edebc0bce3a.json","version":1,"visibleFingerprint":"59686917948dad17"} -->
> Directive — Build and characterise the target gate across all eight input states.
>
<!-- /dnaforge:block -->

<!-- dnaforge:block {"payload":".forge/blocks/208100b1912a91cf.json","version":1,"visibleFingerprint":"d92b894c8b6ed026"} -->
## Architecture
<!-- /dnaforge:block -->

<!-- dnaforge:block {"payload":".forge/blocks/59ab85ca2f684464.json","version":1,"visibleFingerprint":"49e7ee2d7b221da5"} -->
Inputs [R0010 (pLac)](<../../sequences/kits/moclo-cidar/R0010_AB>), [R0040 (pTet)](<../../sequences/kits/moclo-cidar/R0040_AB>) and [R0063 (pLux)](<../../sequences/kits/moclo-cidar/R0063_AB>) drive [C0012m (LacI)](<../../sequences/kits/moclo-cidar/C0012m_CD>), [C0040 (TetR)](<../../sequences/kits/moclo-cidar/C0040_CD>) and [C0062 (LuxR)](<../../sequences/kits/moclo-cidar/C0062_CD>) respectively. Output [E1010m (mRFP)](<../../sequences/kits/moclo-cidar/E1010m_CD>) on the lower-copy [DVK_FG](<../../sequences/kits/moclo-cidar/DVK_FG>) chosen in entry 11.
<!-- /dnaforge:block -->

<!-- dnaforge:block {"payload":".forge/blocks/9288338a38fbc888.json","version":1,"visibleFingerprint":"651d22ee4f6f87ea"} -->
Units are oriented divergently per the entry-06 rule. Terminators [B0015 (DF)](<../../sequences/kits/moclo-cidar/B0015_DF>), [B0015 (DG)](<../../sequences/kits/moclo-cidar/B0015_DG>) and [B0015 (DH)](<../../sequences/kits/moclo-cidar/B0015_DH>) occupy distinct MoClo positions so no two units share a fusion site.
<!-- /dnaforge:block -->

<!-- dnaforge:block {"payload":".forge/blocks/16889a973320ec23.json","version":1,"visibleFingerprint":"9df5fc96cd5bc03a"} -->
## Result
<!-- /dnaforge:block -->

<!-- dnaforge:block {"payload":".forge/blocks/d9b322f87df61bd5.json","version":1,"visibleFingerprint":"a81948c1a22f860a"} -->
26-fold ON/OFF at mid-exponential, across all eight states. Criterion cleared.
<!-- /dnaforge:block -->

<!-- dnaforge:block {"payload":".forge/blocks/675261f725fe17b8.json","version":1,"visibleFingerprint":"4bd778baa78d768f"} -->
Growth cost 17 percent, inside the 20 percent limit — the linear projection in entry 10 was pessimistic, as flagged.
<!-- /dnaforge:block -->

<!-- dnaforge:block {"payload":".forge/blocks/889867c387c704f1.json","version":1,"visibleFingerprint":"5ba066de00e2da38"} -->
## The state that nearly failed
<!-- /dnaforge:block -->

<!-- dnaforge:block {"payload":".forge/blocks/97115cb42d4dad87.json","version":1,"visibleFingerprint":"6da9646c72499259"} -->
The (1,1,0) state sits 2.4-fold above the true OFF, the largest single-state leak. Traced in entry 13 to [C0062 (LuxR)](<../../sequences/kits/moclo-cidar/C0062_CD>) crosstalk, not to read-through.
<!-- /dnaforge:block -->

<!-- dnaforge:block {"payload":".forge/blocks/72d9f5fd6865a746.json","version":1,"visibleFingerprint":"a8d1bf5286ea4d25"} -->
## Related entries
<!-- /dnaforge:block -->

<!-- dnaforge:block {"payload":".forge/blocks/88f27eb7c39d3ac6.json","version":1,"visibleFingerprint":"fd40fba85548c4ea"} -->
- 11 — Burden mitigation via copy number and marker choice

- 13 — Orthogonality screen

- 18 — Synthesis, open problems, and the next design cycle
<!-- /dnaforge:block -->
