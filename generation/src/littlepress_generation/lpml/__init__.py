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
from .pointers import (
    MISSING,
    PRIVATE_PREFIX,
    canonical_pointer,
    is_tool_array,
    named_tools,
    pointer_token,
    read_source,
    resolve_json_pointer,
    source_values,
)
from .projection import WidgetDataProjection, project_widget_data, refresh_widget_data
from .slips import (
    BINDING_ATTRIBUTES,
    BINDING_ONLY_ATTRIBUTES,
    Row,
    list_row,
    read_bare_pointers,
    read_lpml_slips,
    read_misspelt_path,
    read_misspelt_paths,
)
from .normalize import LayoutAdjustment, normalize_authoring_document
from .surface import FoundationCompileError, compile_surface_ir

__all__ = [
    "BINDING_ATTRIBUTES",
    "BINDING_ONLY_ATTRIBUTES",
    "LIST_ROW_TAP_CAPABILITY",
    "WINDOWED_CHART_KINDS",
    "WIDGET_LPML_FORMAT",
    "MISSING",
    "PRIVATE_PREFIX",
    "canonical_pointer",
    "is_tool_array",
    "named_tools",
    "pointer_token",
    "source_values",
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
    "Row",
    "list_row",
    "read_bare_pointers",
    "read_lpml_slips",
    "read_misspelt_path",
    "read_misspelt_paths",
    "widget_lpml_spec",
    "windowed_chart_rows",
]
