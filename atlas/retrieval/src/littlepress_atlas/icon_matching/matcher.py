from __future__ import annotations

from collections import OrderedDict
from dataclasses import dataclass
import logging
from math import isfinite
from pathlib import Path
import re
from time import perf_counter
from typing import Mapping, Protocol, Sequence

from .catalog import load_icon_catalog
from .models import (
    IconCandidate,
    IconCandidateSource,
    IconCatalogEntry,
    IconCatalogSnapshot,
    IconMatchRequest,
    IconMatchResult,
    IconQuery,
    IconSubsystemStatus,
    IconVectorStatus,
)
from .query import build_icon_query, normalized_tokens, query_term_weights
from .semantic import MODEL_PATH_ENV, configured_model_path, default_vector_provider


LOGGER = logging.getLogger(__name__)
_AMBIGUOUS_SINGLE_MATCH_TERMS = frozenset({"current", "time"})
_AMBIGUOUS_LEXICAL_TERMS = frozenset(
    {"hand", "high", "low", "quote", "room", "save", "slot", "time", "timing"}
)
_NUMBERED_VARIANT = re.compile(r"-\d+$")


class SemanticVectorProvider(Protocol):
    @property
    def name(self) -> str: ...

    @property
    def model(self) -> str: ...

    def warmup(self, snapshot: IconCatalogSnapshot) -> None: ...

    def scores(
        self,
        query: IconQuery,
        entries: Sequence[IconCatalogEntry],
    ) -> Mapping[str, float]: ...


@dataclass(frozen=True)
class _SearchEntry:
    entry: IconCatalogEntry
    name_terms: frozenset[str]
    alias_phrases: tuple[frozenset[str], ...]
    alias_terms: frozenset[str]
    keyword_terms: frozenset[str]
    category_terms: frozenset[str]
    all_terms: frozenset[str]


@dataclass(frozen=True)
class _RankedCandidate:
    candidate: IconCandidate
    entry: IconCatalogEntry
    sort_key: tuple[float | str, ...]


@dataclass(frozen=True)
class _RankOutcome:
    candidates: tuple[IconCandidate, ...]
    retrieved_names: tuple[str, ...]
    vector_status: IconVectorStatus
    vector_provider: str | None
    vector_model: str | None
    strategy: str
    query_encode_ms: float | None
    matrix_scan_ms: float | None


def _entry_search(entry: IconCatalogEntry) -> _SearchEntry:
    name_terms = frozenset(normalized_tokens(entry.name))
    alias_phrases = tuple(
        tokens for alias in entry.aliases if (tokens := frozenset(normalized_tokens(alias)))
    )
    alias_terms = frozenset(token for phrase in alias_phrases for token in phrase)
    keyword_terms = frozenset(
        token
        for values in entry.keywords.values()
        for value in values
        for token in normalized_tokens(value)
    )
    category_terms = frozenset(
        token for category in entry.categories for token in normalized_tokens(category)
    )
    search_terms = frozenset(normalized_tokens(entry.search_text))
    all_terms = frozenset(
        (*name_terms, *alias_terms, *keyword_terms, *category_terms, *search_terms)
    )
    return _SearchEntry(
        entry=entry,
        name_terms=name_terms,
        alias_phrases=alias_phrases,
        alias_terms=alias_terms,
        keyword_terms=keyword_terms,
        category_terms=category_terms,
        all_terms=all_terms,
    )


def _meaning(entry: IconCatalogEntry, locale: str) -> str:
    if locale in entry.meaning:
        return entry.meaning[locale]
    language = locale.split("-", maxsplit=1)[0]
    for key, value in entry.meaning.items():
        if key.split("-", maxsplit=1)[0] == language:
            return value
    return entry.meaning.get("en") or entry.name.replace("-", " ")


class ContextualIconMatcher:
    """Local retrieval and deterministic candidate governance."""

    def __init__(
        self,
        snapshot: IconCatalogSnapshot,
        vector_provider: SemanticVectorProvider | None = None,
        *,
        cache_size: int = 256,
        retrieval_limit: int = 20,
        minimum_vector_score: float = 0.18,
        minimum_vector_only_score: float = 0.60,
        minimum_hybrid_score: float = 0.30,
        minimum_lexical_score: float = 0.34,
    ) -> None:
        self.snapshot = snapshot
        self.vector_provider = vector_provider
        self.cache_size = cache_size
        self.retrieval_limit = retrieval_limit
        self.minimum_vector_score = minimum_vector_score
        self.minimum_vector_only_score = minimum_vector_only_score
        self.minimum_hybrid_score = minimum_hybrid_score
        self.minimum_lexical_score = minimum_lexical_score
        core_asset_hashes = {
            entry.asset_sha256 for entry in snapshot.entries if entry.core and not entry.deprecated
        }
        self._entries = tuple(
            _entry_search(entry)
            for entry in snapshot.entries
            if (
                not entry.core
                and not entry.deprecated
                and entry.candidate_eligible
                and entry.asset_sha256 not in core_asset_hashes
            )
        )
        self._entry_by_name = {search.entry.name: search for search in self._entries}
        term_index: dict[str, set[str]] = {}
        for search in self._entries:
            for term in search.all_terms:
                term_index.setdefault(term, set()).add(search.entry.name)
        self._term_index = {term: frozenset(names) for term, names in term_index.items()}
        self._cache: OrderedDict[tuple[str, int], _RankOutcome] = OrderedDict()
        if vector_provider is not None:
            vector_provider.warmup(snapshot)

    def match(self, request: IconMatchRequest) -> IconMatchResult:
        started = perf_counter()
        query = build_icon_query(request)
        cache_key = (query.fingerprint, request.limit)
        cached = self._cache.get(cache_key)
        if cached is None:
            outcome = self._rank(query, request.limit)
            if self.cache_size > 0:
                self._cache[cache_key] = outcome
                self._cache.move_to_end(cache_key)
                while len(self._cache) > self.cache_size:
                    self._cache.popitem(last=False)
        else:
            self._cache.move_to_end(cache_key)
            outcome = _RankOutcome(
                candidates=cached.candidates,
                retrieved_names=cached.retrieved_names,
                vector_status=cached.vector_status,
                vector_provider=cached.vector_provider,
                vector_model=cached.vector_model,
                strategy=f"{cached.strategy}:cache",
                query_encode_ms=0.0,
                matrix_scan_ms=0.0,
            )
        return IconMatchResult(
            catalog_version=self.snapshot.catalog_version,
            manifest_hash=self.snapshot.manifest_hash,
            core=self.snapshot.core,
            contextual=outcome.candidates,
            elapsed_ms=(perf_counter() - started) * 1_000,
            strategy=outcome.strategy,
            vector_status=outcome.vector_status,
            vector_provider=outcome.vector_provider,
            vector_model=outcome.vector_model,
            query_fingerprint=query.fingerprint,
            retrieved_names=outcome.retrieved_names,
            query_encode_ms=outcome.query_encode_ms,
            matrix_scan_ms=outcome.matrix_scan_ms,
        )

    def _vector_scores(
        self,
        query: IconQuery,
    ) -> tuple[
        Mapping[str, float],
        IconVectorStatus,
        str | None,
        str | None,
        float | None,
        float | None,
    ]:
        if self.vector_provider is None:
            status: IconVectorStatus = (
                "unavailable"
                if self.snapshot.vector_status == "available"
                else self.snapshot.vector_status
            )
            return {}, status, self.snapshot.vector_provider, self.snapshot.vector_model, None, None
        try:
            raw_scores = self.vector_provider.scores(
                query,
                [search.entry for search in self._entries],
            )
            scores = {
                name: max(-1.0, min(1.0, float(score)))
                for name, score in raw_scores.items()
                if name in self._entry_by_name and isfinite(float(score))
            }
            return (
                scores,
                "available",
                self.vector_provider.name,
                self.vector_provider.model,
                getattr(self.vector_provider, "last_query_encode_ms", None),
                getattr(self.vector_provider, "last_matrix_scan_ms", None),
            )
        except Exception as error:
            LOGGER.warning(
                "Local icon semantic retrieval failed; using lexical fallback: %s", error
            )
            return (
                {},
                "failed",
                self.vector_provider.name,
                self.vector_provider.model,
                None,
                None,
            )

    @staticmethod
    def _rule_strength(search: _SearchEntry, query: IconQuery) -> float:
        rule_sources = {"user", "intent", "tool", "action-name", "action-label"}
        rule_terms = {term.value for term in query.terms if term.source in rule_sources}
        if not rule_terms:
            return 0.0
        sources_by_term: dict[str, set[str]] = {}
        for term in query.terms:
            if term.value in rule_terms:
                sources_by_term.setdefault(term.value, set()).add(term.source)
        full_name_hit = (
            search.name_terms
            and search.name_terms <= rule_terms
            and _NUMBERED_VARIANT.search(search.entry.name) is None
        )
        strong_single_name = len(search.name_terms) == 1 and any(
            sources_by_term.get(term, set()) & {"tool", "action-name"} for term in search.name_terms
        )
        if full_name_hit and (len(search.name_terms) > 1 or strong_single_name):
            return 1.0
        if any(alias and alias <= rule_terms for alias in search.alias_phrases):
            return 0.95
        return 0.0

    @staticmethod
    def _lexical_score(
        search: _SearchEntry,
        query_terms: frozenset[str],
        weights: Mapping[str, float],
        total_query_weight: float,
    ) -> tuple[float, frozenset[str]]:
        name_hits = query_terms & search.name_terms
        alias_hits = query_terms & search.alias_terms
        keyword_hits = query_terms & search.keyword_terms
        category_hits = query_terms & search.category_terms
        all_hits = query_terms & search.all_terms
        strong_hits = (name_hits | alias_hits | keyword_hits) - _AMBIGUOUS_LEXICAL_TERMS
        if not strong_hits:
            name_hits -= _AMBIGUOUS_LEXICAL_TERMS
            alias_hits -= _AMBIGUOUS_LEXICAL_TERMS
            keyword_hits -= _AMBIGUOUS_LEXICAL_TERMS
            category_hits -= _AMBIGUOUS_LEXICAL_TERMS
            all_hits -= _AMBIGUOUS_LEXICAL_TERMS
        coverage = sum(weights[term] for term in all_hits) / total_query_weight
        priority = min(
            1.0,
            (
                sum(weights[term] for term in name_hits | alias_hits)
                + 0.65 * sum(weights[term] for term in keyword_hits)
                + 0.25 * sum(weights[term] for term in category_hits)
            )
            / 2.5,
        )
        return 0.68 * coverage + 0.32 * priority, (
            name_hits | alias_hits | keyword_hits | category_hits
        )

    def _rank(self, query: IconQuery, limit: int) -> _RankOutcome:
        if limit == 0 or not query.terms:
            status: IconVectorStatus = "available" if self.vector_provider else "unavailable"
            return _RankOutcome(
                candidates=(),
                retrieved_names=(),
                vector_status=status,
                vector_provider=(self.vector_provider.name if self.vector_provider else None),
                vector_model=(self.vector_provider.model if self.vector_provider else None),
                strategy="no-query",
                query_encode_ms=0.0,
                matrix_scan_ms=0.0,
            )

        weights = query_term_weights(query)
        query_terms = frozenset(weights)
        if query_terms and query_terms <= _AMBIGUOUS_SINGLE_MATCH_TERMS:
            status = "available" if self.vector_provider else "unavailable"
            return _RankOutcome(
                candidates=(),
                retrieved_names=(),
                vector_status=status,
                vector_provider=(self.vector_provider.name if self.vector_provider else None),
                vector_model=(self.vector_provider.model if self.vector_provider else None),
                strategy="core-only:ambiguous-query",
                query_encode_ms=0.0,
                matrix_scan_ms=0.0,
            )

        (
            vector_scores,
            vector_status,
            vector_provider,
            vector_model,
            query_encode_ms,
            matrix_scan_ms,
        ) = self._vector_scores(query)
        total_query_weight = max(sum(weights.values()), 1e-12)
        rule_scores = {
            search.entry.name: strength
            for search in self._entries
            if (strength := self._rule_strength(search, query)) > 0
        }
        candidate_names = set(rule_scores)
        if vector_scores:
            semantic_names = sorted(
                (
                    (name, score)
                    for name, score in vector_scores.items()
                    if score >= self.minimum_vector_score
                ),
                key=lambda item: (-item[1], item[0]),
            )
            candidate_names.update(name for name, _ in semantic_names[: self.retrieval_limit * 3])
        for term in query_terms:
            candidate_names.update(self._term_index.get(term, ()))

        ranked: list[_RankedCandidate] = []
        for name in candidate_names:
            search = self._entry_by_name[name]
            lexical, matched = self._lexical_score(
                search,
                query_terms,
                weights,
                total_query_weight,
            )
            rule_strength = rule_scores.get(name, 0.0)
            vector = vector_scores.get(name)
            exact_rule = rule_strength > 0
            if vector is None and not exact_rule and lexical < self.minimum_lexical_score:
                continue

            semantic_rank = max(vector if vector is not None else -1.0, lexical)
            if not exact_rule:
                threshold = self.minimum_hybrid_score if matched else self.minimum_vector_only_score
                if semantic_rank < threshold:
                    continue

            if vector is not None and (exact_rule or lexical > 0):
                source: IconCandidateSource = "hybrid"
            elif exact_rule:
                source = "rule"
            elif vector is not None:
                source = "vector"
            else:
                source = "lexical"
            role_overlap = len(set(query.usage_roles) & set(search.entry.usage_roles))
            role_hint = min(1.0, role_overlap / 2.0)
            trace_score = max(rule_strength, semantic_rank)
            candidate = IconCandidate(
                name=name,
                score=round(trace_score, 6),
                meaning=_meaning(search.entry, query.locale),
                usage_roles=search.entry.usage_roles,
                matched_terms=tuple(sorted(matched)),
                source=source,
            )
            sort_key: tuple[float | str, ...] = (
                0.0 if exact_rule else 1.0,
                -rule_strength,
                -semantic_rank,
                -role_hint,
                name,
            )
            ranked.append(_RankedCandidate(candidate, search.entry, sort_key))

        ranked.sort(key=lambda item: item.sort_key)
        retrieved = ranked[: self.retrieval_limit]
        family_members: dict[str, list[tuple[int, _RankedCandidate]]] = {}
        for index, ranked_candidate in enumerate(retrieved):
            entry = ranked_candidate.entry
            if entry.variant_family is not None and entry.variant_family_limit is not None:
                family_members.setdefault(entry.variant_family, []).append(
                    (index, ranked_candidate)
                )
        family_allowed_names: set[str] = set()
        for family, members in family_members.items():
            limit_for_family = members[0][1].entry.variant_family_limit or 1
            ordered_members = sorted(
                members,
                key=lambda item: (
                    -len(
                        (self._entry_by_name[item[1].entry.name].name_terms - {family})
                        & query_terms
                    ),
                    0 if item[1].entry.name == family else 1,
                    item[0],
                ),
            )
            family_allowed_names.update(
                item.entry.name for _, item in ordered_members[:limit_for_family]
            )
        selected: list[IconCandidate] = []
        seen_assets: set[str] = set()
        seen_canonical: set[str] = set()
        seen_groups: set[str] = set()
        for ranked_candidate in retrieved:
            entry = ranked_candidate.entry
            if entry.asset_sha256 in seen_assets or entry.canonical_name in seen_canonical:
                continue
            if entry.synonym_group is not None and entry.synonym_group in seen_groups:
                continue
            if (
                entry.variant_family is not None
                and entry.variant_family_limit is not None
                and entry.name not in family_allowed_names
            ):
                continue
            seen_assets.add(entry.asset_sha256)
            seen_canonical.add(entry.canonical_name)
            if entry.synonym_group is not None:
                seen_groups.add(entry.synonym_group)
            selected.append(ranked_candidate.candidate)
            if len(selected) >= limit:
                break

        strategy = (
            "exact-rule+minilm-top20+policy"
            if vector_status == "available"
            else "exact-rule+lexical+policy"
        )
        if vector_status == "failed":
            strategy += ":vector-fallback"
        return _RankOutcome(
            candidates=tuple(selected),
            retrieved_names=tuple(item.entry.name for item in retrieved),
            vector_status=vector_status,
            vector_provider=vector_provider,
            vector_model=vector_model,
            strategy=strategy,
            query_encode_ms=query_encode_ms,
            matrix_scan_ms=matrix_scan_ms,
        )


_DEFAULT_MATCHER: ContextualIconMatcher | None = None
_DEFAULT_KEY: tuple[str, str | None] | None = None
_DEFAULT_REASON: str | None = None


def _default_matcher() -> ContextualIconMatcher:
    global _DEFAULT_KEY, _DEFAULT_MATCHER, _DEFAULT_REASON
    snapshot = load_icon_catalog("web")
    model_path = configured_model_path()
    key = (snapshot.manifest_hash, str(model_path) if model_path else None)
    if _DEFAULT_MATCHER is not None and _DEFAULT_KEY == key:
        return _DEFAULT_MATCHER

    provider = default_vector_provider()
    reason: str | None = None
    if provider is not None:
        try:
            matcher = ContextualIconMatcher(snapshot, provider)
        except Exception as error:
            reason = f"Pinned local encoder could not be loaded: {error}"
            LOGGER.warning("%s", reason)
            matcher = ContextualIconMatcher(snapshot)
    else:
        reason = (
            f"Pinned local encoder is absent; set {MODEL_PATH_ENV} or prepare "
            f"{Path('atlas/retrieval/.models/icon-minilm')}."
        )
        matcher = ContextualIconMatcher(snapshot)
    _DEFAULT_MATCHER = matcher
    _DEFAULT_KEY = key
    _DEFAULT_REASON = reason
    return matcher


def prewarm_icon_subsystem() -> IconSubsystemStatus:
    matcher = _default_matcher()
    vector_available = matcher.vector_provider is not None
    return IconSubsystemStatus(
        catalog_version=matcher.snapshot.catalog_version,
        manifest_hash=matcher.snapshot.manifest_hash,
        icon_count=len(matcher.snapshot.entries),
        core_count=len(matcher.snapshot.core),
        vector_status="available" if vector_available else "unavailable",
        vector_provider=(matcher.vector_provider.name if matcher.vector_provider else None),
        vector_model=(matcher.vector_provider.model if matcher.vector_provider else None),
        reason=_DEFAULT_REASON,
    )


def match_icons(request: IconMatchRequest) -> IconMatchResult:
    return _default_matcher().match(request)


__all__ = [
    "ContextualIconMatcher",
    "SemanticVectorProvider",
    "match_icons",
    "prewarm_icon_subsystem",
]
