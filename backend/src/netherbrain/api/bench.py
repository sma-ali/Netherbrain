"""Le banc d'essai : des questions gardées, rejouées sur un modèle pour voir ce qui progresse."""

import uuid

from fastapi import APIRouter, BackgroundTasks, HTTPException, status
from sqlalchemy import select
from sqlalchemy.orm import selectinload

from netherbrain.advisor.needs import needs_from_keywords
from netherbrain.api.deps import (
    DbSession,
    Registry,
    SessionFactory,
    SettingsDep,
    get_provider_or_404,
)
from netherbrain.db.models import BenchCase, BenchRun
from netherbrain.quality.bench import ACTIVE, STOPPING, run_bench
from netherbrain.schemas import (
    BenchCaseIn,
    BenchCaseOut,
    BenchOverview,
    BenchRunOut,
    BenchRunRequest,
)

router = APIRouter(prefix="/api/bench", tags=["bench"])

# Assez pour comparer un modèle à ses passages précédents, sans tout charger.
MAX_RUNS = 30


def _run_out(run: BenchRun) -> BenchRunOut:
    out = BenchRunOut.model_validate(run)
    # « running » en base, mais plus en cours ici : l'API a redémarré pendant le passage.
    if out.state == "running" and run.id not in ACTIVE:
        out.state = "stopped"
    return out


@router.get("")
async def overview(session: DbSession) -> BenchOverview:
    """Les questions du banc et les derniers passages, avec leurs résultats."""
    cases = (await session.scalars(select(BenchCase).order_by(BenchCase.id))).all()
    runs = (
        await session.scalars(
            select(BenchRun)
            .options(selectinload(BenchRun.results))
            .order_by(BenchRun.created_at.desc())
            .limit(MAX_RUNS)
        )
    ).all()
    return BenchOverview(
        cases=[BenchCaseOut.model_validate(case) for case in cases],
        runs=[_run_out(run) for run in runs],
    )


@router.post("/cases", status_code=status.HTTP_201_CREATED)
async def add_case(request: BenchCaseIn, session: DbSession) -> BenchCaseOut:
    case = BenchCase(**request.model_dump(), task=needs_from_keywords(request.prompt).tasks[0])
    session.add(case)
    await session.commit()
    return BenchCaseOut.model_validate(case)


@router.put("/cases/{case_id}")
async def update_case(case_id: uuid.UUID, request: BenchCaseIn, session: DbSession) -> BenchCaseOut:
    case = await session.get(BenchCase, case_id)
    if case is None:
        raise HTTPException(status_code=404, detail="Bench question not found")
    for field, value in request.model_dump().items():
        setattr(case, field, value)
    case.task = needs_from_keywords(request.prompt).tasks[0]
    await session.commit()
    return BenchCaseOut.model_validate(case)


@router.delete("/cases/{case_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_case(case_id: uuid.UUID, session: DbSession) -> None:
    case = await session.get(BenchCase, case_id)
    if case is None:
        raise HTTPException(status_code=404, detail="Bench question not found")
    await session.delete(case)
    await session.commit()


@router.post("/runs", status_code=status.HTTP_201_CREATED)
async def start_run(
    request: BenchRunRequest,
    registry: Registry,
    session: DbSession,
    session_factory: SessionFactory,
    settings: SettingsDep,
    background: BackgroundTasks,
) -> BenchRunOut:
    """Lance un passage en tâche de fond ; la page suit son avancement en relisant le banc."""
    provider = get_provider_or_404(registry, request.provider)
    referee = None
    if request.judge_provider and request.judge_model:
        referee = get_provider_or_404(registry, request.judge_provider)
    if ACTIVE:
        # Un GPU local ne fait qu'une chose à la fois : deux passages fausseraient les mesures.
        raise HTTPException(status_code=409, detail="A bench run is already in progress")
    # Réservé avant le moindre `await` : deux clics simultanés ne lancent pas deux passages.
    reservation = uuid.uuid7()
    ACTIVE.add(reservation)
    try:
        if await session.scalar(select(BenchCase.id).limit(1)) is None:
            raise HTTPException(status_code=400, detail="Add a question to the bench first")
        run = BenchRun(**request.model_dump())
        session.add(run)
        await session.commit()
        ACTIVE.add(run.id)
    finally:
        ACTIVE.discard(reservation)
    background.add_task(
        run_bench,
        run.id,
        session_factory,
        provider,
        referee,
        judge_timeout=settings.judge_timeout,
        answer_timeout=settings.bench_answer_timeout,
    )
    # Un passage neuf n'a pas encore de résultats (et la relation n'est pas chargée).
    fields = BenchRunOut.model_fields.keys() - {"results"}
    return BenchRunOut(**{field: getattr(run, field) for field in fields})


@router.post("/runs/{run_id}/stop", status_code=status.HTTP_204_NO_CONTENT)
async def stop_run(run_id: uuid.UUID) -> None:
    """Arrête le passage après la question en cours."""
    if run_id not in ACTIVE:
        raise HTTPException(status_code=404, detail="No bench run in progress with this id")
    STOPPING.add(run_id)


@router.delete("/runs/{run_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_run(run_id: uuid.UUID, session: DbSession) -> None:
    if run_id in ACTIVE:
        raise HTTPException(status_code=409, detail="Stop this run before deleting it")
    run = await session.get(BenchRun, run_id)
    if run is None:
        raise HTTPException(status_code=404, detail="Bench run not found")
    await session.delete(run)
    await session.commit()
