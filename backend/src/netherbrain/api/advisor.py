"""Le conseiller : quel modèle choisir pour ce que l'utilisateur veut faire."""

import asyncio
import logging
from datetime import datetime

from fastapi import APIRouter, BackgroundTasks, HTTPException, status
from pydantic import ValidationError
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from netherbrain.advisor.check import check_model
from netherbrain.advisor.matching import BenchmarkIndex
from netherbrain.advisor.needs import needs_from_keywords
from netherbrain.advisor.scoring import Role, Scored, build_candidates, recommend_models
from netherbrain.advisor.sources import SOURCE_NAME, SOURCE_URL, BenchmarkEntry, BenchmarkError
from netherbrain.advisor.sync import is_stale, load_benchmarks, sync_benchmarks, sync_quietly
from netherbrain.advisor.understand import pick_advisor_model, understand
from netherbrain.api.deps import BenchmarksClientDep, Registry, SessionFactory, SettingsDep
from netherbrain.config import Settings
from netherbrain.db.repository import answer_rows, model_stats
from netherbrain.providers import (
    ProviderError,
    ProviderRegistry,
    ProviderResult,
    UnknownProviderError,
)
from netherbrain.quality.stats import summarize
from netherbrain.schemas import (
    BenchmarksStatus,
    ModelCard,
    ModelCheck,
    ModelCheckRequest,
    ModelPick,
    ModelQuality,
    ModelStats,
    Needs,
    Recommendation,
    RecommendRequest,
)

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/api/advisor", tags=["advisor"])


@router.get("/benchmarks")
async def benchmarks_status(
    session_factory: SessionFactory, client: BenchmarksClientDep
) -> BenchmarksStatus:
    """Où en sont les benchmarks en ligne : configurés ou non, combien de modèles, quand."""
    entries, fetched_at = await load_benchmarks(session_factory)
    return _status(client is not None, len(entries), fetched_at)


@router.post("/benchmarks/sync")
async def refresh_benchmarks(
    session_factory: SessionFactory, client: BenchmarksClientDep
) -> BenchmarksStatus:
    """Met à jour les benchmarks tout de suite, sans attendre qu'ils soient périmés."""
    if client is None:
        raise HTTPException(
            status.HTTP_400_BAD_REQUEST,
            detail="Live benchmarks are off: set NETHERBRAIN_ARTIFICIAL_ANALYSIS_API_KEY",
        )
    try:
        await sync_benchmarks(client, session_factory)
    except BenchmarkError as exc:
        # 502 Bad Gateway : c'est le service distant qui a échoué, pas notre API.
        raise HTTPException(status.HTTP_502_BAD_GATEWAY, detail=str(exc)) from exc
    entries, fetched_at = await load_benchmarks(session_factory)
    return _status(True, len(entries), fetched_at)


@router.post("/recommend")
async def recommend(
    request: RecommendRequest,
    registry: Registry,
    session_factory: SessionFactory,
    settings: SettingsDep,
    client: BenchmarksClientDep,
    background: BackgroundTasks,
) -> Recommendation:
    """Comprend la demande, puis classe les modèles et renvoie le podium, avec ses raisons.

    Tout se dégrade proprement : sans base, pas de mesures ; sans benchmarks en ligne, la
    grille seule ; sans modèle pour comprendre la demande, des mots-clés.
    """
    results = await registry.describe_all()
    cards = [card for result in results for card in result.items]
    local_up = any(result.local and result.error is None for result in results)

    stats, quality, entries, fetched_at, database_up = await _measured(session_factory)

    sync_error = None
    if client is not None and database_up:
        if not entries:
            # Premier usage : on attend les benchmarks, pour que ce conseil en profite déjà.
            try:
                await sync_benchmarks(client, session_factory)
                entries, fetched_at = await load_benchmarks(session_factory)
            except BenchmarkError as exc:
                sync_error = str(exc)
            except SQLAlchemyError:
                # Une autre requête les enregistrait au même moment : on relit simplement.
                entries, fetched_at = await load_benchmarks(session_factory)
        elif is_stale(fetched_at, settings.benchmarks_max_age_hours):
            # Déjà en base mais périmés : on répond tout de suite, la mise à jour suit.
            background.add_task(sync_quietly, client, session_factory)

    if request.understand:
        needs, understood_by = await _understand(request.query, results, registry, settings)
    else:
        needs, understood_by = needs_from_keywords(request.query), "keywords"
    index = BenchmarkIndex(entries) if entries else None
    candidates = build_candidates(
        cards,
        stats,
        index,
        suggest_downloads=local_up,
        experts=await _experts(results, registry),
        quality=quality,
    )
    picks = recommend_models(
        needs, candidates, settings.gpu_vram_gb, benchmarks_available=index is not None
    )

    warnings = []
    if not local_up:
        warnings.append("Ollama is not running: your local models are left out.")
    return Recommendation(
        query=request.query,
        needs=needs,
        understood_by=understood_by,
        picks=[_pick(role, scored) for role, scored in picks],
        benchmarks=_status(client is not None, len(entries), fetched_at, sync_error),
        warnings=warnings,
    )


@router.post("/check")
async def check(
    request: ModelCheckRequest,
    registry: Registry,
    session_factory: SessionFactory,
    settings: SettingsDep,
) -> ModelCheck:
    """Le garde-fou du chat : le modèle choisi convient-il à cette demande ? Sans LLM."""
    results = await registry.describe_all()
    cards = [card for result in results for card in result.items]
    stats, quality, entries, _, _ = await _measured(session_factory)

    needs = needs_from_keywords(request.content)
    tasks = [task for task in needs.tasks if task != "chat"]
    if request.agent:
        tasks = ["agent", *(task for task in tasks if task != "agent")]
    if request.images and "vision" not in tasks:
        tasks = ["vision", *tasks]
    needs = Needs(
        tasks=tasks or ["chat"],
        requires=[r for r in needs.requires if r != "long_context"],
        priority=needs.priority,
    )

    index = BenchmarkIndex(entries) if entries else None
    candidates = build_candidates(
        cards,
        stats,
        index,
        suggest_downloads=False,
        experts=await _experts(results, registry),
        quality=quality,
    )
    return check_model(
        request.provider,
        request.model,
        needs,
        candidates,
        settings.gpu_vram_gb,
        loaded=frozenset(await _loaded(registry)),
        benchmarks_available=index is not None,
    )


async def _measured(
    session_factory: async_sessionmaker[AsyncSession],
) -> tuple[
    dict[tuple[str, str], ModelStats],
    dict[tuple[str, str], ModelQuality],
    list[BenchmarkEntry],
    datetime | None,
    bool,
]:
    """Ce qui a été mesuré ici (vitesses, notes) et les benchmarks ; vide sans la base."""
    try:
        async with session_factory() as session:
            stats = await model_stats(session)
            quality = {(q.provider, q.model): q for q in summarize(await answer_rows(session))}
        entries, fetched_at = await load_benchmarks(session_factory)
    except SQLAlchemyError, OSError:
        logger.warning("Advisor without the database", exc_info=True)
        return {}, {}, [], None, False
    return stats, quality, entries, fetched_at, True


async def _loaded(registry: ProviderRegistry) -> set[str]:
    """Les modèles chargés en VRAM. Seul Ollama sait le dire : les autres n'ont pas la méthode."""
    loaded: set[str] = set()
    for name in registry.names:
        if loaded_models := getattr(registry.get(name), "loaded_models", None):
            loaded.update(await loaded_models())
    return loaded


async def _understand(
    query: str,
    results: list[ProviderResult[ModelCard]],
    registry: ProviderRegistry,
    settings: Settings,
) -> tuple[Needs, str]:
    """Les besoins lus par un LLM, ou déduits des mots-clés si c'est impossible."""
    loaded = await _loaded(registry)
    advisor = pick_advisor_model(results, settings.advisor_model, frozenset(loaded))
    if advisor is not None:
        try:
            provider = registry.get(advisor.provider)
            # Un modèle local peut mettre du temps à se charger en VRAM : au-delà, les mots-clés.
            async with asyncio.timeout(settings.advisor_timeout):
                needs = await understand(query, provider, advisor)
            return needs, advisor.model
        except (UnknownProviderError, ProviderError, TimeoutError, ValidationError) as exc:
            logger.warning("Request read from keywords, %s failed: %s", advisor.model, exc)
    return needs_from_keywords(query), "keywords"


async def _experts(
    results: list[ProviderResult[ModelCard]], registry: ProviderRegistry
) -> dict[str, tuple[int, int]]:
    """Les modèles locaux « Mixture of Experts », plus rapides que leur taille ne le laisse croire.

    Seul Ollama sait le dire : les autres fournisseurs n'ont pas la méthode.
    """
    experts: dict[str, tuple[int, int]] = {}
    for result in results:
        if not result.local or result.error is not None:
            continue
        if describe := getattr(registry.get(result.name), "mixture_of_experts", None):
            experts.update(await describe([card.id for card in result.items]))
    return experts


def _pick(role: Role, scored: Scored) -> ModelPick:
    candidate = scored.candidate
    return ModelPick(
        role=role,
        provider=candidate.provider,
        model=candidate.model,
        local=candidate.local,
        ready=candidate.ready,
        score=round(scored.score, 3),
        reasons=scored.reasons,
        warnings=scored.warnings,
        pull_command=None if candidate.ready else f"ollama pull {candidate.model}",
        benchmark=candidate.benchmark.name if candidate.benchmark else None,
    )


def _status(configured, models, fetched_at, error=None) -> BenchmarksStatus:
    return BenchmarksStatus(
        source=SOURCE_NAME,
        url=SOURCE_URL,
        configured=configured,
        models=models,
        fetched_at=fetched_at,
        error=error,
    )
