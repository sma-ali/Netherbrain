"""Les notes de chaque modèle, par type de tâche, tirées des avis et des traces de l'agent.

Tout est calculé par du code, sans aucun token : c'est la mémoire de ce qui marche ici.
"""

from collections import defaultdict
from dataclasses import dataclass, field

from netherbrain.schemas import AgentQuality, ModelQuality, TaskQuality

# En dessous, pas assez d'avis pour que la note pèse sur les conseils.
MIN_SIGNALS = 3


@dataclass
class AnswerRow:
    """Ce qu'on retient d'une réponse enregistrée (chat, ou résultat jugé)."""

    provider: str
    model: str
    task: str | None
    rating: int | None = None
    reason: str | None = None
    # La note d'un juge, ramenée entre 0 et 1.
    judge: float | None = None
    agent: bool = False
    tool_calls: int = 0
    tool_errors: int = 0
    tool_denied: int = 0
    failed: bool = False
    tokens_per_second: float | None = None


@dataclass
class _Tally:
    answers: int = 0
    up: int = 0
    down: int = 0
    judged: list[float] = field(default_factory=list)


def summarize(rows: list[AnswerRow]) -> list[ModelQuality]:
    """Une fiche par modèle : avis, notes du juge par tâche, fiabilité de l'agent."""
    models: dict[tuple[str, str], list[AnswerRow]] = defaultdict(list)
    for row in rows:
        models[(row.provider, row.model)].append(row)

    summaries = []
    for (provider, model), answers in models.items():
        tasks: dict[str, _Tally] = defaultdict(_Tally)
        reasons: dict[str, int] = defaultdict(int)
        for row in answers:
            tally = tasks[row.task or "chat"]
            tally.answers += 1
            if row.rating == 1:
                tally.up += 1
            elif row.rating == -1:
                tally.down += 1
                if row.reason:
                    reasons[row.reason] += 1
            if row.judge is not None:
                tally.judged.append(row.judge)

        runs = [row for row in answers if row.agent]
        speeds = [row.tokens_per_second for row in answers if row.tokens_per_second]
        summaries.append(
            ModelQuality(
                provider=provider,
                model=model,
                answers=len(answers),
                rated_up=sum(t.up for t in tasks.values()),
                rated_down=sum(t.down for t in tasks.values()),
                reasons=dict(reasons),
                tasks={task: _task_quality(tally) for task, tally in tasks.items()},
                agent=AgentQuality(
                    runs=len(runs),
                    failed_runs=sum(row.failed for row in runs),
                    tool_calls=sum(row.tool_calls for row in runs),
                    tool_errors=sum(row.tool_errors for row in runs),
                    tool_denied=sum(row.tool_denied for row in runs),
                )
                if runs
                else None,
                avg_tokens_per_second=round(sum(speeds) / len(speeds), 1) if speeds else None,
            )
        )
    return sorted(summaries, key=lambda q: (-q.answers, q.model))


def _task_quality(tally: _Tally) -> TaskQuality:
    judge = sum(tally.judged) / len(tally.judged) if tally.judged else None
    return TaskQuality(
        answers=tally.answers,
        up=tally.up,
        down=tally.down,
        judged=len(tally.judged),
        judge_avg=round(judge, 3) if judge is not None else None,
        score=_score(tally),
    )


def _score(tally: _Tally) -> float | None:
    """Une note de 0 à 1 pour la tâche, ou None s'il y a trop peu de signaux.

    Les avis comptent avec un lissage de Laplace (un avis positif de plus, un négatif de
    plus) : deux 👍 ne font pas 100 %. Les notes du juge s'y ajoutent comme autant d'avis.
    """
    signals = tally.up + tally.down + len(tally.judged)
    if signals < MIN_SIGNALS:
        return None
    good = tally.up + sum(tally.judged)
    return round((good + 1) / (signals + 2), 3)


def agent_reliability(agent: AgentQuality | None) -> float | None:
    """La part des appels d'outils qui ont marché (un refus n'est pas un échec du modèle)."""
    if agent is None:
        return None
    attempted = agent.tool_calls - agent.tool_denied
    if attempted < MIN_SIGNALS * 2:
        return None
    succeeded = attempted - agent.tool_errors
    # Une tâche abandonnée (trop d'étapes, erreur) coûte comme deux appels ratés.
    return max(0.0, (succeeded - 2 * agent.failed_runs) / attempted)
