"""Executor-confirmed outcomes, independent of transport or the ActionEvent envelope."""

from typing import Annotated, Literal

from pydantic import Field, RootModel

from .generation import ContractModel


class ActionSucceeded(ContractModel):
    status: Literal["succeeded"]
    message: str = Field(min_length=1, max_length=1000)


class ActionFailed(ContractModel):
    status: Literal["failed"]
    code: str = Field(min_length=1, max_length=120)
    message: str = Field(min_length=1, max_length=1000)
    retryable: bool


class ActionCancelled(ContractModel):
    status: Literal["cancelled"]


class ActionUnknown(ContractModel):
    status: Literal["unknown"]


class ActionOutcome(
    RootModel[
        Annotated[
            ActionSucceeded | ActionFailed | ActionCancelled | ActionUnknown,
            Field(discriminator="status"),
        ]
    ]
):
    """Only the executor can confirm failure or cancellation after taking over."""
