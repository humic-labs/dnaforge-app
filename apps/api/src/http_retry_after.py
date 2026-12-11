def numeric_retry_after_seconds(header: str | None) -> float | None:
    if not header:
        return None
    try:
        return float(header)
    except ValueError:
        return None


def nonnegative_retry_after_seconds(header: str | None) -> float | None:
    seconds = numeric_retry_after_seconds(header)
    return seconds if seconds is not None and seconds >= 0 else None
