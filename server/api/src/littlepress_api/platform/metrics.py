"""Optional Prometheus metrics: a small in-process registry and the `/metrics` route.

Off unless `LITTLEPRESS_METRICS_ENABLED` is set; when off the route is not mounted. The route
(`metrics_routes.py`) is private (not in the published contract) and sits behind the shared token like
`/internal/diagnostics`.

Privacy: the registry only ever receives label values the caller has already clamped to a
closed set (`clamp`). No request, answer, prompt, model output, run id or tenant value is
a label or a sample. Each metric also holds at most `MAX_SERIES` label combinations; further
combinations are dropped and counted in `littlepress_metrics_dropped_series_total`.
"""

from __future__ import annotations

import math
from collections.abc import Iterable, Sequence
from threading import Lock
from typing import Any, get_args

from littlepress_contracts.contracts import GenerationError

MAX_SERIES = 256
OTHER = "other"
LATENCY_BUCKETS: tuple[float, ...] = (0.1, 0.25, 0.5, 1, 2.5, 5, 10, 20, 40, 80, 160, 320)
CONTENT_TYPE = "text/plain; version=0.0.4; charset=utf-8"
#: The contract's `GenerationErrorCode`, read from `GenerationError.code`, so a code added
#: there is counted by name.
ERROR_CODES = frozenset(get_args(GenerationError.model_fields["code"].annotation))
#: The `code` values of `diagnostics` notes: the LP-MDX compiler's reasons (in the Rust answer
#: core) and the math typesetter's. Generation exports no public list of them, so
#: `tests/test_metrics.py` compares this set to those tables and fails when they drift; until it
#: is updated a new code counts as `other`.
ANSWER_DIAGNOSTIC_CODES = frozenset(
    {
        "unknown_tag",
        "invalid_attribute",
        "expression_attribute",
        "ignored_attribute",
        "unclosed_tag",
        "misnested_tag",
        "stray_close_tag",
        "truncated_tag",
        "misplaced_tag",
        "undeclared_action",
        "invalid_payload",
        "unsafe_image",
        "image_source_not_allowed",
        "too_large",
        "invalid_table_span",
        "unsupported_syntax",
        "invalid_path",
        "undeclared_path",
        "conflicting_path",
        "unsafe_link",
        "tap_not_allowed",
        "invalid_chart_data",
        "export_not_allowed",
        "invalid_download_data",
        "invalid_map_data",
        "invalid_file_list_data",
        "invalid_follow_up",
        "follow_up_limit",
        "invalid_video_data",
        "script_invalid",
        "script_timeout",
        "script_unavailable",
        "script_limit",
        "unknown_source",
        "unknown_entity",
        "math_invalid",
        "math_limit",
        "math_unsupported",
        "math_timeout",
        "math_unavailable",
    }
)


def clamp(value: object, allowed: Iterable[str]) -> str:
    """The value when it is in the closed set, else `other`."""
    return value if isinstance(value, str) and value in set(allowed) else OTHER


def _escape(value: str) -> str:
    return value.replace("\\", "\\\\").replace("\n", "\\n").replace('"', '\\"')


def _number(value: float) -> str:
    if math.isinf(value):
        return "+Inf" if value > 0 else "-Inf"
    return repr(int(value)) if float(value).is_integer() else repr(float(value))


def _labels(names: Sequence[str], values: Sequence[str], extra: str = "") -> str:
    pairs = [f'{name}="{_escape(value)}"' for name, value in zip(names, values, strict=True)]
    if extra:
        pairs.append(extra)
    return "{" + ",".join(pairs) + "}" if pairs else ""


class _Metric:
    kind = ""

    def __init__(self, name: str, help_text: str, labels: Sequence[str], registry: Registry):
        self.name = name
        self.help = help_text
        self.label_names = tuple(labels)
        self._registry = registry

    def _admit(self, series: dict[tuple[str, ...], Any], key: tuple[str, ...]) -> bool:
        if key in series:
            return True
        if len(series) >= MAX_SERIES:
            self._registry._dropped += 1
            return False
        return True


class Counter(_Metric):
    kind = "counter"

    def __init__(self, *args: object) -> None:
        super().__init__(*args)  # type: ignore[arg-type]
        self._series: dict[tuple[str, ...], float] = {}

    def inc(self, *label_values: str, amount: float = 1.0) -> None:
        if amount < 0 or len(label_values) != len(self.label_names):
            raise ValueError("A counter only goes up and takes one value per label.")
        with self._registry._lock:
            if self._admit(self._series, label_values):
                self._series[label_values] = self._series.get(label_values, 0.0) + amount

    def _render(self) -> list[str]:
        return [
            f"{self.name}{_labels(self.label_names, key)} {_number(value)}"
            for key, value in sorted(self._series.items())
        ]


class Histogram(_Metric):
    kind = "histogram"

    def __init__(self, name: str, help_text: str, labels: Sequence[str], registry: Registry,
                 buckets: Sequence[float]) -> None:
        super().__init__(name, help_text, labels, registry)
        self.buckets = tuple(sorted(buckets))
        # key -> ([cumulative-free bucket counts..., +Inf], sum)
        self._series: dict[tuple[str, ...], tuple[list[int], list[float]]] = {}

    def observe(self, *label_values: str, value: float) -> None:
        if len(label_values) != len(self.label_names) or not math.isfinite(value) or value < 0:
            raise ValueError("A histogram takes one value per label and a finite, non-negative sample.")
        with self._registry._lock:
            if not self._admit(self._series, label_values):
                return
            counts, total = self._series.setdefault(
                label_values, ([0] * (len(self.buckets) + 1), [0.0])
            )
            for index, bound in enumerate(self.buckets):
                if value <= bound:
                    counts[index] += 1
                    break
            else:
                counts[-1] += 1
            total[0] += value

    def _render(self) -> list[str]:
        lines: list[str] = []
        for key, (counts, total) in sorted(self._series.items()):
            running = 0
            for bound, count in zip((*self.buckets, math.inf), counts, strict=True):
                running += count
                le = f'le="{_number(bound)}"'
                lines.append(f"{self.name}_bucket{_labels(self.label_names, key, le)} {running}")
            lines.append(f"{self.name}_sum{_labels(self.label_names, key)} {_number(total[0])}")
            lines.append(f"{self.name}_count{_labels(self.label_names, key)} {running}")
        return lines


class Registry:
    """Counters and histograms behind one lock; safe from worker threads."""

    def __init__(self) -> None:
        self._lock = Lock()
        self._metrics: dict[str, Counter | Histogram] = {}
        self._dropped = 0

    def counter(self, name: str, help_text: str, labels: Sequence[str] = ()) -> Counter:
        metric = Counter(name, help_text, labels, self)
        self._metrics[name] = metric
        return metric

    def histogram(self, name: str, help_text: str, labels: Sequence[str] = (),
                  buckets: Sequence[float] = LATENCY_BUCKETS) -> Histogram:
        metric = Histogram(name, help_text, labels, self, buckets)
        self._metrics[name] = metric
        return metric

    def render(self) -> str:
        """The Prometheus text exposition format, version 0.0.4."""
        out: list[str] = []
        with self._lock:
            for metric in self._metrics.values():
                out.append(f"# HELP {metric.name} {metric.help.replace(chr(10), ' ')}")
                out.append(f"# TYPE {metric.name} {metric.kind}")
                out.extend(metric._render())
            out.append("# HELP littlepress_metrics_dropped_series_total "
                       "Samples dropped because a metric reached its label-combination cap.")
            out.append("# TYPE littlepress_metrics_dropped_series_total counter")
            out.append(f"littlepress_metrics_dropped_series_total {self._dropped}")
        return "\n".join(out) + "\n"


class ServerMetrics:
    """The metrics this server derives from what it already observes."""

    #: Bound on distinct model ids kept as labels over the process lifetime (rebinds add ids).
    MAX_MODELS = 32

    def __init__(self, models: Iterable[str] = ()) -> None:
        self.registry = Registry()
        #: Model ids from the deployment's own settings, plus `offline`; anything else is `other`.
        #: `add_models` extends it when `rebind_endpoint` swaps the live models.
        self.models: set[str] = {"offline"}
        self.add_models(models)
        r = self.registry
        self.runs = r.counter(
            "littlepress_generation_runs_total",
            "Finished generation runs.", ("product", "model", "outcome"))
        self.errors = r.counter(
            "littlepress_generation_errors_total",
            "Failed generation runs by error code.", ("product", "code"))
        self.first_output = r.histogram(
            "littlepress_generation_first_output_seconds",
            "Seconds from run acceptance to its first progress or surface event (not `started`).",
            ("product", "model"))
        self.duration = r.histogram(
            "littlepress_generation_duration_seconds",
            "Seconds from run acceptance to its end.", ("product", "model", "outcome"))
        self.extra_calls_runs = r.counter(
            "littlepress_generation_runs_with_extra_model_calls_total",
            "Finished runs that sent more than one model call (a repair or a retry).",
            ("product", "model"))
        self.extra_calls = r.counter(
            "littlepress_generation_extra_model_calls_total",
            "Model calls beyond the first, summed over finished runs.", ("product", "model"))
        self.tokens = r.counter(
            "littlepress_generation_tokens_total",
            "Provider tokens reported by finished runs.", ("product", "model", "direction"))
        self.answer_compiles = r.counter(
            "littlepress_answer_compiles_total",
            "Completed answer compilations (`done=true`).", ("format",))
        self.answer_diagnostics = r.counter(
            "littlepress_answer_diagnostics_total",
            "Entries of `diagnostics` in compiled answers, by code.", ("code",))

    def add_models(self, models: Iterable[str]) -> None:
        for model in models:
            if len(self.models) < self.MAX_MODELS:
                self.models.add(model)

    def model_label(self, model: str | None) -> str:
        return clamp(model, self.models)


__all__ = ["Counter", "Histogram", "Registry", "ServerMetrics", "clamp", "ERROR_CODES", "ANSWER_DIAGNOSTIC_CODES"]
