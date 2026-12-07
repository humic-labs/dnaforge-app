# Single transcription unit assembly — Golden Gate conditions

<!-- dnaforge:notebook {"codecVersion":1,"formatVersion":2,"id":"corpus-07-single-unit-assembly","title":"Single transcription unit assembly — Golden Gate conditions"} -->

<!-- dnaforge:block {"payload":".forge/blocks/cf7470b1b5563bda.json","version":1,"visibleFingerprint":"53292204a7d4b45c"} -->
# Single transcription unit assembly — Golden Gate conditions
<!-- /dnaforge:block -->

<!-- dnaforge:block {"payload":".forge/blocks/36782b18c4b5f611.json","version":1,"visibleFingerprint":"21b8dbd5120a4c68"} -->
> Directive — Lock the assembly chemistry on the easy case, so a later failure is a design failure and not a protocol failure.
>
<!-- /dnaforge:block -->

<!-- dnaforge:block {"payload":".forge/blocks/5920c9992014a4c3.json","version":1,"visibleFingerprint":"b7748e2ce4bce9d2"} -->
## Reaction
<!-- /dnaforge:block -->

<!-- dnaforge:block {"payload":".forge/blocks/821a25dc5170ee9d.json","version":1,"visibleFingerprint":"0825af95c39293a6"} -->
BsaI-HFv2 with T4 ligase, 37 C and 16 C cycling, 30 cycles, followed by a 60 C final digest to linearise unreacted destination vector.
<!-- /dnaforge:block -->

<!-- dnaforge:block {"payload":".forge/blocks/65a7ddc672bbc56a.json","version":1,"visibleFingerprint":"7c0c5c0691f98dec"} -->
Assembly: [J23106](<../../sequences/kits/moclo-cidar/J23106_AB>) plus [B0034m](<../../sequences/kits/moclo-cidar/B0034m_BC>) plus [E1010m (mRFP)](<../../sequences/kits/moclo-cidar/E1010m_CD>) plus [B0015](<../../sequences/kits/moclo-cidar/B0015_DE>) into [DVA_AE](<../../sequences/kits/moclo-cidar/DVA_AE>).
<!-- /dnaforge:block -->

<!-- dnaforge:block {"payload":".forge/blocks/7e08ec37b37e2391.json","version":1,"visibleFingerprint":"343a9356aa25566c"} -->
## Why the final digest matters
<!-- /dnaforge:block -->

<!-- dnaforge:block {"payload":".forge/blocks/1184b85c2a424995.json","version":1,"visibleFingerprint":"a8983f1692a51a6d"} -->
Without it, uncut [DVA_AE](<../../sequences/kits/moclo-cidar/DVA_AE>) carries its own selectable marker and transforms efficiently, producing a background of white colonies that look like failed assemblies. The digest is the difference between a 4 percent and a 92 percent correct rate.
<!-- /dnaforge:block -->

<!-- dnaforge:block {"payload":".forge/blocks/16889a973320ec23.json","version":1,"visibleFingerprint":"9df5fc96cd5bc03a"} -->
## Result
<!-- /dnaforge:block -->

<!-- dnaforge:block {"payload":".forge/blocks/40118483b5c74c50.json","version":1,"visibleFingerprint":"cd2c0dde4e5ddf87"} -->
92 percent correct by colony PCR, 12 of 13 colonies. The single incorrect colony was an empty vector, not a misassembly.
<!-- /dnaforge:block -->

<!-- dnaforge:block {"payload":".forge/blocks/f20e8074ea3a6de1.json","version":1,"visibleFingerprint":"471647eff7ca1c06"} -->
## Conditions frozen
<!-- /dnaforge:block -->

<!-- dnaforge:block {"payload":".forge/blocks/adc4b14905ef95ba.json","version":1,"visibleFingerprint":"2a3c34a09c1da7dd"} -->
These conditions are now fixed for the programme. Entry 08 verifies the product; entry 09 uses them for the first real gate.
<!-- /dnaforge:block -->

<!-- dnaforge:block {"payload":".forge/blocks/72d9f5fd6865a746.json","version":1,"visibleFingerprint":"a8d1bf5286ea4d25"} -->
## Related entries
<!-- /dnaforge:block -->

<!-- dnaforge:block {"payload":".forge/blocks/25804fe9391ab1e6.json","version":1,"visibleFingerprint":"f442ed16bac940ce"} -->
- 06 — Terminator insulation and read-through between adjacent units

- 08 — Assembly verification

- 09 — Two-input AND gate
<!-- /dnaforge:block -->
