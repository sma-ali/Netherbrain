"""Le banc d'essai : rejouer les mêmes questions sur un modèle, vérifier, noter.

La vérification se fait d'abord par du code (texte attendu, expression régulière) : zéro token
et jamais d'erreur d'appréciation. Le juge n'intervient que si on le demande.
"""

import asyncio
import logging
import uuid

import regex
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from netherbrain.api.streaming import StreamResult, stream_answer
from netherbrain.db.models import BenchCase, BenchResult, BenchRun, utcnow
from netherbrain.providers import LLMProvider, ProviderError
from netherbrain.quality.judge import JudgeError, judge
from netherbrain.schemas import ChatMessage

logger = logging.getLogger(__name__)

# Une expression régulière fournie par l'utilisateur peut « exploser » (retours arrière en
# cascade sur une longue réponse) : au-delà de ce délai, la vérification est un échec.
REGEX_TIMEOUT_S = 1.0

# Les passages en cours dans ce processus, et ceux qu'on a demandé d'arrêter. Un passage
# « running » en base mais absent d'ici a été interrompu (API redémarrée).
ACTIVE: set[uuid.UUID] = set()
STOPPING: set[uuid.UUID] = set()


def check_answer(kind: str, value: str | None, answer: str) -> bool | None:
    """La réponse passe-t-elle la vérification du cas ? None quand il n'y en a pas."""
    if kind == "contains":
        expected = [line.strip().lower() for line in (value or "").splitlines() if line.strip()]
        text = answer.lower()
        return all(line in text for line in expected)
    if kind == "regex":
        try:
            found = regex.search(
                value or "", answer, regex.IGNORECASE | regex.DOTALL, timeout=REGEX_TIMEOUT_S
            )
        except TimeoutError, regex.error:
            return False
        return found is not None
    return None


async def run_bench(
    run_id: uuid.UUID,
    session_factory: async_sessionmaker[AsyncSession],
    provider: LLMProvider,
    judge_provider: LLMProvider | None,
    *,
    judge_timeout: float,
    answer_timeout: float,
) -> None:
    """Pose chaque question au modèle, l'une après l'autre (un GPU local ne fait qu'une chose
    à la fois), et enregistre chaque résultat dès qu'il est prêt : la page suit l'avancement."""
    ACTIVE.add(run_id)
    try:
        async with session_factory() as session:
            run = await session.get(BenchRun, run_id)
            cases = (await session.scalars(select(BenchCase).order_by(BenchCase.id))).all()
            model, judge_model = run.model, run.judge_model
            snapshot = [(c.id, c.prompt, c.check_kind, c.check_value, c.reference) for c in cases]

        state = "done"
        for case_id, prompt, kind, value, reference in snapshot:
            if run_id in STOPPING:
                state = "stopped"
                break
            outcome = StreamResult()
            try:
                # Un fournisseur muet ne doit pas bloquer le banc (un seul passage à la fois).
                async with asyncio.timeout(answer_timeout):
                    async for _ in stream_answer(
                        provider, model, [ChatMessage(role="user", content=prompt)], outcome
                    ):
                        pass  # on ne garde que le résultat accumulé
            except TimeoutError:
                outcome.error = f"No complete answer after {answer_timeout:g} s"
            except Exception as exc:  # une question qui plante ne doit pas perdre les autres
                logger.warning("Bench question %s failed: %s", case_id, exc)
                outcome.error = str(exc) or type(exc).__name__
            result = BenchResult(
                run_id=run_id,
                case_id=case_id,
                content=outcome.content,
                metrics=outcome.metrics,
                error=outcome.error,
                passed=check_answer(kind, value, outcome.content) if not outcome.error else False,
            )
            if judge_provider and judge_model and outcome.content.strip() and not outcome.error:
                try:
                    async with asyncio.timeout(judge_timeout):
                        [grade], _, _ = await judge(
                            judge_provider,
                            judge_model,
                            prompt,
                            [outcome.content],
                            reference=reference,
                        )
                    result.judge_score = grade.score
                    result.judge_notes = {
                        "strengths": grade.strengths,
                        "weaknesses": grade.weaknesses,
                    }
                except (ProviderError, JudgeError, TimeoutError) as exc:
                    logger.warning("Bench judge failed on case %s: %s", case_id, exc)
            try:
                async with session_factory() as session:
                    session.add(result)
                    await session.commit()
            except IntegrityError:
                # La question a été supprimée pendant qu'on la posait : rien à garder.
                logger.info("Bench question %s deleted during the run", case_id)
        await _finish(session_factory, run_id, state)
    except Exception as exc:
        logger.exception("Bench run %s failed", run_id)
        await _finish(session_factory, run_id, "error", str(exc))
    finally:
        ACTIVE.discard(run_id)
        STOPPING.discard(run_id)


async def _finish(
    session_factory: async_sessionmaker[AsyncSession],
    run_id: uuid.UUID,
    state: str,
    error: str | None = None,
) -> None:
    async with session_factory() as session:
        run = await session.get(BenchRun, run_id)
        if run is not None:
            run.state, run.error, run.finished_at = state, error, utcnow()
            await session.commit()
