# Codon Table (fixture)

Deterministic-synthetic Markdown fixture that exercises the
CodeMirror Markdown grammar (headings, emphasis, lists, fenced code).

## Usage

```python
from example import translate

translate("ATGTTTTAA", {"ATG": "M", "TTT": "F", "TAA": "*"})
```

- Not lab-derived.
- Byte-stable.
- Safe to ship in `test-fixtures/`.
