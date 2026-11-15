"""La qualité des modèles mesurée ici : vos avis, la fiabilité de l'agent, le juge."""

from fastapi import APIRouter

from netherbrain.api.deps import DbSession
from netherbrain.db.repository import answer_rows
from netherbrain.quality.stats import summarize
from netherbrain.schemas import ModelQuality

router = APIRouter(prefix="/api/quality", tags=["quality"])


@router.get("/models")
async def models_quality(session: DbSession) -> list[ModelQuality]:
    """Une fiche par modèle utilisé, du plus utilisé au moins utilisé."""
    return summarize(await answer_rows(session))
