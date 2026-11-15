"""Le garde-fou du chat : le modèle choisi convient-il à ce que l'utilisateur s'apprête à demander ?

Il ne change jamais de modèle tout seul : il prévient, et propose. Il lit la demande par
mots-clés, sans LLM : charger un second modèle à chaque message serait plus lent que l'erreur
qu'il cherche à éviter.
"""

from netherbrain.advisor.scoring import TASK_LABELS, Candidate, Scored, evaluate
from netherbrain.schemas import ModelCheck, ModelSuggestion, Needs

# Un écart de score en dessous duquel on ne dit rien : changer de modèle a un coût.
MARGIN = 0.12
# Changer quitte un modèle déjà chargé en VRAM pour un autre à charger : il faut mieux encore.
MARGIN_TO_UNLOAD = 0.2


def check_model(
    provider: str,
    model: str,
    needs: Needs,
    candidates: list[Candidate],
    vram_gb: float,
    *,
    loaded: frozenset[str] = frozenset(),
    benchmarks_available: bool = False,
) -> ModelCheck:
    """ok, better (un autre modèle ferait nettement mieux) ou blocking (il ne peut pas faire)."""
    task = TASK_LABELS[needs.tasks[0]].lower()
    chosen = next(
        (c for c in candidates if c.ready and c.provider == provider and c.model == model), None
    )
    if chosen is None:
        return ModelCheck(verdict="ok", task=needs.tasks[0])  # inconnu : on ne juge pas
    # Un modèle local choisi : on ne propose jamais d'envoyer la demande dans le cloud.
    if chosen.local:
        needs = needs.model_copy(update={"local_only": True})

    scored = sorted(
        (
            s
            for c in candidates
            if c.ready and (s := evaluate(c, needs, vram_gb, benchmarks_available)) is not None
        ),
        key=lambda s: s.score,
        reverse=True,
    )
    mine = next((s for s in scored if s.candidate is chosen), None)
    best = scored[0] if scored else None

    if mine is None:
        missing = _missing(chosen, needs)
        return ModelCheck(
            verdict="blocking",
            task=needs.tasks[0],
            message=f"{model} {missing}.",
            suggestion=_suggest(best) if best else None,
        )
    if best is None or best is mine:
        return ModelCheck(verdict="ok", task=needs.tasks[0])

    switching_unloads = chosen.model in loaded and best.candidate.model not in loaded
    margin = MARGIN_TO_UNLOAD if switching_unloads else MARGIN
    if best.score - mine.score < margin:
        return ModelCheck(verdict="ok", task=needs.tasks[0])
    return ModelCheck(
        verdict="better",
        task=needs.tasks[0],
        message=f"For {task}, {best.candidate.model} looks better{_why(mine, best)}.",
        suggestion=_suggest(best),
    )


def _missing(c: Candidate, needs: Needs) -> str:
    if "vision" in needs.requires and "vision" not in c.capabilities:
        return "cannot read images"
    if "tools" in needs.requires and "tools" not in c.capabilities:
        return "cannot use tools, so the agent cannot work with it"
    return "does not fit this request"


def _why(mine: Scored, best: Scored) -> str:
    """Ce qui fait la différence, en quelques mots : l'aptitude, la vitesse."""
    parts = []
    if best.fit - mine.fit >= 0.1:
        parts.append(f"fit {round(best.fit * 100)}% vs {round(mine.fit * 100)}%")
    mine_tps, best_tps = mine.candidate.measured_tps, best.candidate.measured_tps
    if mine_tps and best_tps and best_tps >= 1.5 * mine_tps:
        parts.append(f"{best_tps / mine_tps:.1f}× faster here ({best_tps:g} vs {mine_tps:g} tok/s)")
    elif best.speed - mine.speed >= 0.2:
        parts.append("much faster")
    return f": {', '.join(parts)}" if parts else ""


def _suggest(scored: Scored) -> ModelSuggestion:
    return ModelSuggestion(
        provider=scored.candidate.provider or "",
        model=scored.candidate.model,
        reasons=scored.reasons[:3],
    )
