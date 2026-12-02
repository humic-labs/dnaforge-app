from __future__ import annotations


class VariantQueryError(Exception):
    pass


class VariantSourceNotFoundError(VariantQueryError):
    pass


class VariantIndexError(VariantQueryError):
    pass


class VariantAssemblyMismatchError(VariantQueryError):
    pass


class VariantSourceGenerationChangedError(VariantQueryError):
    pass
