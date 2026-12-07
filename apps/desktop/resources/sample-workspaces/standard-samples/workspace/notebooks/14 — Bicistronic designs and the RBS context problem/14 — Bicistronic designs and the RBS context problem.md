# Bicistronic designs and the RBS context problem

<!-- dnaforge:notebook {"codecVersion":1,"formatVersion":2,"id":"corpus-14-context-independence","title":"Bicistronic designs and the RBS context problem"} -->

<!-- dnaforge:block {"payload":".forge/blocks/50ee6eea7bf93d91.json","version":1,"visibleFingerprint":"bf84d643a846b00f"} -->
# Bicistronic designs and the RBS context problem
<!-- /dnaforge:block -->

<!-- dnaforge:block {"payload":".forge/blocks/e6817afa449ae27a.json","version":1,"visibleFingerprint":"fb8d934bb74fb12f"} -->
> Directive — Test whether the entry-04 ladder transfers to a different CDS, and fix it if it does not.
>
<!-- /dnaforge:block -->

<!-- dnaforge:block {"payload":".forge/blocks/663825ddd5715c73.json","version":1,"visibleFingerprint":"f5116d64bd6c534e"} -->
## The claim under test
<!-- /dnaforge:block -->

<!-- dnaforge:block {"payload":".forge/blocks/4c8a7170bdea6ace.json","version":1,"visibleFingerprint":"b0b4dc1ef14336ce"} -->
Entry 04 measured the RBS ladder against [E1010m (mRFP)](<../../sequences/kits/moclo-cidar/E1010m_CD>) only, and flagged that monocistronic RBS strength is a property of the RBS-CDS pair rather than of the RBS. This entry tests that flag instead of trusting it.
<!-- /dnaforge:block -->

<!-- dnaforge:block {"payload":".forge/blocks/51a1e63e2c8293ca.json","version":1,"visibleFingerprint":"1548defb684fbe4f"} -->
## Design
<!-- /dnaforge:block -->

<!-- dnaforge:block {"payload":".forge/blocks/5de759d59ef96167.json","version":1,"visibleFingerprint":"bd33857113a133f1"} -->
The same ladder — [B0032m](<../../sequences/kits/moclo-cidar/B0032m_BC>), [B0033m](<../../sequences/kits/moclo-cidar/B0033m_BC>), [B0034m](<../../sequences/kits/moclo-cidar/B0034m_BC>) — re-measured against [E0040m (GFP)](<../../sequences/kits/moclo-cidar/E0040m_CD>) and [eBFP2](<../../sequences/kits/moclo-cidar/eBFP2_CD>). Then repeated with the bicistronic [BCD2](<../../sequences/kits/moclo-cidar/BCD2_BC>) and [BCD12](<../../sequences/kits/moclo-cidar/BCD12_BC>).
<!-- /dnaforge:block -->

<!-- dnaforge:block {"payload":".forge/blocks/16889a973320ec23.json","version":1,"visibleFingerprint":"9df5fc96cd5bc03a"} -->
## Result
<!-- /dnaforge:block -->

<!-- dnaforge:block {"payload":".forge/blocks/b06b2d992c2c8048.json","version":1,"visibleFingerprint":"6c2a3c7bf4435fa4"} -->
The monocistronic ladder reorders between reporters: [B0033m](<../../sequences/kits/moclo-cidar/B0033m_BC>) outperforms [B0034m](<../../sequences/kits/moclo-cidar/B0034m_BC>) with [eBFP2](<../../sequences/kits/moclo-cidar/eBFP2_CD>). The ladder is not a property of the RBS.
<!-- /dnaforge:block -->

<!-- dnaforge:block {"payload":".forge/blocks/201326a34f42611a.json","version":1,"visibleFingerprint":"7c280a9e1809bf89"} -->
The bicistronic designs hold their rank order across all three reporters, within 1.3-fold.
<!-- /dnaforge:block -->

<!-- dnaforge:block {"payload":".forge/blocks/2148aed77c37f04c.json","version":1,"visibleFingerprint":"03bd6b5cdba0d1b3"} -->
## Consequence
<!-- /dnaforge:block -->

<!-- dnaforge:block {"payload":".forge/blocks/d1f70dd7b5d21e6a.json","version":1,"visibleFingerprint":"3c81b4aacf557a41"} -->
Any future unit whose CDS is not [E1010m (mRFP)](<../../sequences/kits/moclo-cidar/E1010m_CD>) uses a bicistronic design. The entry-04 numbers remain valid only for [E1010m (mRFP)](<../../sequences/kits/moclo-cidar/E1010m_CD>), and are now annotated as such.
<!-- /dnaforge:block -->

<!-- dnaforge:block {"payload":".forge/blocks/72d9f5fd6865a746.json","version":1,"visibleFingerprint":"a8d1bf5286ea4d25"} -->
## Related entries
<!-- /dnaforge:block -->

<!-- dnaforge:block {"payload":".forge/blocks/7be3bc46b20e319c.json","version":1,"visibleFingerprint":"6217f287cb5c0912"} -->
- 04 — RBS ladder

- 02 — Part inventory and incoming QC

- 18 — Synthesis, open problems, and the next design cycle
<!-- /dnaforge:block -->
