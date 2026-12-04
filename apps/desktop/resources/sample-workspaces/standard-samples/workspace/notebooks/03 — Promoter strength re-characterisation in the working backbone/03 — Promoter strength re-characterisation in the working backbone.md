# Promoter strength re-characterisation in the working backbone

<!-- dnaforge:notebook {"codecVersion":1,"formatVersion":2,"id":"corpus-03-promoter-characterisation","title":"Promoter strength re-characterisation in the working backbone"} -->

<!-- dnaforge:block {"payload":".forge/blocks/7267bfac0aeeb175.json","version":1,"visibleFingerprint":"893c95c9985ed5f3"} -->
# Promoter strength re-characterisation in the working backbone
<!-- /dnaforge:block -->

<!-- dnaforge:block {"payload":".forge/blocks/956a7346ac799216.json","version":1,"visibleFingerprint":"7b943fdff4a0cf73"} -->
> Directive — Re-measure the promoter ladder in OUR host and OUR backbone, because published strengths do not transfer.
>
<!-- /dnaforge:block -->

<!-- dnaforge:block {"payload":".forge/blocks/51a1e63e2c8293ca.json","version":1,"visibleFingerprint":"1548defb684fbe4f"} -->
## Design
<!-- /dnaforge:block -->

<!-- dnaforge:block {"payload":".forge/blocks/23490c9c6f0b682c.json","version":1,"visibleFingerprint":"f091840d5b28c96f"} -->
Each promoter drives [E1010m (mRFP)](<../../sequences/kits/moclo-cidar/E1010m_CD>) through the strong RBS [B0034m](<../../sequences/kits/moclo-cidar/B0034m_BC>), terminated by [B0015](<../../sequences/kits/moclo-cidar/B0015_DE>), in [DVA_AE](<../../sequences/kits/moclo-cidar/DVA_AE>). Only the promoter varies.
<!-- /dnaforge:block -->

<!-- dnaforge:block {"payload":".forge/blocks/b87ddf18b2eb3daf.json","version":1,"visibleFingerprint":"fff2dbc9caf3be60"} -->
Holding RBS, reporter, terminator and vector constant is what makes the resulting numbers a promoter ladder rather than five unrelated measurements.
<!-- /dnaforge:block -->

<!-- dnaforge:block {"payload":".forge/blocks/1ad99fca27906ef4.json","version":1,"visibleFingerprint":"46e2d31baf90e979"} -->
## Controls
<!-- /dnaforge:block -->

<!-- dnaforge:block {"payload":".forge/blocks/dc986652b59bf373.json","version":1,"visibleFingerprint":"708c1b9cba4245f7"} -->
Positive: [pJ02B2Rm control](<../../sequences/kits/moclo-cidar/pJ02B2Rm_AE>), a characterised composite from the same kit.
<!-- /dnaforge:block -->

<!-- dnaforge:block {"payload":".forge/blocks/d51944f011a70587.json","version":1,"visibleFingerprint":"a6b169668b942ecb"} -->
Negative: [DVA_AE](<../../sequences/kits/moclo-cidar/DVA_AE>) with no transcription unit, to establish the autofluorescence floor. Without it, a weak promoter is indistinguishable from background.
<!-- /dnaforge:block -->

<!-- dnaforge:block {"payload":".forge/blocks/4c5a1214869792f7.json","version":1,"visibleFingerprint":"a757673f0abb0058"} -->
## Measurement
<!-- /dnaforge:block -->

<!-- dnaforge:block {"payload":".forge/blocks/bab84f844ca0f00c.json","version":1,"visibleFingerprint":"e975a42bb07ef595"} -->
Plate reader, 96-well, three biological and three technical replicates. Fluorescence normalised to OD600 and reported at mid-exponential phase.
<!-- /dnaforge:block -->

<!-- dnaforge:block {"payload":".forge/blocks/dbc4bc804f1fea17.json","version":1,"visibleFingerprint":"b8ba1565c9ffa318"} -->
Absolute units are not claimed. The ladder is internally calibrated and only ratios are carried forward.
<!-- /dnaforge:block -->

<!-- dnaforge:block {"payload":".forge/blocks/16889a973320ec23.json","version":1,"visibleFingerprint":"9df5fc96cd5bc03a"} -->
## Result
<!-- /dnaforge:block -->

<!-- dnaforge:block {"payload":".forge/blocks/4217cb53ffcb2d0a.json","version":1,"visibleFingerprint":"b2aec785ee327e90"} -->
[J23100](<../../sequences/kits/moclo-cidar/J23100_AB>) and [J23102](<../../sequences/kits/moclo-cidar/J23102_AB>) fall within 1.4-fold of each other in this backbone, closer than the published ladder suggests. [J23116](<../../sequences/kits/moclo-cidar/J23116_AB>) sits only 2.3-fold above the floor, which makes it unsuitable as a logic input.
<!-- /dnaforge:block -->

<!-- dnaforge:block {"payload":".forge/blocks/992a83dd4a83b970.json","version":1,"visibleFingerprint":"3eaf24ae33750fbf"} -->
## Consequence for the programme
<!-- /dnaforge:block -->

<!-- dnaforge:block {"payload":".forge/blocks/a34c307fbe9d48d3.json","version":1,"visibleFingerprint":"bac6fbd44dce1e84"} -->
[J23106](<../../sequences/kits/moclo-cidar/J23106_AB>) is selected as the reference promoter for all downstream logic. [J23116](<../../sequences/kits/moclo-cidar/J23116_AB>) is retired from the input set — see entry 04 for the RBS-based tuning that replaces it.
<!-- /dnaforge:block -->

<!-- dnaforge:block {"payload":".forge/blocks/72d9f5fd6865a746.json","version":1,"visibleFingerprint":"a8d1bf5286ea4d25"} -->
## Related entries
<!-- /dnaforge:block -->

<!-- dnaforge:block {"payload":".forge/blocks/4fc31ca62b4e1847.json","version":1,"visibleFingerprint":"f3b5184d78fe0727"} -->
- 02 — Part inventory and incoming QC

- 04 — RBS ladder

- 09 — Two-input AND gate
<!-- /dnaforge:block -->
