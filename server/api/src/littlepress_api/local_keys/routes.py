"""`/internal/local-keys`: list, add, select, remove and test the keys a local studio uses.

Mounted only with `LITTLEPRESS_LOCAL_KEY_MANAGEMENT=true`, behind the shared token, and never in
the published contract. Listings never contain a key: only its last four characters. The one
exception is `GET /internal/local-keys/selected`, which the Playground service reads so its
Aegis assistant uses the same endpoint; the Playground never relays it to a browser.
"""

from __future__ import annotations

import asyncio
import re

from fastapi import APIRouter, HTTPException, Request, Response, status
from pydantic import BaseModel, ConfigDict, Field

from littlepress_api.api.auth import AUTHENTICATED
from pydantic import ValidationError

from littlepress_api.local_keys.manager import KeyListing, LocalKeyManager, _safe_message
from littlepress_api.local_keys.store import KeyStoreError, SavedEndpoint
from littlepress_generation import PROVIDER_KEYS

_PROVIDERS = tuple(spec.provider for spec in PROVIDER_KEYS)
_NO_STORE = {"Cache-Control": "no-store"}
# Printable ASCII without spaces: every provider key looks like this, and it keeps a pasted
# line break or a stray quote out of the file.
_KEY_VALUE = re.compile(r"[\x21-\x7e]{8,512}\Z")


class _Health(BaseModel):
    model_config = ConfigDict(protected_namespaces=())

    status: str
    model_count: int | None
    message: str | None
    checked_at: str


class EndpointFields(BaseModel):
    """A chat endpoint: where it is and which models it runs. Its key travels beside it."""

    model_config = ConfigDict(extra="forbid", protected_namespaces=())

    base_url: str = Field(max_length=2048)
    #: May be empty only when testing: listing an endpoint's models needs none yet.
    model: str = Field(default="", max_length=200)
    report_model: str | None = Field(default=None, max_length=200)
    reasoning_effort: str | None = Field(default=None, max_length=40)

    def saved(self) -> SavedEndpoint:
        def text(value: str | None) -> str | None:
            return value.strip() or None if value is not None else None

        return SavedEndpoint(
            base_url=self.base_url.strip(),
            model=self.model.strip(),
            report_model=text(self.report_model),
            reasoning_effort=text(self.reasoning_effort),
        )


class _Entry(BaseModel):
    id: str
    origin: str
    location: str | None
    label: str | None
    hint: str | None
    created_at: str | None
    selected: bool
    health: _Health | None
    endpoint: EndpointFields | None = None


class _Provider(BaseModel):
    provider: str
    keys: list[_Entry]


class _Endpoint(BaseModel):
    model_config = ConfigDict(protected_namespaces=())

    model_count: int
    source: str
    models: list[str]


class LocalKeysResponse(BaseModel):
    revision: int
    providers: list[_Provider]
    endpoint: _Endpoint
    error: str | None


class AddKeyRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", hide_input_in_errors=True)

    provider: str
    #: May be empty for a chat endpoint that needs no key (a local gateway).
    value: str = Field(default="", repr=False)
    label: str | None = Field(default=None, max_length=60)
    #: Required for `model` (the chat endpoint), refused for every other provider.
    endpoint: EndpointFields | None = None


class SelectKeyRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    id: str = Field(max_length=64)


class TestKeyRequest(BaseModel):
    """One key to ask a provider about: a value just pasted, or the id of one already listed."""

    model_config = ConfigDict(extra="forbid", hide_input_in_errors=True)

    provider: str
    value: str | None = Field(default=None, repr=False)
    id: str | None = Field(default=None, max_length=64)
    #: Where to ask about a `model` value that is not saved yet.
    endpoint: EndpointFields | None = None


class TestKeyResponse(BaseModel):
    probe: _Health
    listing: LocalKeysResponse


class SelectedEndpoint(BaseModel):
    """The chat endpoint in use, with its own key: Aegis takes all of it from here."""

    base_url: str
    model: str
    api_key: str
    reasoning_effort: str | None


class SelectedKeysResponse(BaseModel):
    revision: int
    endpoint: SelectedEndpoint | None


def _manager(request: Request) -> LocalKeyManager:
    manager: LocalKeyManager = request.app.state.local_keys
    return manager


def _response(listing: KeyListing) -> LocalKeysResponse:
    return LocalKeysResponse(
        revision=listing.revision,
        providers=[
            _Provider(
                provider=provider,
                keys=[
                    _Entry(
                        id=entry.id, origin=entry.origin, location=entry.location,
                        label=entry.label, hint=entry.hint, created_at=entry.created_at,
                        selected=entry.selected,
                        health=None if entry.health is None else _Health(
                            status=entry.health.status,
                            model_count=entry.health.model_count,
                            message=entry.health.message,
                            checked_at=entry.health.checked_at,
                        ),
                        endpoint=None if entry.endpoint is None else EndpointFields(
                            **entry.endpoint.as_dict()  # type: ignore[arg-type]
                        ),
                    )
                    for entry in entries
                ],
            )
            for provider, entries in listing.providers.items()
        ],
        endpoint=_Endpoint(
                model_count=len(listing.models),
                source=listing.endpoint_source,
                models=list(listing.models),
            ),
        error=listing.error,
    )


def _store_unreadable(exc: KeyStoreError) -> HTTPException:
    return HTTPException(status.HTTP_409_CONFLICT, f"{exc} Fix or remove it before saving keys.")


def _key_value(provider: str, raw: str | None) -> str | None:
    """The trimmed key, or 422 for one no provider issues. An empty key is fine for `model`."""
    if raw is None:
        return None
    value = raw.strip()
    if provider == "model" and not value:
        return value
    if not _KEY_VALUE.fullmatch(value):
        raise HTTPException(422, "A key is 8 to 512 printable characters with no spaces.")
    return value


def _endpoint_for(
    provider: str, fields: EndpointFields | None, *, required: bool, need_model: bool = True
) -> SavedEndpoint | None:
    if provider != "model":
        if fields is not None:
            raise HTTPException(422, "Only the chat endpoint (provider `model`) takes an endpoint.")
        return None
    if fields is None:
        if required:
            raise HTTPException(422, "A chat endpoint needs its base URL and model.")
        return None
    endpoint = fields.saved()
    if not endpoint.base_url or (need_model and not endpoint.model):
        raise HTTPException(422, "A chat endpoint needs its base URL and model.")
    return endpoint


def _refused_endpoint(exc: Exception) -> HTTPException:
    return HTTPException(422, f"This endpoint cannot be used: {_safe_message(exc)}")


def _unknown_provider(provider: str) -> HTTPException:
    return HTTPException(
        422,
        f"Unknown provider {provider!r}. Use one of: {', '.join(_PROVIDERS)}.",
    )


router = APIRouter(prefix="/internal/local-keys", include_in_schema=False, dependencies=AUTHENTICATED)


@router.get("", response_model=LocalKeysResponse)
async def list_keys(request: Request, response: Response) -> LocalKeysResponse:
    manager = _manager(request)
    await asyncio.to_thread(manager.refresh)
    response.headers.update(_NO_STORE)
    return _response(manager.listing())


@router.post("", response_model=LocalKeysResponse, status_code=status.HTTP_201_CREATED)
async def add_key(body: AddKeyRequest, request: Request, response: Response) -> LocalKeysResponse:
    if body.provider not in _PROVIDERS:
        raise _unknown_provider(body.provider)
    value = _key_value(body.provider, body.value) or ""
    endpoint = _endpoint_for(body.provider, body.endpoint, required=True)
    label = body.label.strip() if body.label and body.label.strip() else None
    manager = _manager(request)
    try:
        await asyncio.to_thread(manager.add, body.provider, value, label, endpoint)
    except KeyStoreError as exc:
        raise _store_unreadable(exc) from None
    except (ValidationError, ValueError) as exc:
        raise _refused_endpoint(exc) from None
    response.headers.update(_NO_STORE)
    return _response(manager.listing())


@router.put("/{provider}/selected", response_model=LocalKeysResponse)
async def select_key(
    provider: str, body: SelectKeyRequest, request: Request, response: Response
) -> LocalKeysResponse:
    if provider not in _PROVIDERS:
        raise _unknown_provider(provider)
    manager = _manager(request)
    try:
        found = await asyncio.to_thread(manager.select, provider, body.id)
    except KeyStoreError as exc:
        raise _store_unreadable(exc) from None
    if not found:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "No such key for this provider.")
    response.headers.update(_NO_STORE)
    return _response(manager.listing())


@router.delete("/{key_id}", response_model=LocalKeysResponse)
async def remove_key(key_id: str, request: Request, response: Response) -> LocalKeysResponse:
    manager = _manager(request)
    try:
        removed = await asyncio.to_thread(manager.remove, key_id)
    except KeyStoreError as exc:
        raise _store_unreadable(exc) from None
    if not removed:
        # Configured keys live in `.env` or the terminal and are changed there.
        raise HTTPException(status.HTTP_404_NOT_FOUND, "No saved key with this id.")
    response.headers.update(_NO_STORE)
    return _response(manager.listing())


@router.post("/test", response_model=TestKeyResponse)
async def test_key(
    body: TestKeyRequest, request: Request, response: Response
) -> TestKeyResponse:
    """Ask the provider whether it accepts this key.

    A saved or configured key is asked once and its answer kept for the listing; a pasted value
    is asked without being stored. Bounded at Generation Core's own timeout, so a provider that
    never answers leaves the page with "it did not answer" rather than a hung request.
    """
    if body.provider not in _PROVIDERS:
        raise _unknown_provider(body.provider)
    value = _key_value(body.provider, body.value)
    if value is None and body.id is None:
        raise HTTPException(422, "Send a key value or the id of one already listed.")
    endpoint = _endpoint_for(
        body.provider, body.endpoint, required=value is not None, need_model=False
    )
    manager = _manager(request)
    try:
        health = await asyncio.to_thread(
            manager.probe, body.provider, value=value, key_id=body.id, endpoint=endpoint
        )
    except (ValidationError, ValueError) as exc:
        raise _refused_endpoint(exc) from None
    if health is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "No such key for this provider.")
    response.headers.update(_NO_STORE)
    return TestKeyResponse(
        probe=_Health(
            status=health.status,
            model_count=health.model_count,
            message=health.message,
            checked_at=health.checked_at,
        ),
        listing=_response(manager.listing()),
    )


@router.get("/selected", response_model=SelectedKeysResponse)
async def selected_keys(request: Request, response: Response) -> SelectedKeysResponse:
    manager = _manager(request)
    await asyncio.to_thread(manager.refresh)
    revision, settings = manager.selected_endpoint()
    endpoint = None
    if settings is not None and settings.base_url and settings.model:
        endpoint = SelectedEndpoint(
            base_url=settings.base_url,
            model=settings.model,
            api_key=settings.api_key.get_secret_value() if settings.api_key else "",
            reasoning_effort=settings.reasoning_effort,
        )
    response.headers.update(_NO_STORE)
    return SelectedKeysResponse(revision=revision, endpoint=endpoint)


__all__ = ["router"]
