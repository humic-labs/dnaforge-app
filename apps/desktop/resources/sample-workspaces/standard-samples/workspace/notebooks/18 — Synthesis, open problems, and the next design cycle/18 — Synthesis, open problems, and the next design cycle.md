# Synthesis, open problems, and the next design cycle

<!-- dnaforge:notebook {"codecVersion":1,"formatVersion":2,"id":"corpus-18-synthesis","title":"Synthesis, open problems, and the next design cycle"} -->

<!-- dnaforge:block {"payload":".forge/blocks/67e7164ca8e9f77b.json","version":1,"visibleFingerprint":"c3837e19b2d9cbf9"} -->
# Synthesis, open problems, and the next design cycle
<!-- /dnaforge:block -->

<!-- dnaforge:block {"payload":".forge/blocks/e2747c2cdc6ee9f8.json","version":1,"visibleFingerprint":"edd69be135bb4be9"} -->
> Directive — State what was established, what failed, and what the next cycle must change.
>
<!-- /dnaforge:block -->

<!-- dnaforge:block {"payload":".forge/blocks/e5f3b0d6a7cb6ae9.json","version":1,"visibleFingerprint":"e2c0e5b184328a12"} -->
## Established
<!-- /dnaforge:block -->

<!-- dnaforge:block {"payload":".forge/blocks/ea53ad31924d260b.json","version":1,"visibleFingerprint":"6a4a0146fae1b6f6"} -->
A three-input AND gate meeting all three charter criteria: 26-fold ON/OFF, 65 percent retention into stationary phase, 17 percent growth cost. See entries 12 and 16.
<!-- /dnaforge:block -->

<!-- dnaforge:block {"payload":".forge/blocks/406b2a7b24ae8449.json","version":1,"visibleFingerprint":"14fabd74f10c4c64"} -->
Promoter ladders do not transfer between backbones (entry 03), and monocistronic RBS ladders do not transfer between CDSs (entry 14). Both were assumptions at the charter stage and both were wrong.
<!-- /dnaforge:block -->

<!-- dnaforge:block {"payload":".forge/blocks/4004e29b61826b07.json","version":1,"visibleFingerprint":"59b292d6a1900aea"} -->
## Failed
<!-- /dnaforge:block -->

<!-- dnaforge:block {"payload":".forge/blocks/91a9f57fc724a8c3.json","version":1,"visibleFingerprint":"bd93c144ebceb296"} -->
Metabolite input coupling, at 11-fold (entry 15). The cause is input depletion, not circuit design.
<!-- /dnaforge:block -->

<!-- dnaforge:block {"payload":".forge/blocks/42126d5339fca5c9.json","version":1,"visibleFingerprint":"e3c50a2c6def4d3c"} -->
Selection-free stability (entry 17), which selects for degraded gates rather than simply losing them.
<!-- /dnaforge:block -->

<!-- dnaforge:block {"payload":".forge/blocks/9153c792144db0e5.json","version":1,"visibleFingerprint":"d81a5bdd606f7bae"} -->
## Carried as open
<!-- /dnaforge:block -->

<!-- dnaforge:block {"payload":".forge/blocks/7c1d9d12b0e78f9c.json","version":1,"visibleFingerprint":"6358075192677b69"} -->
Non-metabolisable arabinose analogue, or a catabolism-deficient host, for the entry-15 input.
<!-- /dnaforge:block -->

<!-- dnaforge:block {"payload":".forge/blocks/fc4074b87a343b78.json","version":1,"visibleFingerprint":"de36b44ba73c25e1"} -->
Chromosomal integration, required before any selection-free deployment.
<!-- /dnaforge:block -->

<!-- dnaforge:block {"payload":".forge/blocks/11791d9a74b1d0ff.json","version":1,"visibleFingerprint":"0a80fc5d0b5aec7a"} -->
The [C0062 (LuxR)](<../../sequences/kits/moclo-cidar/C0062_CD>) to [R0040 (pTet)](<../../sequences/kits/moclo-cidar/R0040_AB>) crosstalk from entry 13 remains unfixed and is now the largest single leak in the gate.
<!-- /dnaforge:block -->

<!-- dnaforge:block {"payload":".forge/blocks/ad228e21c51ca0dc.json","version":1,"visibleFingerprint":"1e1fceaeebd7b0cf"} -->
## What the next cycle changes first
<!-- /dnaforge:block -->

<!-- dnaforge:block {"payload":".forge/blocks/9f5a773187985190.json","version":1,"visibleFingerprint":"b3d328c0d8610fbb"} -->
The input, not the gate. Two of the three failures above are input problems, and the gate itself met every criterion it was given.
<!-- /dnaforge:block -->

<!-- dnaforge:block {"payload":".forge/blocks/72d9f5fd6865a746.json","version":1,"visibleFingerprint":"a8d1bf5286ea4d25"} -->
## Related entries
<!-- /dnaforge:block -->

<!-- dnaforge:block {"payload":".forge/blocks/4ada93610152516f.json","version":1,"visibleFingerprint":"46a6c09736441ecf"} -->
- 01 — Programme charter

- 12 — Three-input AND gate

- 15 — Coupling a metabolite input to the gate

- 17 — Plasmid retention and functional stability over 100 generations
<!-- /dnaforge:block -->
