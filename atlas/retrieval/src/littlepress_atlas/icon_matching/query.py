from __future__ import annotations

from collections import defaultdict
from hashlib import sha256
import json
import re
from typing import Any

from .models import IconMatchRequest, IconQuery, IconQueryTerm, IconUsageRole


_CAMEL_BOUNDARY = re.compile(r"(?<=[a-z0-9])(?=[A-Z])")
_EMAIL = re.compile(r"\b[^\s@]+@[^\s@]+\.[^\s@]+\b")
_PHONE = re.compile(r"(?<!\w)(?:\+?\d[\s().-]*){7,16}(?!\w)")
_OPAQUE = re.compile(r"\b(?:[a-f0-9]{8}-){1,4}[a-f0-9]{8,12}\b|\b[a-z0-9_-]{24,}\b", re.I)
_SECRET = re.compile(
    r"\b(?:bearer\s+\S+|(?:api[_ -]?key|token|password|secret)\s*[:=]\s*\S+|sk-[a-z0-9_-]+)",
    re.I,
)
_ADDRESS = re.compile(
    r"\b\d{1,6}\s+[\w.'-]+(?:\s+[\w.'-]+){0,4}\s+"
    r"(?:street|st|road|rd|avenue|ave|lane|ln|drive|dr|boulevard|blvd)\b",
    re.I,
)
_EN_TOKEN = re.compile(r"[a-z][a-z0-9]*", re.I)
_CJK = re.compile(r"[\u3400-\u9fff]+")

_STOP_WORDS = frozenset(
    {
        "a",
        "about",
        "after",
        "an",
        "and",
        "are",
        "as",
        "at",
        "available",
        "be",
        "before",
        "by",
        "cancel",
        "choose",
        "close",
        "complete",
        "control",
        "continue",
        "could",
        "current",
        "down",
        "for",
        "form",
        "from",
        "full",
        "done",
        "edit",
        "error",
        "export",
        "in",
        "inactive",
        "is",
        "it",
        "me",
        "my",
        "no",
        "not",
        "of",
        "off",
        "on",
        "one",
        "open",
        "or",
        "lookup",
        "search",
        "select",
        "show",
        "submit",
        "success",
        "status",
        "state",
        "label",
        "category",
        "kind",
        "type",
        "that",
        "the",
        "this",
        "to",
        "with",
        "without",
        "you",
        "your",
        "id",
        "uuid",
        "identifier",
        "result",
        "data",
        "caption",
        "cell",
        "cells",
        "column",
        "columns",
        "description",
        "disclosure",
        "domain",
        "eyebrow",
        "heading",
        "high",
        "how",
        "input",
        "into",
        "item",
        "items",
        "keep",
        "keeping",
        "known",
        "list",
        "low",
        "make",
        "metrics",
        "option",
        "options",
        "out",
        "over",
        "pick",
        "product",
        "required",
        "row",
        "rows",
        "second",
        "should",
        "step",
        "summary",
        "than",
        "then",
        "title",
        "track",
        "three",
        "turn",
        "two",
        "under",
        "unavailable",
        "up",
        "view",
        "warning",
        "what",
        "when",
        "where",
        "which",
        "while",
        "who",
        "would",
    }
)

_EN_NORMALIZATION = {
    "appointments": "appointment",
    "booked": "booking",
    "bookings": "booking",
    "canceled": "cancel",
    "cancelled": "cancel",
    "cancelling": "cancel",
    "cards": "card",
    "clinics": "clinic",
    "completed": "complete",
    "completes": "complete",
    "delivered": "delivery",
    "deliveries": "delivery",
    "editing": "edit",
    "flights": "flight",
    "hotels": "hotel",
    "medications": "medication",
    "packages": "package",
    "payments": "payment",
    "opened": "open",
    "offs": "off",
    "reservations": "reservation",
    "restaurants": "restaurant",
    "shipments": "shipment",
    "selected": "select",
    "selecting": "select",
    "submitted": "submit",
    "submitting": "submit",
    "tracked": "track",
    "tracking": "track",
    "trains": "train",
}

_ZH_CONCEPTS: dict[str, tuple[str, ...]] = {
    "预订": ("booking", "reservation"),
    "订座": ("restaurant", "reservation"),
    "餐厅": ("restaurant", "dining"),
    "餐食": ("food", "meal"),
    "菜单": ("menu", "restaurant"),
    "航班": ("flight",),
    "登机": ("boarding", "departure"),
    "起飞": ("takeoff", "departure"),
    "到达": ("arrival",),
    "机场": ("airport", "flight"),
    "酒店": ("hotel", "accommodation"),
    "住宿": ("hotel", "stay"),
    "医疗": ("medical", "healthcare"),
    "医生": ("doctor", "clinical"),
    "医院": ("hospital",),
    "诊所": ("clinic",),
    "药物": ("medicine", "medication"),
    "处方": ("prescription", "medicine"),
    "疫苗": ("vaccine", "vaccination"),
    "心率": ("heart", "vitals"),
    "体温": ("temperature", "vitals"),
    "急救": ("emergency", "ambulance"),
    "包裹": ("package", "parcel"),
    "快递": ("package", "delivery"),
    "物流": ("logistics", "shipment"),
    "配送": ("delivery", "route"),
    "仓库": ("warehouse", "depot"),
    "中转站": ("warehouse", "hub"),
    "支付": ("payment",),
    "账单": ("billing", "invoice"),
    "发票": ("invoice", "receipt"),
    "价格": ("price", "cost"),
    "营收": ("revenue", "growth"),
    "收入": ("revenue",),
    "趋势": ("trend", "time", "series"),
    "增长": ("growth", "increase"),
    "会议": ("meeting", "calendar"),
    "预约": ("appointment", "schedule"),
    "日程": ("calendar", "schedule"),
    "天气": ("weather",),
    "下雨": ("rain", "weather"),
    "温度": ("temperature",),
    "地图": ("map",),
    "位置": ("location",),
    "路线": ("route", "navigation"),
    "停车": ("parking",),
    "火车": ("train", "rail"),
    "公交": ("bus", "transport"),
    "云服务": ("cloud", "hosting"),
    "数据库": ("database", "storage"),
    "故障": ("incident", "alert"),
    "事故": ("incident", "emergency"),
    "告警": ("alert", "incident"),
    "健身": ("fitness", "workout"),
}

_SEMANTIC_VALUE_KEYS = frozenset({"label", "status", "category"})
_NEVER_VALUE_KEYS = frozenset(
    {"address", "email", "phone", "telephone", "token", "secret", "password", "api_key"}
)


def _redact(text: str) -> str:
    value = _SECRET.sub(" secret ", text)
    value = _EMAIL.sub(" email ", value)
    value = _PHONE.sub(" phone ", value)
    value = _ADDRESS.sub(" address ", value)
    return _OPAQUE.sub(" identifier ", value)


def normalized_tokens(text: str) -> tuple[str, ...]:
    redacted = _redact(text[:500])
    separated = _CAMEL_BOUNDARY.sub(" ", redacted).replace(".", " ")
    separated = separated.replace("_", " ").replace("-", " ").casefold()
    tokens: list[str] = []
    for token in _EN_TOKEN.findall(separated):
        normalized = _EN_NORMALIZATION.get(token, token)
        if normalized not in _STOP_WORDS and len(normalized) > 1:
            tokens.append(normalized)
    if _CJK.search(separated):
        for phrase, concepts in _ZH_CONCEPTS.items():
            if phrase in separated:
                tokens.append(phrase)
                tokens.extend(concepts)
    return tuple(dict.fromkeys(tokens))


def _semantic_phrase(text: str) -> str:
    # Keep source phrase order for the semantic encoder, but strip generic UI
    # words and action/status boilerplate before they can dominate a tiny local
    # model (for example, "high risk" must not retrieve signal-high).
    return " ".join(normalized_tokens(text))


def _role_for_path(path: tuple[str, ...]) -> IconUsageRole | None:
    lowered = {part.casefold() for part in path}
    if "status" in lowered or "state" in lowered:
        return "status"
    if "metrics" in lowered or "series" in lowered or "value" in lowered:
        return "metric"
    if "items" in lowered or "steps" in lowered:
        return "list-leading"
    if "fields" in lowered or "form" in lowered:
        return "field"
    return None


def _result_terms(data: dict[str, Any]) -> list[tuple[str, float, str, IconUsageRole | None]]:
    output: list[tuple[str, float, str, IconUsageRole | None]] = []

    def visit(value: Any, path: tuple[str, ...], depth: int) -> None:
        if depth > 4:
            return
        if isinstance(value, dict):
            for key, child in value.items():
                key_text = str(key)
                role = _role_for_path((*path, key_text))
                key_normalized = key_text.casefold()
                if (
                    key_normalized in _SEMANTIC_VALUE_KEYS
                    and key_normalized not in _NEVER_VALUE_KEYS
                    and role != "field"
                    and isinstance(child, (str, int, float, bool))
                ):
                    for token in normalized_tokens(str(child)[:120]):
                        output.append((token, 1.25, "result-semantic-value", role))
                visit(child, (*path, key_text), depth + 1)
        elif isinstance(value, list):
            for child in value[:12]:
                visit(child, path, depth + 1)

    visit(data, (), 0)
    return output


def build_icon_query(request: IconMatchRequest) -> IconQuery:
    terms: list[tuple[str, float, str, IconUsageRole | None]] = []
    semantic_parts: list[str] = []

    def add(text: str | None, weight: float, source: str, role: IconUsageRole | None) -> None:
        if not text:
            return
        phrase = _semantic_phrase(text)
        if phrase and phrase not in semantic_parts:
            semantic_parts.append(phrase)
        for token in normalized_tokens(text):
            terms.append((token, weight, source, role))

    add(request.user_message, 1.0, "user", "header")
    add(request.intent, 1.0, "intent", "header")
    add(request.tool_name, 2.0, "tool", None)
    for key in request.tool_argument_keys:
        add(key, 1.4, "argument-key", None)
    result_terms = _result_terms(request.tool_result)
    terms.extend(result_terms)
    result_phrase = " ".join(dict.fromkeys(value for value, _, _, _ in result_terms))
    if result_phrase:
        semantic_parts.append(result_phrase)
    for name in request.action_names:
        add(name, 1.5, "action-name", "action-leading")
    for label in request.action_labels:
        add(label, 1.25, "action-label", "action-leading")
    add(request.preferred_recipe, 0.7, "recipe", None)

    best: dict[str, tuple[float, str]] = {}
    roles: list[IconUsageRole] = []
    for value, weight, source, role in terms:
        previous = best.get(value)
        if (
            previous is None
            or weight > previous[0]
            or (weight == previous[0] and source < previous[1])
        ):
            best[value] = (weight, source)
        if role is not None and role not in roles:
            roles.append(role)
    ordered = sorted(best.items(), key=lambda item: (-item[1][0], item[0]))[:80]
    query_terms = tuple(
        IconQueryTerm(value=value, weight=weight, source=source)
        for value, (weight, source) in ordered
    )
    normalized_text = " ".join(term.value for term in query_terms)
    semantic_text = " | ".join(semantic_parts)[:2_000]
    fingerprint_payload = {
        "locale": request.locale,
        "terms": [(term.value, term.weight, term.source) for term in query_terms],
        "roles": roles,
        "semantic_text": semantic_text,
    }
    fingerprint = sha256(
        json.dumps(fingerprint_payload, sort_keys=True, separators=(",", ":")).encode()
    ).hexdigest()
    return IconQuery(
        terms=query_terms,
        usage_roles=tuple(roles),
        normalized_text=normalized_text,
        semantic_text=semantic_text,
        fingerprint=fingerprint,
        locale=request.locale,
    )


def query_term_weights(query: IconQuery) -> dict[str, float]:
    weights: defaultdict[str, float] = defaultdict(float)
    for term in query.terms:
        weights[term.value] = max(weights[term.value], term.weight)
    return dict(weights)


__all__ = ["build_icon_query", "normalized_tokens", "query_term_weights"]
