# Host burden of the two-input gate

<!-- dnaforge:notebook {"codecVersion":1,"formatVersion":2,"id":"corpus-10-burden-measurement","title":"Host burden of the two-input gate"} -->

<!-- dnaforge:block {"payload":".forge/blocks/90006ed7f70677e2.json","version":1,"visibleFingerprint":"1466e6c6261df424"} -->
# Host burden of the two-input gate
<!-- /dnaforge:block -->

<!-- dnaforge:block {"payload":".forge/blocks/916ba6ca0a3ecf86.json","version":1,"visibleFingerprint":"4f58d2e30b800cab"} -->
> Directive — Measure the growth cost now, so the three-input result can be attributed to design rather than to physiology.
>
<!-- /dnaforge:block -->

<!-- dnaforge:block {"payload":".forge/blocks/d764a54714d7008b.json","version":1,"visibleFingerprint":"800613520f94027e"} -->
## Method
<!-- /dnaforge:block -->

<!-- dnaforge:block {"payload":".forge/blocks/2887feae74c5ff94.json","version":1,"visibleFingerprint":"621c7e680f63d39c"} -->
Specific growth rate from OD600 across the exponential window, gate versus empty [DVK_EF](<../../sequences/kits/moclo-cidar/DVK_EF>), four biological replicates.
<!-- /dnaforge:block -->

<!-- dnaforge:block {"payload":".forge/blocks/feb617c42f7b0b93.json","version":1,"visibleFingerprint":"cbad8919886f3668"} -->
Growth rate, not final OD. Final OD conflates rate with yield and is insensitive to exactly the burden being looked for.
<!-- /dnaforge:block -->

<!-- dnaforge:block {"payload":".forge/blocks/16889a973320ec23.json","version":1,"visibleFingerprint":"9df5fc96cd5bc03a"} -->
## Result
<!-- /dnaforge:block -->

<!-- dnaforge:block {"payload":".forge/blocks/2658a55d38d83486.json","version":1,"visibleFingerprint":"a5ac578852630e75"} -->
Fully induced gate grows 14 percent slower than the empty-vector control. Uninduced is within noise, so the cost is expression, not plasmid maintenance.
<!-- /dnaforge:block -->

<!-- dnaforge:block {"payload":".forge/blocks/51d86f330022b4d4.json","version":1,"visibleFingerprint":"0dd39778d527682b"} -->
## Projection, and why it is only a projection
<!-- /dnaforge:block -->

<!-- dnaforge:block {"payload":".forge/blocks/100c38d0ece8b542.json","version":1,"visibleFingerprint":"f3ae248bba06f52b"} -->
Naive linear extrapolation puts a three-input gate near 21 percent, just outside the charter limit. Burden is not linear in expression load, so this is a flag rather than a prediction — entry 11 tests mitigation before entry 12 spends the build.
<!-- /dnaforge:block -->

<!-- dnaforge:block {"payload":".forge/blocks/72d9f5fd6865a746.json","version":1,"visibleFingerprint":"a8d1bf5286ea4d25"} -->
## Related entries
<!-- /dnaforge:block -->

<!-- dnaforge:block {"payload":".forge/blocks/15f4520e772b4129.json","version":1,"visibleFingerprint":"3d1447cd6c61ec81"} -->
- 09 — Two-input AND gate

- 11 — Burden mitigation via copy number and marker choice

- 16 — Gate behaviour across the full growth curve
<!-- /dnaforge:block -->
