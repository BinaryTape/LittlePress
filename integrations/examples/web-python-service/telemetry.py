"""A simulated production line that stands in for the Host's own telemetry source."""

from __future__ import annotations

from collections import deque
from collections.abc import Callable
from dataclasses import dataclass
from datetime import UTC, datetime
import math
import random
from typing import Any, Protocol

#: The line raises a warning above this temperature and clears it below the second one.
WARNING_AT_C = 80.0
CLEAR_AT_C = 78.0
#: How many recent events the card lists.
EVENTS_SHOWN = 5


class LiveSource(Protocol):
    def next_data(self, base: dict[str, Any]) -> dict[str, Any]:
        """Read the next values and return the card's data in the shape it was generated from.

        Called on a worker thread, one call at a time per stream, so it may block.
        """
        ...


@dataclass(frozen=True, slots=True)
class LineEvent:
    id: str
    title: str
    at: datetime
    severity: str


class SimulatedLine:
    """Readings for one filling line, as a PLC gateway, historian or MQTT feed would supply them.

    The temperature follows a slow cycle with a little noise, so at the default two-second
    interval it crosses the warning threshold about once a minute. A seed makes the sequence
    repeatable in tests.
    """

    def __init__(self, *, seed: int = 2, clock: Callable[[], datetime] | None = None) -> None:
        self._random = random.Random(seed)
        self._clock = clock or (lambda: datetime.now(UTC))
        self._tick = 0
        self._warning = False
        self._events: deque[LineEvent] = deque(maxlen=EVENTS_SHOWN)
        self.temperature_c = 71.4
        self.pressure_bar = 3.2
        self.throughput_per_min = 118
        self.oee_percent = 86.5
        self.read_at = self._clock().astimezone(UTC)
        self._record("Live updates started", "Info")

    def next_data(self, base: dict[str, Any]) -> dict[str, Any]:
        self._advance()
        return {
            **base,
            "status": "Warning" if self._warning else "Running",
            "status_tone": "warning" if self._warning else "positive",
            "summary": f"Last reading at {self.read_at:%H:%M:%S} UTC.",
            # Units sit in the labels and values keep fixed decimals, so a value's width, and
            # with it the size the renderer draws it at, stays the same from reading to reading.
            "metrics": [
                {"label": "Temperature (°C)", "value": f"{self.temperature_c:.1f}"},
                {"label": "Pressure (bar)", "value": f"{self.pressure_bar:.2f}"},
                {"label": "Throughput (per min)", "value": f"{self.throughput_per_min}"},
                {"label": "OEE (%)", "value": f"{self.oee_percent:.1f}"},
            ],
            "items": [
                {
                    "id": event.id,
                    "title": event.title,
                    "meta": f"{event.at:%H:%M:%S} · {event.severity}",
                }
                for event in reversed(self._events)
            ],
        }

    def _advance(self) -> None:
        self._tick += 1
        noise = self._random.uniform
        self.read_at = self._clock().astimezone(UTC)
        self.temperature_c = round(74.0 + 8.0 * math.sin(self._tick / 5) + noise(-0.4, 0.4), 1)
        self.pressure_bar = round(3.2 + noise(-0.08, 0.08), 2)
        if not self._warning and self.temperature_c > WARNING_AT_C:
            self._warning = True
            self._record(f"Temperature above {WARNING_AT_C:.0f} °C", "Warning")
        elif self._warning and self.temperature_c < CLEAR_AT_C:
            self._warning = False
            self._record(f"Temperature back below {CLEAR_AT_C:.0f} °C", "Info")
        # A hot line is slowed down, which shows up in throughput and then in OEE.
        self.throughput_per_min = (
            96 + self._random.randint(0, 6) if self._warning else 114 + self._random.randint(0, 8)
        )
        drift = noise(-0.6, -0.1) if self._warning else noise(-0.2, 0.3)
        self.oee_percent = round(min(92.0, max(78.0, self.oee_percent + drift)), 1)

    def _record(self, title: str, severity: str) -> None:
        self._events.append(LineEvent(f"evt_{self._tick:06d}", title, self.read_at, severity))


def open_live_source(device_id: str) -> LiveSource | None:
    """Find the telemetry for one device. This example knows a single simulated line."""
    return SimulatedLine() if device_id == "line-2" else None
