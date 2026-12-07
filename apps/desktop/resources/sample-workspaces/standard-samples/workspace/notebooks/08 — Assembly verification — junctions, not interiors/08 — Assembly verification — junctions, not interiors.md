# Assembly verification — junctions, not interiors

<!-- dnaforge:notebook {"codecVersion":1,"formatVersion":2,"id":"corpus-08-assembly-verification","title":"Assembly verification — junctions, not interiors"} -->

<!-- dnaforge:block {"payload":".forge/blocks/b0c6facd80170c13.json","version":1,"visibleFingerprint":"a9b5d24664394bbd"} -->
# Assembly verification — junctions, not interiors
<!-- /dnaforge:block -->

<!-- dnaforge:block {"payload":".forge/blocks/2e0a2aa08f859ccd.json","version":1,"visibleFingerprint":"4765b6ad00df4104"} -->
> Directive — Verify the fusion sites specifically, because that is where Golden Gate fails and where colony PCR is blind.
>
<!-- /dnaforge:block -->

<!-- dnaforge:block {"payload":".forge/blocks/e158c9b5d412bec5.json","version":1,"visibleFingerprint":"989f2e4c6bcde374"} -->
## What colony PCR cannot see
<!-- /dnaforge:block -->

<!-- dnaforge:block {"payload":".forge/blocks/f7368aec460f6952.json","version":1,"visibleFingerprint":"7b138e1bae0768bf"} -->
A flanking-primer PCR gives a correctly sized band whenever the parts are present in the right order. It says nothing about whether each 4-base fusion scar is correct, and a single-base scar error shifts the downstream reading frame.
<!-- /dnaforge:block -->

<!-- dnaforge:block {"payload":".forge/blocks/d764a54714d7008b.json","version":1,"visibleFingerprint":"800613520f94027e"} -->
## Method
<!-- /dnaforge:block -->

<!-- dnaforge:block {"payload":".forge/blocks/ab470a69ba23a58b.json","version":1,"visibleFingerprint":"f7b92a221be9b5c2"} -->
Sanger across all four junctions of the entry-07 product, using primers that sit in the parts and read INTO the scars. Junction-spanning reads only; interior reads are not evidence.
<!-- /dnaforge:block -->

<!-- dnaforge:block {"payload":".forge/blocks/abf2955e37a7d89f.json","version":1,"visibleFingerprint":"5b541e60e7e8a92d"} -->
[ODC_0001 (run control)](<../../sequences/kits/open-plasmids/ODC_0001>) is included as a sequencing-run control to separate a bad read from a bad construct.
<!-- /dnaforge:block -->

<!-- dnaforge:block {"payload":".forge/blocks/16889a973320ec23.json","version":1,"visibleFingerprint":"9df5fc96cd5bc03a"} -->
## Result
<!-- /dnaforge:block -->

<!-- dnaforge:block {"payload":".forge/blocks/e3e969c61ec38840.json","version":1,"visibleFingerprint":"03fa998e6f2df02e"} -->
All four junctions exact. One clone carried a silent interior single-nucleotide difference in [E1010m (mRFP)](<../../sequences/kits/moclo-cidar/E1010m_CD>) relative to the reference, attributable to the part stock rather than to assembly, and it was retained as the working clone with the difference recorded.
<!-- /dnaforge:block -->

<!-- dnaforge:block {"payload":".forge/blocks/72d9f5fd6865a746.json","version":1,"visibleFingerprint":"a8d1bf5286ea4d25"} -->
## Related entries
<!-- /dnaforge:block -->

<!-- dnaforge:block {"payload":".forge/blocks/2373f61a6c7aaed7.json","version":1,"visibleFingerprint":"fb9f494e2ff2b6a7"} -->
- 07 — Single transcription unit assembly

- 09 — Two-input AND gate
<!-- /dnaforge:block -->
