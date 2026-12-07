# Coupling a metabolite input to the gate

<!-- dnaforge:notebook {"codecVersion":1,"formatVersion":2,"id":"corpus-15-biosensor-coupling","title":"Coupling a metabolite input to the gate"} -->

<!-- dnaforge:block {"payload":".forge/blocks/cfaa1780bc272f0f.json","version":1,"visibleFingerprint":"152e22217e9d8e25"} -->
# Coupling a metabolite input to the gate
<!-- /dnaforge:block -->

<!-- dnaforge:block {"payload":".forge/blocks/e466d647d45ec2dd.json","version":1,"visibleFingerprint":"fc5c6ae23a175184"} -->
> Directive — Replace one synthetic input with a real metabolite sensor, and measure what that costs.
>
<!-- /dnaforge:block -->

<!-- dnaforge:block {"payload":".forge/blocks/51a1e63e2c8293ca.json","version":1,"visibleFingerprint":"1548defb684fbe4f"} -->
## Design
<!-- /dnaforge:block -->

<!-- dnaforge:block {"payload":".forge/blocks/b58e803f588971db.json","version":1,"visibleFingerprint":"a8849627bb83d769"} -->
The arabinose-responsive [C0080 (AraC)](<../../sequences/kits/moclo-cidar/C0080_CD>) and its promoter replace the third synthetic input. LuxR is retained on the second input, which is why the entry-13 swap was deferred.
<!-- /dnaforge:block -->

<!-- dnaforge:block {"payload":".forge/blocks/fd1a1c98994a0eeb.json","version":1,"visibleFingerprint":"92539bdbb678fae4"} -->
## Why this is the honest test
<!-- /dnaforge:block -->

<!-- dnaforge:block {"payload":".forge/blocks/5eb97c12b9f98fab.json","version":1,"visibleFingerprint":"553825db28880fec"} -->
A gate driven by three orthogonal synthetic inducers is a demonstration. A gate driven by a metabolite the host also metabolises is the actual application, and it is strictly harder: the input concentration changes during the experiment because the cells consume it.
<!-- /dnaforge:block -->

<!-- dnaforge:block {"payload":".forge/blocks/16889a973320ec23.json","version":1,"visibleFingerprint":"9df5fc96cd5bc03a"} -->
## Result
<!-- /dnaforge:block -->

<!-- dnaforge:block {"payload":".forge/blocks/554b0819280e1d95.json","version":1,"visibleFingerprint":"32ec0b82568bc70c"} -->
ON/OFF falls to 11-fold, below criterion. The loss is not crosstalk — it is input depletion: arabinose is consumed within 90 minutes, so the ON state decays during the measurement window.
<!-- /dnaforge:block -->

<!-- dnaforge:block {"payload":".forge/blocks/2148aed77c37f04c.json","version":1,"visibleFingerprint":"03bd6b5cdba0d1b3"} -->
## Consequence
<!-- /dnaforge:block -->

<!-- dnaforge:block {"payload":".forge/blocks/38b4a062615c47e2.json","version":1,"visibleFingerprint":"c1ba16397faaa837"} -->
A non-metabolisable analogue, or an arabinose-catabolism-deficient host, is required. Recorded as the primary open problem in entry 18.
<!-- /dnaforge:block -->

<!-- dnaforge:block {"payload":".forge/blocks/72d9f5fd6865a746.json","version":1,"visibleFingerprint":"a8d1bf5286ea4d25"} -->
## Related entries
<!-- /dnaforge:block -->

<!-- dnaforge:block {"payload":".forge/blocks/d6cbc06d45496014.json","version":1,"visibleFingerprint":"828a9c3a85093d28"} -->
- 13 — Orthogonality screen

- 17 — Plasmid retention and functional stability over 100 generations

- 18 — Synthesis, open problems, and the next design cycle
<!-- /dnaforge:block -->
