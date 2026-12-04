# Three-colour reporter calibration and maturation correction

<!-- dnaforge:notebook {"codecVersion":1,"formatVersion":2,"id":"corpus-05-reporter-calibration","title":"Three-colour reporter calibration and maturation correction"} -->

<!-- dnaforge:block {"payload":".forge/blocks/c07467dca6f8bd17.json","version":1,"visibleFingerprint":"3f831b7dc33f9215"} -->
# Three-colour reporter calibration and maturation correction
<!-- /dnaforge:block -->

<!-- dnaforge:block {"payload":".forge/blocks/420a3346219021ce.json","version":1,"visibleFingerprint":"3cae2a0f2a0a8a0b"} -->
> Directive — Make the three reporters comparable, so a colour change is not mistaken for an expression change.
>
<!-- /dnaforge:block -->

<!-- dnaforge:block {"payload":".forge/blocks/daea5375927c63fe.json","version":1,"visibleFingerprint":"3ce05e769f7e0a01"} -->
## Problem
<!-- /dnaforge:block -->

<!-- dnaforge:block {"payload":".forge/blocks/a6107abd2b294f6e.json","version":1,"visibleFingerprint":"cf44c5b17b57a804"} -->
A three-input gate needs three readouts. [E1010m (mRFP)](<../../sequences/kits/moclo-cidar/E1010m_CD>), [E0040m (GFP)](<../../sequences/kits/moclo-cidar/E0040m_CD>) and [eBFP2](<../../sequences/kits/moclo-cidar/eBFP2_CD>) differ in maturation half-life, quantum yield and photostability, so equal protein does not give equal signal.
<!-- /dnaforge:block -->

<!-- dnaforge:block {"payload":".forge/blocks/51a1e63e2c8293ca.json","version":1,"visibleFingerprint":"1548defb684fbe4f"} -->
## Design
<!-- /dnaforge:block -->

<!-- dnaforge:block {"payload":".forge/blocks/0a01a75764817a3a.json","version":1,"visibleFingerprint":"3acd0f7a973c48ed"} -->
Each reporter is expressed from the identical context — [J23106](<../../sequences/kits/moclo-cidar/J23106_AB>) plus [B0034m](<../../sequences/kits/moclo-cidar/B0034m_BC>) plus [B0015](<../../sequences/kits/moclo-cidar/B0015_DE>) in [DVA_AE](<../../sequences/kits/moclo-cidar/DVA_AE>) — so the only variable is the CDS.
<!-- /dnaforge:block -->

<!-- dnaforge:block {"payload":".forge/blocks/16889a973320ec23.json","version":1,"visibleFingerprint":"9df5fc96cd5bc03a"} -->
## Result
<!-- /dnaforge:block -->

<!-- dnaforge:block {"payload":".forge/blocks/f391d5927d481399.json","version":1,"visibleFingerprint":"f97dd5436d123d5c"} -->
[eBFP2](<../../sequences/kits/moclo-cidar/eBFP2_CD>) reads 4.1-fold lower per unit protein than [E1010m (mRFP)](<../../sequences/kits/moclo-cidar/E1010m_CD>) at 30 minutes, converging to 1.6-fold by 90 minutes. That is maturation, not expression.
<!-- /dnaforge:block -->

<!-- dnaforge:block {"payload":".forge/blocks/2bf9fb499f75c196.json","version":1,"visibleFingerprint":"18c1da2438226909"} -->
Consequence: all kinetic comparisons use a single reporter. Cross-colour comparison is only made at steady state, after 120 minutes.
<!-- /dnaforge:block -->

<!-- dnaforge:block {"payload":".forge/blocks/4eddac078cd96738.json","version":1,"visibleFingerprint":"acfefefcdd6a2b4f"} -->
## What this rules out
<!-- /dnaforge:block -->

<!-- dnaforge:block {"payload":".forge/blocks/64301b4460d1599e.json","version":1,"visibleFingerprint":"a46f645da5273e1f"} -->
The apparent "slow arm" seen in early three-colour pilots is a maturation artefact and not a circuit property. Reported here so it is not rediscovered.
<!-- /dnaforge:block -->

<!-- dnaforge:block {"payload":".forge/blocks/72d9f5fd6865a746.json","version":1,"visibleFingerprint":"a8d1bf5286ea4d25"} -->
## Related entries
<!-- /dnaforge:block -->

<!-- dnaforge:block {"payload":".forge/blocks/29f501db9a83ccc7.json","version":1,"visibleFingerprint":"235017098e7bc6d3"} -->
- 04 — RBS ladder

- 06 — Terminator insulation and read-through between adjacent units
<!-- /dnaforge:block -->
