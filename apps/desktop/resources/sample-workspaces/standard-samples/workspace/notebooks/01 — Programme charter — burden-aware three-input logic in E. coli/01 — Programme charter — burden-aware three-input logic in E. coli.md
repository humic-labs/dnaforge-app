# Programme charter — burden-aware three-input logic in E. coli

<!-- dnaforge:notebook {"codecVersion":1,"formatVersion":2,"id":"corpus-01-programme-charter","title":"Programme charter — burden-aware three-input logic in E. coli"} -->

<!-- dnaforge:block {"payload":".forge/blocks/db8de7c3ea64c22e.json","version":1,"visibleFingerprint":"83a86cf679948868"} -->
# Programme charter — burden-aware three-input logic in E. coli
<!-- /dnaforge:block -->

<!-- dnaforge:block {"payload":".forge/blocks/6cb043a89845b297.json","version":1,"visibleFingerprint":"f851cf6da33a207e"} -->
> Directive — Fix the scientific question, the success criteria, and the stop conditions before any cloning.
>
<!-- /dnaforge:block -->

<!-- dnaforge:block {"payload":".forge/blocks/eae92a4cca4f5e6a.json","version":1,"visibleFingerprint":"223d8461d226a833"} -->
## Question
<!-- /dnaforge:block -->

<!-- dnaforge:block {"payload":".forge/blocks/ee4a2f01e19fe349.json","version":1,"visibleFingerprint":"4a3c873aa28353a4"} -->
Can a three-input transcriptional AND gate be operated in E. coli MG1655 across a full batch growth curve without the host burden collapsing its dynamic range?
<!-- /dnaforge:block -->

<!-- dnaforge:block {"payload":".forge/blocks/0bdd1ea5ea1b2e2c.json","version":1,"visibleFingerprint":"4031b4b4cde4e1cf"} -->
Two-input gates are routine. The failure mode we care about appears at three inputs, where the summed expression load competes with growth and the gate output becomes a function of physiology rather than of its inputs.
<!-- /dnaforge:block -->

<!-- dnaforge:block {"payload":".forge/blocks/e28f5530403bed72.json","version":1,"visibleFingerprint":"467da6f1c5f8527f"} -->
## Success criteria
<!-- /dnaforge:block -->

<!-- dnaforge:block {"payload":".forge/blocks/9aa0e56db06f8b20.json","version":1,"visibleFingerprint":"c27d6eccdfbdb46f"} -->
ON/OFF ratio at least 20-fold at mid-exponential phase for all eight input states.
<!-- /dnaforge:block -->

<!-- dnaforge:block {"payload":".forge/blocks/0f34968cb4d8be62.json","version":1,"visibleFingerprint":"25552c5b7b4cba6b"} -->
That ratio retains at least 60 percent of its mid-exponential value at the onset of stationary phase.
<!-- /dnaforge:block -->

<!-- dnaforge:block {"payload":".forge/blocks/14b545323bb758ef.json","version":1,"visibleFingerprint":"5dba7ecbffbea9c0"} -->
Specific growth rate of the fully induced state within 20 percent of the empty-vector control.
<!-- /dnaforge:block -->

<!-- dnaforge:block {"payload":".forge/blocks/8ba6cb026986c1e5.json","version":1,"visibleFingerprint":"c691593564a8bede"} -->
## Stop conditions
<!-- /dnaforge:block -->

<!-- dnaforge:block {"payload":".forge/blocks/793360494aa04319.json","version":1,"visibleFingerprint":"d09e305a5c8ad048"} -->
If the two-input precursor cannot clear 20-fold, the three-input build is not attempted. Adding an input cannot repair a gate that is already marginal.
<!-- /dnaforge:block -->

<!-- dnaforge:block {"payload":".forge/blocks/57af558bcd43e1e8.json","version":1,"visibleFingerprint":"220ca3aa281cd11f"} -->
If burden mitigation costs more than half the dynamic range, the architecture is rejected rather than tuned further.
<!-- /dnaforge:block -->

<!-- dnaforge:block {"payload":".forge/blocks/7a4eb2e619f4475e.json","version":1,"visibleFingerprint":"62b5ae8718f29ec7"} -->
## Reference material
<!-- /dnaforge:block -->

<!-- dnaforge:block {"payload":".forge/blocks/d828e544aa00d575.json","version":1,"visibleFingerprint":"8b71840d66a4b302"} -->
The part inventory is drawn from the CIDAR MoClo kit. Characterised composite controls: [pJ02B2Rm control](<../../sequences/kits/moclo-cidar/pJ02B2Rm_AE>) and [pJ02B2Gm control](<../../sequences/kits/moclo-cidar/pJ02B2Gm_AE>).
<!-- /dnaforge:block -->

<!-- dnaforge:block {"payload":".forge/blocks/d3f530a21e0a643e.json","version":1,"visibleFingerprint":"0806c22a3ce40bd8"} -->
Assembly backbone chemistry is validated against [ODC_0001](<../../sequences/kits/open-plasmids/ODC_0001>) as a sequencing control.
<!-- /dnaforge:block -->

<!-- dnaforge:block {"payload":".forge/blocks/72d9f5fd6865a746.json","version":1,"visibleFingerprint":"a8d1bf5286ea4d25"} -->
## Related entries
<!-- /dnaforge:block -->

<!-- dnaforge:block {"payload":".forge/blocks/b54a55155c2f89e8.json","version":1,"visibleFingerprint":"dfa5dbbd2e751c28"} -->
- 02 — Part inventory and incoming QC

- 09 — Two-input AND gate
<!-- /dnaforge:block -->
