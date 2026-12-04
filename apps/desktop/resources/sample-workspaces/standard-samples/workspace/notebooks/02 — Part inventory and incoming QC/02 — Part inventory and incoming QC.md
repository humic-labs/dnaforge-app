# Part inventory and incoming QC

<!-- dnaforge:notebook {"codecVersion":1,"formatVersion":2,"id":"corpus-02-part-inventory","title":"Part inventory and incoming QC"} -->

<!-- dnaforge:block {"payload":".forge/blocks/e1e43207b424485b.json","version":1,"visibleFingerprint":"0a9e8a801e835aed"} -->
# Part inventory and incoming QC
<!-- /dnaforge:block -->

<!-- dnaforge:block {"payload":".forge/blocks/ab7f260bf60853f6.json","version":1,"visibleFingerprint":"00cd7fc63349b3ef"} -->
> Directive — Establish that every part is the sequence it claims to be, before it enters an assembly.
>
<!-- /dnaforge:block -->

<!-- dnaforge:block {"payload":".forge/blocks/7e91640cce0314ca.json","version":1,"visibleFingerprint":"67bb38a5ec0aa047"} -->
## Why this is entry 02 and not an appendix
<!-- /dnaforge:block -->

<!-- dnaforge:block {"payload":".forge/blocks/751203972354c18b.json","version":1,"visibleFingerprint":"ac35c27c885784f6"} -->
Every downstream measurement inherits the identity of these parts. A mislabelled RBS does not fail loudly; it produces a clean, reproducible, wrong number, and the error is only discovered when a model stops fitting three months later.
<!-- /dnaforge:block -->

<!-- dnaforge:block {"payload":".forge/blocks/5df188b6c19ea0d5.json","version":1,"visibleFingerprint":"687321591c0557ae"} -->
## Promoter ladder
<!-- /dnaforge:block -->

<!-- dnaforge:block {"payload":".forge/blocks/6982a8709038ea2c.json","version":1,"visibleFingerprint":"20590ad0d1e30722"} -->
Anderson series, spanning roughly two orders of magnitude: [J23100 (strong)](<../../sequences/kits/moclo-cidar/J23100_AB>), [J23102](<../../sequences/kits/moclo-cidar/J23102_AB>), [J23106 (medium)](<../../sequences/kits/moclo-cidar/J23106_AB>), [J23107](<../../sequences/kits/moclo-cidar/J23107_AB>), [J23116 (weak)](<../../sequences/kits/moclo-cidar/J23116_AB>).
<!-- /dnaforge:block -->

<!-- dnaforge:block {"payload":".forge/blocks/d98ca22fae76efb7.json","version":1,"visibleFingerprint":"42415be0f4ab6c1a"} -->
The published relative strengths are used as priors only. They were measured in a different host and a different backbone, so they are re-measured in entry 03.
<!-- /dnaforge:block -->

<!-- dnaforge:block {"payload":".forge/blocks/c5523331758d1775.json","version":1,"visibleFingerprint":"35cfd56812f13344"} -->
## Translation initiation
<!-- /dnaforge:block -->

<!-- dnaforge:block {"payload":".forge/blocks/c697c8ed49f3e21b.json","version":1,"visibleFingerprint":"1afdd9a3abbba34f"} -->
Monocistronic RBS ladder: [B0032m (weak RBS)](<../../sequences/kits/moclo-cidar/B0032m_BC>), [B0033m](<../../sequences/kits/moclo-cidar/B0033m_BC>), [B0034m (strong RBS)](<../../sequences/kits/moclo-cidar/B0034m_BC>).
<!-- /dnaforge:block -->

<!-- dnaforge:block {"payload":".forge/blocks/c2b064accda199f2.json","version":1,"visibleFingerprint":"0ba6da87bb5b2e8b"} -->
Bicistronic designs [BCD2](<../../sequences/kits/moclo-cidar/BCD2_BC>) and [BCD12](<../../sequences/kits/moclo-cidar/BCD12_BC>) are held in reserve for entry 14, where context-independence matters more than absolute strength.
<!-- /dnaforge:block -->

<!-- dnaforge:block {"payload":".forge/blocks/dead7bdf669f42c5.json","version":1,"visibleFingerprint":"2b7f6c56f6c09498"} -->
## Reporters and regulators
<!-- /dnaforge:block -->

<!-- dnaforge:block {"payload":".forge/blocks/eae96aa8575f39eb.json","version":1,"visibleFingerprint":"5e49929a4c84c2c3"} -->
Reporters: [E1010m (mRFP)](<../../sequences/kits/moclo-cidar/E1010m_CD>), [E0040m (GFP)](<../../sequences/kits/moclo-cidar/E0040m_CD>), [eBFP2](<../../sequences/kits/moclo-cidar/eBFP2_CD>). Spectrally separable, so a three-colour readout is possible without deconvolution.
<!-- /dnaforge:block -->

<!-- dnaforge:block {"payload":".forge/blocks/16263e38153612e2.json","version":1,"visibleFingerprint":"ae3a7c4bc9331d47"} -->
Regulators: [C0012m (LacI)](<../../sequences/kits/moclo-cidar/C0012m_CD>), [C0040 (TetR)](<../../sequences/kits/moclo-cidar/C0040_CD>), [C0062 (LuxR)](<../../sequences/kits/moclo-cidar/C0062_CD>), [C0080 (AraC)](<../../sequences/kits/moclo-cidar/C0080_CD>).
<!-- /dnaforge:block -->

<!-- dnaforge:block {"payload":".forge/blocks/668241455c0b7c66.json","version":1,"visibleFingerprint":"fb49855ad28f7335"} -->
## Termination and vectors
<!-- /dnaforge:block -->

<!-- dnaforge:block {"payload":".forge/blocks/b01563c1f17f47f1.json","version":1,"visibleFingerprint":"cbda07f29a613ce8"} -->
Terminator in each required MoClo position: [B0015 (DE)](<../../sequences/kits/moclo-cidar/B0015_DE>), [B0015 (DF)](<../../sequences/kits/moclo-cidar/B0015_DF>), [B0015 (DG)](<../../sequences/kits/moclo-cidar/B0015_DG>), [B0015 (DH)](<../../sequences/kits/moclo-cidar/B0015_DH>).
<!-- /dnaforge:block -->

<!-- dnaforge:block {"payload":".forge/blocks/c6339618d23905ca.json","version":1,"visibleFingerprint":"38acf2f179d4319d"} -->
Destination vectors: [DVA_AE](<../../sequences/kits/moclo-cidar/DVA_AE>) and [DVK_AE](<../../sequences/kits/moclo-cidar/DVK_AE>) for single units; [DVK_EF](<../../sequences/kits/moclo-cidar/DVK_EF>) and [DVK_FG](<../../sequences/kits/moclo-cidar/DVK_FG>) for multi-unit assemblies.
<!-- /dnaforge:block -->

<!-- dnaforge:block {"payload":".forge/blocks/314cbbec6c71ffec.json","version":1,"visibleFingerprint":"6343c751193b2de9"} -->
## QC outcome
<!-- /dnaforge:block -->

<!-- dnaforge:block {"payload":".forge/blocks/4053631a65768492.json","version":1,"visibleFingerprint":"b0ae817d0bb20eaf"} -->
Every part above was verified by full-plasmid sequencing. Junction reads are the ones that matter: a correct interior with a scrambled fusion site is the failure this catches.
<!-- /dnaforge:block -->

<!-- dnaforge:block {"payload":".forge/blocks/72d9f5fd6865a746.json","version":1,"visibleFingerprint":"a8d1bf5286ea4d25"} -->
## Related entries
<!-- /dnaforge:block -->

<!-- dnaforge:block {"payload":".forge/blocks/05c99c899e925aff.json","version":1,"visibleFingerprint":"6f4c6ecad5ac0f31"} -->
- 01 — Programme charter

- 03 — Promoter strength re-characterisation in the working backbone

- 14 — Bicistronic designs and the RBS context problem
<!-- /dnaforge:block -->
