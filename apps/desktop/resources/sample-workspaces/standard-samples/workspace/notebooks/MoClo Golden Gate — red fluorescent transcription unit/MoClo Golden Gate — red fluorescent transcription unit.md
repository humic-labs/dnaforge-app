# MoClo Golden Gate — red fluorescent transcription unit

<!-- dnaforge:notebook {"codecVersion":1,"formatVersion":2,"id":"example-moclo-golden-gate","title":"MoClo Golden Gate — red fluorescent transcription unit"} -->

<!-- dnaforge:block {"payload":".forge/blocks/497aea5064709bac.json","version":1,"visibleFingerprint":"c2a6967320fa7c7a"} -->
# MoClo Golden Gate — red fluorescent transcription unit
<!-- /dnaforge:block -->

<!-- dnaforge:block {"payload":".forge/blocks/e94d310df9d5d893.json","version":1,"visibleFingerprint":"f65ac9bb8c96a3bb"} -->
Aim — assemble a Level 1 transcription unit that expresses a red fluorescent protein by a one-pot BsaI Golden Gate reaction (CIDAR MoClo), combining four Level-0 parts — [J23106](<../../sequences/kits/moclo-cidar/J23106_AB>), [B0034m](<../../sequences/kits/moclo-cidar/B0034m_BC>), [E1010m (mRFP)](<../../sequences/kits/moclo-cidar/E1010m_CD>), [B0015](<../../sequences/kits/moclo-cidar/B0015_DE>) and [DVA_AE](<../../sequences/kits/moclo-cidar/DVA_AE>) — into the destination vector. Fusion-site overhangs order the parts scarlessly; the vector's lacZα dropout plus mRFP give a two-colour screen.
<!-- /dnaforge:block -->

<!-- dnaforge:block {"payload":".forge/blocks/5ceb98a5b0f612b9.json","version":1,"visibleFingerprint":"305172f046d2cd9c"} -->
## The five parts
<!-- /dnaforge:block -->

<!-- dnaforge:block {"payload":".forge/blocks/edd89f281c1714d1.json","version":1,"visibleFingerprint":"f55d78e5eeeefc3a"} -->
Every part is a real sequence file in this workspace — click a chip to open it in the sequence viewer.
<!-- /dnaforge:block -->

<!-- dnaforge:block {"payload":".forge/blocks/84c1e2a058c8cda8.json","version":1,"visibleFingerprint":"b44b30e161c29544"} -->
- [J23106](<../../sequences/kits/moclo-cidar/J23106_AB>) — constitutive promoter (Anderson family), fusion sites A→B.

- [B0034m](<../../sequences/kits/moclo-cidar/B0034m_BC>) — strong ribosome-binding site (Weiss), B→C.

- [E1010m (mRFP)](<../../sequences/kits/moclo-cidar/E1010m_CD>) — red-fluorescent CDS (monomeric DsRed derivative), C→D.

- [B0015](<../../sequences/kits/moclo-cidar/B0015_DE>) — double transcription terminator (B0010:B0012), D→E.

- [DVA_AE](<../../sequences/kits/moclo-cidar/DVA_AE>) — Level 1 destination vector: lacZα dropout + AmpR, accepts A…E.
<!-- /dnaforge:block -->

<!-- dnaforge:block {"payload":".forge/blocks/f2d7c7001b38edb2.json","version":1,"visibleFingerprint":"45a199011bd81b6f"} -->
## The protein we're expressing
<!-- /dnaforge:block -->

<!-- dnaforge:block {"payload":".forge/blocks/b6f2eb5f46a8d916.json","version":1,"visibleFingerprint":"876e58ea54f22dec"} -->
> DNAForge structure3d block (version 1). Open in a compatible DNAForge version to edit it.
<!-- /dnaforge:block -->

<!-- dnaforge:block {"payload":".forge/blocks/df66c13015c2fcc5.json","version":1,"visibleFingerprint":"85125d70cf6b285d"} -->
[E1010m (mRFP)](<../../sequences/kits/moclo-cidar/E1010m_CD>) is mRFP1 (a monomeric derivative of DsRed, Campbell et al. 2002). Shown is mCherry (PDB 2H5Q, 1.36 Å) — the widely-used optimised descendant of the same DsRed→mRFP1 lineage: an 11-stranded β-barrel enclosing the autocatalytic Met-Tyr-Gly chromophore.
<!-- /dnaforge:block -->

<!-- dnaforge:block {"payload":".forge/blocks/82245bc6c642012a.json","version":1,"visibleFingerprint":"78e72ce38e1ca7ff"} -->
## The MoClo idea
<!-- /dnaforge:block -->

<!-- dnaforge:block {"payload":".forge/blocks/6500ddc2703fe39c.json","version":1,"visibleFingerprint":"cf71edbbf0abffb9"} -->
> Level 0 (basic parts: promoter, RBS, CDS, terminator)  →  Golden Gate  →  Level 1 (one transcription unit)  →  Golden Gate  →  Level 2 (multigene).
>
<!-- /dnaforge:block -->

<!-- dnaforge:block {"payload":".forge/blocks/0763a215340c1fc6.json","version":1,"visibleFingerprint":"83c1d87875f17959"} -->
Each Level-0 part is pre-domesticated (internal BsaI sites removed) and flanked by BsaI sites that release a 4-bp fusion overhang. The overhangs run A-B-C-D-E, so parts can only assemble in one order:
<!-- /dnaforge:block -->

<!-- dnaforge:block {"payload":".forge/blocks/d6584c4462d959bc.json","version":1,"visibleFingerprint":"98105feef5640bca"} -->
| A | B | C | D |
| --- | --- | --- | --- |
| Part | Left site | Right site | Junction it defines |
| Promoter (J23106) | A | B | vector → promoter \| promoter → RBS |
| RBS (B0034m) | B | C | promoter → RBS \| RBS → CDS (ATG) |
| CDS (E1010m) | C | D | RBS → CDS \| CDS → terminator |
| Terminator (B0015) | D | E | CDS → terminator \| terminator → vector |
| Destination (DVA_AE) | A | E | accepts the whole A→E unit; drops lacZα |
<!-- /dnaforge:block -->

<!-- dnaforge:block {"payload":".forge/blocks/bced4499efa78487.json","version":1,"visibleFingerprint":"ded79c78b8d089ca"} -->
## Golden Gate reaction
<!-- /dnaforge:block -->

<!-- dnaforge:block {"payload":".forge/blocks/89a222036bbff884.json","version":1,"visibleFingerprint":"a023dc8a3fc3f457"} -->
Enter each miniprep's **yield** (ng/µL); the table computes fmol/µL from the fragment size, the **equimolar µL to add** for the target fmol, and the master-mix volume. Set the master-mix multiplier to your number of reactions × 1.1 (e.g. 4 reactions → 4.4×); every master-mix column scales by it.
<!-- /dnaforge:block -->

<!-- dnaforge:block {"payload":".forge/blocks/22f03dffa47b852a.json","version":1,"visibleFingerprint":"4a57af05d790bf42"} -->
| A | B | C | D | E | F |
| --- | --- | --- | --- | --- | --- |
| Target fmol / part | 20 | # reactions | 4 | MM multiplier (#rxns×1.1) | 4.4 |
| Component | Size (bp) | Yield (ng/µL) | fmol/µL | µL / rxn | Master mix (µL) |
| J23106 | 2143 | 60 | =C3*1000000/650/B3 | =$B$1*B3*650/C3/1000000 | =$B$1*B3*650/C3/1000000*$F$1 |
| B0034m | 2129 | 55 | =C4*1000000/650/B4 | =$B$1*B4*650/C4/1000000 | =$B$1*B4*650/C4/1000000*$F$1 |
| E1010m (mRFP) | 2789 | 75 | =C5*1000000/650/B5 | =$B$1*B5*650/C5/1000000 | =$B$1*B5*650/C5/1000000*$F$1 |
| B0015 | 2237 | 50 | =C6*1000000/650/B6 | =$B$1*B6*650/C6/1000000 | =$B$1*B6*650/C6/1000000*$F$1 |
| DVA_AE | 2606 | 40 | =C7*1000000/650/B7 | =$B$1*B7*650/C7/1000000 | =$B$1*B7*650/C7/1000000*$F$1 |
| BsaI-HFv2 (NEB) |  |  |  | 1 | =E8*$F$1 |
| T4 DNA ligase |  |  |  | 1 | =E9*$F$1 |
| 10× T4 ligase buffer |  |  |  | 2 | =E10*$F$1 |
| Nuclease-free water |  |  |  | to 20 µL | to 20 µL × mult |
| Reaction total |  |  |  | 20 | =E12*$F$1 |
<!-- /dnaforge:block -->

<!-- dnaforge:block {"payload":".forge/blocks/5818363641639d8c.json","version":1,"visibleFingerprint":"2d806d097fc6b3ed"} -->
The ×1.1 multiplier makes ~10% extra (here 0.4 reaction's worth) as master-mix leftover, covering pipetting loss. If any part's µL/rxn is below ~0.5 µL, dilute that miniprep so it's pipettable.
<!-- /dnaforge:block -->

<!-- dnaforge:block {"payload":".forge/blocks/953c2615d2a5aa37.json","version":1,"visibleFingerprint":"1ac741de6dad35ca"} -->
Thermocycler — one-pot cycled digestion-ligation:
<!-- /dnaforge:block -->

<!-- dnaforge:block {"payload":".forge/blocks/7e962627b8b4aa7f.json","version":1,"visibleFingerprint":"338e9c37c344f82d"} -->
```
[ 37 °C 1 min → 16 °C 1 min ] × 30
37 °C  5 min   (final digest)
80 °C 10 min   (heat-kill)
 4 °C  hold
```
<!-- /dnaforge:block -->

<!-- dnaforge:block {"payload":".forge/blocks/ce8d63f587c88785.json","version":1,"visibleFingerprint":"ba67bda0416ce208"} -->
## Transformation & screening
<!-- /dnaforge:block -->

<!-- dnaforge:block {"payload":".forge/blocks/111c4e5f67ed390a.json","version":1,"visibleFingerprint":"57e596da8293e5d7"} -->
- [ ] Transform 2 µL of the reaction into 50 µL chemically-competent DH5α (heat-shock 42 °C, 30 s).

- [ ] Recover in 250 µL SOC, 37 °C, 1 h, shaking.

- [ ] Plate on LB + ampicillin (100 µg/mL) + X-gal + IPTG.

- [ ] Incubate 37 °C overnight, then 4 °C for colour to develop.
<!-- /dnaforge:block -->

<!-- dnaforge:block {"payload":".forge/blocks/0ca610f95b71dac2.json","version":1,"visibleFingerprint":"739198c7c566d6a4"} -->
Read-out: **white** colonies = lacZα replaced by the transcription unit (assembled); **blue** = empty/re-ligated vector. Correct white colonies are also **red/pink** — mRFP is expressed from J23106.
<!-- /dnaforge:block -->

<!-- dnaforge:block {"payload":".forge/blocks/616bcd42f6f2c3bc.json","version":1,"visibleFingerprint":"4f3ea0bb46cc0951"} -->
## Colony screening
<!-- /dnaforge:block -->

<!-- dnaforge:block {"payload":".forge/blocks/03348cd8e422807f.json","version":1,"visibleFingerprint":"1ed97e7c81b36d61"} -->
Colony PCR with the M13 universal primers already present in [DVA_AE](<../../sequences/kits/moclo-cidar/DVA_AE>) (M13-F / M13-R flank the cloning site):
<!-- /dnaforge:block -->

<!-- dnaforge:block {"payload":".forge/blocks/07738d5758037a0b.json","version":1,"visibleFingerprint":"cbca7df0d52cdbea"} -->
| A | B | C | D | E | F | G |
| --- | --- | --- | --- | --- | --- | --- |
| Component | µL / rxn | Master mix (µL) | # reactions | 8 | mult (×1.1) | 8.8 |
| 2× master mix | 10 | =B2*$G$1 |  |  |  |  |
| M13-F (10 µM) | 0.5 | =B3*$G$1 |  |  |  |  |
| M13-R (10 µM) | 0.5 | =B4*$G$1 |  |  |  |  |
| Water | 9 | =B5*$G$1 |  |  |  |  |
<!-- /dnaforge:block -->

<!-- dnaforge:block {"payload":".forge/blocks/413b9bb93b120329.json","version":1,"visibleFingerprint":"a839220585ef098f"} -->
Expected: correct assembly ≈ transcription unit (~0.9 kb) + M13 flanks ≈ `~1.3 kb`; empty/re-ligated vector runs small. Confirm with an EcoRI/PstI diagnostic digest and Sanger sequencing (M13-F / M13-R).
<!-- /dnaforge:block -->

<!-- dnaforge:block {"payload":".forge/blocks/7663ebc3b7b696d2.json","version":1,"visibleFingerprint":"5b55d4ad175bd264"} -->
![Expected colony-PCR / diagnostic-digest gel](<data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHdpZHRoPSIzNjAiIGhlaWdodD0iMzAwIiB2aWV3Qm94PSIwIDAgMzYwIDMwMCI+PHJlY3Qgd2lkdGg9IjM2MCIgaGVpZ2h0PSIzMDAiIGZpbGw9IiMxMTEiLz48dGV4dCB4PSI1MS4wIiB5PSIxOCIgZmlsbD0iI2NjYyIgZm9udC1zaXplPSI5IiBmb250LWZhbWlseT0ibW9ub3NwYWNlIj4xIGtiPC90ZXh0Pjx0ZXh0IHg9IjUxLjAiIHk9IjI5IiBmaWxsPSIjY2NjIiBmb250LXNpemU9IjkiIGZvbnQtZmFtaWx5PSJtb25vc3BhY2UiPmxhZGRlcjwvdGV4dD48dGV4dCB4PSIxMjkuMCIgeT0iMTgiIGZpbGw9IiNjY2MiIGZvbnQtc2l6ZT0iOSIgZm9udC1mYW1pbHk9Im1vbm9zcGFjZSI+Y29sb255IDE8L3RleHQ+PHRleHQgeD0iMTI5LjAiIHk9IjI5IiBmaWxsPSIjY2NjIiBmb250LXNpemU9IjkiIGZvbnQtZmFtaWx5PSJtb25vc3BhY2UiPihjb3JyZWN0KTwvdGV4dD48dGV4dCB4PSIyMDcuMCIgeT0iMTgiIGZpbGw9IiNjY2MiIGZvbnQtc2l6ZT0iOSIgZm9udC1mYW1pbHk9Im1vbm9zcGFjZSI+Y29sb255IDI8L3RleHQ+PHRleHQgeD0iMjA3LjAiIHk9IjI5IiBmaWxsPSIjY2NjIiBmb250LXNpemU9IjkiIGZvbnQtZmFtaWx5PSJtb25vc3BhY2UiPihlbXB0eSk8L3RleHQ+PHRleHQgeD0iMjg1LjAiIHk9IjE4IiBmaWxsPSIjY2NjIiBmb250LXNpemU9IjkiIGZvbnQtZmFtaWx5PSJtb25vc3BhY2UiPmRpZ2VzdDwvdGV4dD48dGV4dCB4PSIyODUuMCIgeT0iMjkiIGZpbGw9IiNjY2MiIGZvbnQtc2l6ZT0iOSIgZm9udC1mYW1pbHk9Im1vbm9zcGFjZSI+Y3RybDwvdGV4dD48cmVjdCB4PSIyNiIgeT0iNzAiIHdpZHRoPSI0NiIgaGVpZ2h0PSIzIiBmaWxsPSIjN2ZkIiBvcGFjaXR5PSIwLjg1Ii8+PHRleHQgeD0iMCIgeT0iNzQiIGZpbGw9IiM3ZmQiIGZvbnQtc2l6ZT0iNyIgZm9udC1mYW1pbHk9Im1vbm9zcGFjZSI+MzAwMDwvdGV4dD48cmVjdCB4PSIyNiIgeT0iOTUiIHdpZHRoPSI0NiIgaGVpZ2h0PSIzIiBmaWxsPSIjN2ZkIiBvcGFjaXR5PSIwLjg1Ii8+PHRleHQgeD0iMCIgeT0iOTkiIGZpbGw9IiM3ZmQiIGZvbnQtc2l6ZT0iNyIgZm9udC1mYW1pbHk9Im1vbm9zcGFjZSI+MjAwMDwvdGV4dD48cmVjdCB4PSIyNiIgeT0iMTE4IiB3aWR0aD0iNDYiIGhlaWdodD0iMyIgZmlsbD0iIzdmZCIgb3BhY2l0eT0iMC44NSIvPjx0ZXh0IHg9IjAiIHk9IjEyMiIgZmlsbD0iIzdmZCIgZm9udC1zaXplPSI3IiBmb250LWZhbWlseT0ibW9ub3NwYWNlIj4xNTAwPC90ZXh0PjxyZWN0IHg9IjI2IiB5PSIxNTAiIHdpZHRoPSI0NiIgaGVpZ2h0PSIzIiBmaWxsPSIjN2ZkIiBvcGFjaXR5PSIwLjg1Ii8+PHRleHQgeD0iMCIgeT0iMTU0IiBmaWxsPSIjN2ZkIiBmb250LXNpemU9IjciIGZvbnQtZmFtaWx5PSJtb25vc3BhY2UiPjEwMDA8L3RleHQ+PHJlY3QgeD0iMjYiIHk9IjE4MCIgd2lkdGg9IjQ2IiBoZWlnaHQ9IjMiIGZpbGw9IiM3ZmQiIG9wYWNpdHk9IjAuODUiLz48dGV4dCB4PSIwIiB5PSIxODQiIGZpbGw9IiM3ZmQiIGZvbnQtc2l6ZT0iNyIgZm9udC1mYW1pbHk9Im1vbm9zcGFjZSI+NzAwPC90ZXh0PjxyZWN0IHg9IjI2IiB5PSIyMTAiIHdpZHRoPSI0NiIgaGVpZ2h0PSIzIiBmaWxsPSIjN2ZkIiBvcGFjaXR5PSIwLjg1Ii8+PHRleHQgeD0iMCIgeT0iMjE0IiBmaWxsPSIjN2ZkIiBmb250LXNpemU9IjciIGZvbnQtZmFtaWx5PSJtb25vc3BhY2UiPjUwMDwvdGV4dD48cmVjdCB4PSIyNiIgeT0iMjUwIiB3aWR0aD0iNDYiIGhlaWdodD0iMyIgZmlsbD0iIzdmZCIgb3BhY2l0eT0iMC44NSIvPjx0ZXh0IHg9IjAiIHk9IjI1NCIgZmlsbD0iIzdmZCIgZm9udC1zaXplPSI3IiBmb250LWZhbWlseT0ibW9ub3NwYWNlIj4zMDA8L3RleHQ+PHJlY3QgeD0iMTA0IiB5PSIxMzIiIHdpZHRoPSI0NiIgaGVpZ2h0PSI0IiBmaWxsPSIjZjg4Ii8+PHRleHQgeD0iMTA0IiB5PSIxMjgiIGZpbGw9IiNmODgiIGZvbnQtc2l6ZT0iNyIgZm9udC1mYW1pbHk9Im1vbm9zcGFjZSI+fjEuMyBrYjwvdGV4dD48cmVjdCB4PSIxODIiIHk9IjIyOCIgd2lkdGg9IjQ2IiBoZWlnaHQ9IjMiIGZpbGw9IiM4ODgiIG9wYWNpdHk9IjAuNiIvPjx0ZXh0IHg9IjE4MiIgeT0iMjI0IiBmaWxsPSIjODg4IiBmb250LXNpemU9IjciIGZvbnQtZmFtaWx5PSJtb25vc3BhY2UiPmVtcHR5PC90ZXh0PjxyZWN0IHg9IjI2MCIgeT0iODIiIHdpZHRoPSI0NiIgaGVpZ2h0PSI0IiBmaWxsPSIjOGNmIi8+PHJlY3QgeD0iMjYwIiB5PSIxNjAiIHdpZHRoPSI0NiIgaGVpZ2h0PSI0IiBmaWxsPSIjOGNmIi8+PHRleHQgeD0iMjYwIiB5PSI3OCIgZmlsbD0iIzhjZiIgZm9udC1zaXplPSI3IiBmb250LWZhbWlseT0ibW9ub3NwYWNlIj4yLjYga2I8L3RleHQ+PC9zdmc+>)
<!-- /dnaforge:block -->

<!-- dnaforge:block {"payload":".forge/blocks/148a693837591985.json","version":1,"visibleFingerprint":"4d41090b71e9ef12"} -->
## Verification & next level
<!-- /dnaforge:block -->

<!-- dnaforge:block {"payload":".forge/blocks/0804a7dce010b038.json","version":1,"visibleFingerprint":"2a2a54674131fe03"} -->
- [ ] Pick 4–8 white/red colonies; colony PCR → keep the ~1.3 kb positives.

- [ ] Miniprep positives; diagnostic digest to confirm the band pattern.

- [ ] Sanger-sequence across every fusion junction (M13-F / M13-R).

- [ ] Archive the verified Level 1 TU — it is itself a part for a Level 2 multigene assembly.
<!-- /dnaforge:block -->

<!-- dnaforge:block {"payload":".forge/blocks/e391aac151c80861.json","version":1,"visibleFingerprint":"9ffee9ee47dc0e64"} -->
This transcription unit can now be dropped into a Level 2 Golden Gate reaction with other Level 1 units to build a multigene construct — the same grammar, one tier up.
<!-- /dnaforge:block -->
