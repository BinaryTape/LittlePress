"""The Widget request as Cloud's Widget route parses it.

The partner contract refuses a request with only a question (`missing_material`). Our
Playground may ask the model to supply the material instead (decided 2026-10-24, as for a
Report on 2026-10-23), so the route parses with this class, which lets a question alone
through, and decides itself (`widget/routes.py`): every other caller still
gets `missing_material`, with the contract's words. Stored runs are read back with it too,
because a question-only run that ended before the model answered keeps the question alone.

Same name and fields as the contract's class, so the published OpenAPI does not change.
"""

from __future__ import annotations

from typing import ClassVar

from littlepress_foundation.contracts import GenerateRequest as ContractGenerateRequest


class GenerateRequest(ContractGenerateRequest):
    material_required: ClassVar[bool] = False

    def contract_request(self) -> ContractGenerateRequest:
        """This request under the partner contract: a question alone raises `ValidationError`
        (`missing_material`)."""
        return ContractGenerateRequest.model_validate(self.model_dump(mode="json", exclude_unset=True))


__all__ = ["GenerateRequest"]
