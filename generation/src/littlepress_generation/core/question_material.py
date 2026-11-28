"""What Widget and Report share when a request holds only a question.

Both let the model supply the material first (``widget/knowledge.py``,
``report/knowledge.py``). The limits and the reading of that answer are the same for
both, so they live here: neither workflow has to import the other for them.
"""

from __future__ import annotations

import json
from typing import Any, Literal

#: The most the model's answer and sample data may take, as compact UTF-8 JSON. They become part
#: of every later call's prompt, so this bounds what the rest of the run costs. A longer answer
#: is not used.
KNOWLEDGE_MATERIAL_MAX_BYTES = 16 * 1024
MaterialSource = Literal["model_knowledge", "sample_data"]


def has_material(value: Any) -> bool:
    """Whether ``data`` carries anything: null, {}, [] and blank text do not. 0 and false do."""
    if value is None:
        return False
    if isinstance(value, (dict, list)):
        return len(value) > 0
    if isinstance(value, str):
        return bool(value.strip())
    return True


def json_object(text: str) -> Any:
    """The JSON the model returned, without a code fence or words around it."""
    body = text.strip()
    if body.startswith("```"):
        body = body.split("\n", 1)[1] if "\n" in body else ""
        body = body.rsplit("```", 1)[0]
    try:
        return json.loads(body)
    except json.JSONDecodeError:
        start, end = body.find("{"), body.rfind("}")
        if start < 0 or end <= start:
            raise ValueError("the answer is not one JSON object.") from None
        try:
            return json.loads(body[start : end + 1])
        except json.JSONDecodeError as error:
            raise ValueError("the answer is not one JSON object.") from error


__all__ = ["KNOWLEDGE_MATERIAL_MAX_BYTES", "MaterialSource", "has_material", "json_object"]
