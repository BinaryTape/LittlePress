"""Safe parser for the small Widget LPML authoring format."""

from __future__ import annotations

import re
import xml.etree.ElementTree as ET

from littlepress_contracts.contracts import (
    HOST_COMPONENT_PROP_NAME_PATTERN,
    AuthoringDocument,
    AuthoringFormat,
    AuthoringNode,
)

from .frontend import AuthoringLimits, AuthoringParseError
from .slips import (
    BINDING_ATTRIBUTES,
    BINDING_ONLY_ATTRIBUTES,
    TEXT_CONTENT_ATTRIBUTE,
    TONE_ALIASES,
    read_binding_slip,
    read_text_content,
    read_tone_alias,
)


WIDGET_LPML_FORMAT = AuthoringFormat(id="littlepress.widget-lpml", version="0.1")

# A <ui-host> names one of the request's declared Host components. Besides these fixed
# attributes, each attribute whose name matches HOST_COMPONENT_PROP_NAME_PATTERN is one of the
# component's props; the compiler checks it against the declaration.
_HOST_TAG = "ui-host"
_HOST_FIXED_ATTRIBUTES = frozenset({"name", "action", "a11y-label"})

_ATTRIBUTES: dict[str, frozenset[str]] = {
    _HOST_TAG: _HOST_FIXED_ATTRIBUTES,
    "ui-surface": frozenset({"recipe", "state"}),
    "ui-compute": frozenset({"name", "function", "value", "left", "right", "minor", "currency"}),
    "ui-column": frozenset({"gap", "align", "justify", "wrap"}),
    "ui-row": frozenset({"gap", "align", "justify", "wrap"}),
    "ui-card": frozenset({"tone", "padding"}),
    "ui-grid": frozenset({"columns", "gap", "min-item-width"}),
    "ui-title": frozenset({"value", "role"}),
    "ui-text": frozenset({"value"}),
    "ui-caption": frozenset({"value"}),
    "ui-kicker": frozenset({"value", "tone"}),
    "ui-icon": frozenset({"name", "label", "decorative", "size", "tone"}),
    "ui-meta": frozenset({"value", "icon"}),
    "ui-chip": frozenset({"label", "tone", "icon"}),
    "ui-image": frozenset({"source", "alt", "caption", "ratio"}),
    "ui-stat": frozenset({"value", "label", "unit"}),
    "ui-progress": frozenset({"value", "total", "label", "variant"}),
    "ui-metric-group": frozenset({"source", "heading", "caption"}),
    "ui-result-list": frozenset(
        {"source", "id-path", "title-path", "meta-path", "icon-path", "action"}
    ),
    "ui-list": frozenset({"source", "gap", "action"}),
    "ui-timeline": frozenset({"source", "title-path", "detail-path", "state-path"}),
    "ui-chart": frozenset(
        {
            "source",
            "kind",
            "title",
            "caption",
            "summary",
            "unit",
            "variant",
            "orientation",
            "label-path",
            "series-paths",
            "series-labels",
            "window",
        }
    ),
    "ui-comparison": frozenset({"rows", "columns", "caption"}),
    "ui-divider": frozenset({"emphasis"}),
    "ui-input": frozenset(
        {
            "field-id",
            "value",
            "input",
            "validation",
            "required",
            "label",
            "placeholder",
            "hint",
            "error",
            "icon",
            "min",
            "max",
            "step",
            "disabled",
        }
    ),
    "ui-button": frozenset({"label", "action", "intent", "leading-icon", "trailing-icon"}),
    "ui-textarea": frozenset({"field-id", "value", "validation", "required", "label", "placeholder", "hint", "error", "icon", "rows", "disabled"}),
    "ui-select": frozenset({"field-id", "value", "label", "options", "placeholder", "required", "disabled"}),
    "ui-checkbox": frozenset({"field-id", "value", "label", "required", "disabled"}),
    "ui-radio-group": frozenset({"field-id", "value", "label", "options", "required", "disabled"}),
    "ui-checkbox-group": frozenset({"field-id", "value", "label", "options", "required", "disabled"}),
    "ui-slider": frozenset({"field-id", "value", "label", "min", "max", "step", "disabled"}),
    "ui-form": frozenset({"action", "submit-label", "title", "disabled"}),
    "ui-tabs": frozenset({"initial-index"}),
    "ui-tab": frozenset({"label"}),
}

_FORBIDDEN_XML = re.compile(r"<\s*!\s*(?:doctype|entity)|<\s*\?", re.IGNORECASE)



def widget_lpml_spec() -> dict[str, object]:
    """Return the frontend vocabulary exported to other language implementations."""

    limits = AuthoringLimits()
    return {
        "format": WIDGET_LPML_FORMAT.model_dump(mode="json"),
        "rootTag": "ui-surface",
        "limits": {
            "maxBytes": limits.max_bytes,
            "maxNodes": limits.max_nodes,
            "maxDepth": limits.max_depth,
            "maxAttributesPerNode": limits.max_attributes_per_node,
        },
        "attributes": {
            tag: sorted(allowed_attributes)
            for tag, allowed_attributes in sorted(_ATTRIBUTES.items())
        },
        "textContent": dict(sorted(TEXT_CONTENT_ATTRIBUTE.items())),
        "bindingAttributes": {
            tag: sorted(attributes) for tag, attributes in sorted(BINDING_ATTRIBUTES.items())
        },
        "bindingOnlyAttributes": {
            tag: sorted(attributes) for tag, attributes in sorted(BINDING_ONLY_ATTRIBUTES.items())
        },
        "toneAliases": dict(sorted(TONE_ALIASES.items())),
        "openAttributes": {_HOST_TAG: HOST_COMPONENT_PROP_NAME_PATTERN},
    }


class WidgetLpmlFrontend:
    def __init__(self, limits: AuthoringLimits | None = None) -> None:
        self._limits = limits or AuthoringLimits()

    @property
    def format(self) -> AuthoringFormat:
        return WIDGET_LPML_FORMAT.model_copy()

    def parse(self, source: str) -> AuthoringDocument:
        try:
            encoded_length = len(source.encode("utf-8"))
        except UnicodeEncodeError as exc:
            # Model output can contain lone surrogates, which are not encodable.
            raise AuthoringParseError(
                "malformed_authoring",
                "Widget LPML contains characters that are not valid Unicode.",
            ) from exc
        if self._limits.max_bytes is not None and encoded_length > self._limits.max_bytes:
            raise AuthoringParseError("input_too_large", "Widget LPML exceeds the byte limit.")
        if _FORBIDDEN_XML.search(source):
            raise AuthoringParseError(
                "forbidden_xml_construct",
                "Widget LPML does not allow declarations, DTDs, entities, or processing instructions.",
            )
        try:
            root = ET.fromstring(source.strip())
        except ET.ParseError as exc:
            raise AuthoringParseError(
                "malformed_authoring", f"Malformed Widget LPML: {exc}"
            ) from exc
        if root.tag != "ui-surface":
            raise AuthoringParseError("invalid_root", "Widget LPML needs one ui-surface root.")

        count = 0

        def visit(element: ET.Element, depth: int, parent: str | None = None, form_depth: int = 0) -> AuthoringNode:
            nonlocal count
            count += 1
            if self._limits.max_nodes is not None and count > self._limits.max_nodes:
                raise AuthoringParseError("node_limit", "Widget LPML exceeds the node limit.")
            if depth > self._limits.max_depth:
                raise AuthoringParseError("depth_limit", "Widget LPML exceeds the nesting limit.")
            if not isinstance(element.tag, str) or element.tag not in _ATTRIBUTES:
                raise AuthoringParseError(
                    "unknown_tag", f"Unsupported Widget LPML tag <{element.tag}>."
                )
            # A Host prop named like a catalog attribute (``tone``) is the Host's own value,
            # so no catalog alias applies to it.
            attributes = {
                name: read_binding_slip(value)
                if element.tag == _HOST_TAG
                else read_tone_alias(name, read_binding_slip(value))
                for name, value in element.attrib.items()
            }
            text = read_text_content(element.text or "")
            if text:
                target = TEXT_CONTENT_ATTRIBUTE.get(element.tag)
                if target is None or len(element):
                    raise AuthoringParseError(
                        "free_text",
                        f"<{element.tag}> cannot carry free text; use typed attributes and bindings.",
                    )
                if target in attributes:
                    raise AuthoringParseError(
                        "free_text",
                        f"<{element.tag}> has both a {target} attribute and text inside it; "
                        f"keep only the {target} attribute.",
                    )
                attributes[target] = text
            if element.tail and element.tail.strip():
                raise AuthoringParseError("free_text", f"Unexpected text after <{element.tag}>.")
            if len(element.attrib) > self._limits.max_attributes_per_node:
                raise AuthoringParseError(
                    "attribute_limit", f"<{element.tag}> exceeds the attribute limit."
                )
            unknown = sorted(
                name
                for name in set(element.attrib) - _ATTRIBUTES[element.tag]
                if element.tag != _HOST_TAG
                or not re.fullmatch(HOST_COMPONENT_PROP_NAME_PATTERN, name)
            )
            if unknown:
                raise AuthoringParseError(
                    "unknown_attribute",
                    f"<{element.tag}> has unsupported attributes: {', '.join(unknown)}.",
                )
            if element.tag == "ui-tab" and parent != "ui-tabs":
                raise AuthoringParseError("invalid_child", "ui-tab requires a ui-tabs parent.")
            if element.tag == "ui-compute" and parent != "ui-surface":
                raise AuthoringParseError(
                    "invalid_child", "ui-compute must be a direct child of ui-surface."
                )
            if parent == "ui-tabs" and element.tag != "ui-tab":
                raise AuthoringParseError("invalid_child", "ui-tabs accepts only ui-tab children.")
            if element.tag == "ui-form" and form_depth:
                raise AuthoringParseError("nested_form", "Forms cannot be nested.")
            containers = {"ui-surface", "ui-column", "ui-row", "ui-card", "ui-grid", "ui-form", "ui-tabs", "ui-tab", "ui-list"}
            if element.tag not in containers and len(element):
                raise AuthoringParseError("invalid_child", f"{element.tag} cannot contain children.")
            if element.tag == "ui-tabs" and not 1 <= len(element) <= 12:
                raise AuthoringParseError("invalid_child", "Tabs require 1 to 12 panels.")
            return AuthoringNode(
                tag=element.tag,
                attributes=attributes,
                children=[visit(child, depth + 1, element.tag, form_depth + (element.tag == "ui-form")) for child in element],
            )

        return AuthoringDocument(format=self.format, root=visit(root, 1))


__all__ = ["WIDGET_LPML_FORMAT", "WidgetLpmlFrontend", "widget_lpml_spec"]
