"""What a server log may say about a failure no rule explains."""

from __future__ import annotations

import traceback


def failure_trace(exc: BaseException) -> str:
    """Where a failure happened: each exception's type and frames, and no message.

    An exception's message, and the messages of its group children or chained exceptions,
    can quote request data. A server log must not hold business values or an error message's
    original text (on-premises deployment, §8). The frames are file, line and function; the
    code on that line is left out too. The result is a single line, parts joined by " | ".
    """
    lines: list[str] = []
    seen: set[int] = set()
    pending: list[tuple[str, BaseException]] = [("", exc)]
    while pending:
        prefix, current = pending.pop()
        if id(current) in seen:
            continue
        seen.add(id(current))
        lines.append(f"{prefix}{type(current).__module__}.{type(current).__qualname__}")
        lines.extend(f"{frame.filename}:{frame.lineno} in {frame.name}"
                     for frame in traceback.extract_tb(current.__traceback__))
        if isinstance(current, BaseExceptionGroup):
            pending.extend(("group child ", child) for child in reversed(current.exceptions))
        chained = current.__cause__ or (
            None if current.__suppress_context__ else current.__context__
        )
        if chained is not None:
            pending.append(("raised from ", chained))
    # One line, so a log collector that splits on newlines keeps the whole trace with the
    # message that names the run or request.
    return " | ".join(lines)


__all__ = ["failure_trace"]
