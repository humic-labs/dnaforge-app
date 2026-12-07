# RBS ladder — moving the tuning burden off the promoter

<!-- dnaforge:notebook {"codecVersion":1,"formatVersion":2,"id":"corpus-04-rbs-ladder","title":"RBS ladder — moving the tuning burden off the promoter"} -->

<!-- dnaforge:block {"payload":".forge/blocks/5625310c47b9e390.json","version":1,"visibleFingerprint":"6f83ec6ff83da946"} -->
# RBS ladder — moving the tuning burden off the promoter
<!-- /dnaforge:block -->

<!-- dnaforge:block {"payload":".forge/blocks/d0b13ff93f12b8df.json","version":1,"visibleFingerprint":"06bc59f8c85f7932"} -->
> Directive — Recover the dynamic range lost by retiring the weak promoter, using translation initiation instead.
>
<!-- /dnaforge:block -->

<!-- dnaforge:block {"payload":".forge/blocks/851bbc6337a33b32.json","version":1,"visibleFingerprint":"81680ab413114b81"} -->
## Rationale
<!-- /dnaforge:block -->

<!-- dnaforge:block {"payload":".forge/blocks/90f902c792981fe4.json","version":1,"visibleFingerprint":"421bf96a3e4aa923"} -->
Entry 03 showed the promoter ladder is compressed in this backbone. Translation initiation is the other lever, and it is largely orthogonal to transcription — so tuning here does not perturb the promoter measurements already banked.
<!-- /dnaforge:block -->

<!-- dnaforge:block {"payload":".forge/blocks/51a1e63e2c8293ca.json","version":1,"visibleFingerprint":"1548defb684fbe4f"} -->
## Design
<!-- /dnaforge:block -->

<!-- dnaforge:block {"payload":".forge/blocks/79ae79adbb4a00d5.json","version":1,"visibleFingerprint":"53a34297397d05a5"} -->
Reference promoter [J23106](<../../sequences/kits/moclo-cidar/J23106_AB>) fixed. RBS varied across [B0032m](<../../sequences/kits/moclo-cidar/B0032m_BC>), [B0033m](<../../sequences/kits/moclo-cidar/B0033m_BC>), [B0034m](<../../sequences/kits/moclo-cidar/B0034m_BC>). Reporter [E1010m (mRFP)](<../../sequences/kits/moclo-cidar/E1010m_CD>), terminator [B0015](<../../sequences/kits/moclo-cidar/B0015_DE>), vector [DVA_AE](<../../sequences/kits/moclo-cidar/DVA_AE>).
<!-- /dnaforge:block -->

<!-- dnaforge:block {"payload":".forge/blocks/16889a973320ec23.json","version":1,"visibleFingerprint":"9df5fc96cd5bc03a"} -->
## Result
<!-- /dnaforge:block -->

<!-- dnaforge:block {"payload":".forge/blocks/30760aefe7ea9816.json","version":1,"visibleFingerprint":"c06fab066e6064a9"} -->
The RBS ladder spans 31-fold, against 9-fold for the promoter ladder in the same backbone. Tuning moves to the RBS for the remainder of the programme.
<!-- /dnaforge:block -->

<!-- dnaforge:block {"payload":".forge/blocks/a4296c5dbe3a4901.json","version":1,"visibleFingerprint":"dfac03a05e7a35bc"} -->
## Caveat carried forward
<!-- /dnaforge:block -->

<!-- dnaforge:block {"payload":".forge/blocks/0eb37c9edc0c4807.json","version":1,"visibleFingerprint":"c229475a39ecc5e1"} -->
These RBSs are monocistronic and therefore context-sensitive: the 5′ UTR formed with the downstream CDS changes their effective strength. This ladder is only valid for [E1010m (mRFP)](<../../sequences/kits/moclo-cidar/E1010m_CD>). Entry 14 addresses it with bicistronic designs.
<!-- /dnaforge:block -->

<!-- dnaforge:block {"payload":".forge/blocks/72d9f5fd6865a746.json","version":1,"visibleFingerprint":"a8d1bf5286ea4d25"} -->
## Related entries
<!-- /dnaforge:block -->

<!-- dnaforge:block {"payload":".forge/blocks/72cecf774a789d5d.json","version":1,"visibleFingerprint":"e26576103899eb55"} -->
- 03 — Promoter strength re-characterisation in the working backbone

- 05 — Three-colour reporter calibration and maturation correction

- 14 — Bicistronic designs and the RBS context problem
<!-- /dnaforge:block -->
