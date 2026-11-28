"""Deterministic compiler runtime for format-neutral Foundation IR."""

from .calculation import (
    CalculationRuntimeError,
    LOCAL_CALCULATION_CAPABILITY,
    evaluate_calculation_call,
)
from .frontend import AuthoringFrontend, AuthoringLimits, AuthoringParseError
from .parser import WIDGET_LPML_FORMAT, WidgetLpmlFrontend, widget_lpml_spec
from .authoring import (
    LIST_ROW_TAP_CAPABILITY,
    WINDOWED_CHART_KINDS,
    AuthoringCompileError,
    ChartProblem,
    chart_problem_message,
    chart_problems,
    chart_window,
    compile_widget_components,
    windowed_chart_rows,
)
from .pointers import MISSING, resolve_json_pointer, canonical_pointer, is_tool_array, read_source
from .projection import WidgetDataProjection, project_widget_data, refresh_widget_data
from .slips import read_bare_pointers, read_lpml_slips
from .normalize import LayoutAdjustment, normalize_authoring_document
from .surface import FoundationCompileError, compile_surface_ir

__all__ = [
    "LIST_ROW_TAP_CAPABILITY",
    "WINDOWED_CHART_KINDS",
    "WIDGET_LPML_FORMAT",
    "MISSING",
    "canonical_pointer",
    "is_tool_array",
    "WidgetDataProjection",
    "project_widget_data",
    "read_source",
    "refresh_widget_data",
    "resolve_json_pointer",
    "AuthoringCompileError",
    "AuthoringFrontend",
    "CalculationRuntimeError",
    "AuthoringLimits",
    "AuthoringParseError",
    "ChartProblem",
    "FoundationCompileError",
    "LayoutAdjustment",
    "LOCAL_CALCULATION_CAPABILITY",
    "WidgetLpmlFrontend",
    "chart_problem_message",
    "chart_problems",
    "chart_window",
    "compile_widget_components",
    "compile_surface_ir",
    "evaluate_calculation_call",
    "normalize_authoring_document",
    "read_bare_pointers",
    "read_lpml_slips",
    "widget_lpml_spec",
    "windowed_chart_rows",
]
