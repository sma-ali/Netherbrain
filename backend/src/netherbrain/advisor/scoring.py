"""Classer les modèles pour une demande : un score calculé par du code, et expliqué.

Le LLM ne fait que comprendre la demande ; c'est ce module qui décide. Il ne peut donc
recommander que des modèles réels, et chaque note se justifie par des raisons lisibles.
"""

from dataclasses import dataclass, field
from typing import Literal

from netherbrain.advisor.knowledge import SUGGESTIONS, FamilyProfile, installed_key, profile_for
from netherbrain.advisor.matching import BenchmarkIndex, BenchmarkMatch
from netherbrain.advisor.sources import SOURCE_NAME
from netherbrain.quality.stats import agent_reliability
from netherbrain.schemas import ModelCard, ModelQuality, ModelStats, Needs

Role = Literal["best", "fastest", "download", "cloud"]

TASK_LABELS = {
    "code": "Code",
    "reasoning": "Reasoning",
    "writing": "Writing",
    "summary": "Long documents",
    "chat": "Conversation",
    "vision": "Images",
    "agent": "Agents",
    "multilingual": "Languages other than English",
}

# Les tâches que les benchmarks mesurent, et l'indice qui les mesure.
BENCHMARK_METRICS = {
    "code": "coding",
    "reasoning": "math",
    "writing": "intelligence",
    "summary": "intelligence",
    "chat": "intelligence",
}

# Poids de l'adéquation à la tâche et de la vitesse, selon la priorité exprimée.
WEIGHTS = {"quality": (0.75, 0.25), "balanced": (0.6, 0.4), "speed": (0.35, 0.65)}

LONG_CONTEXT = 32_000
# Le contexte (le « KV cache ») occupe aussi de la VRAM, en plus du fichier du modèle.
CONTEXT_OVERHEAD_GB = 1.5
# Ordre de grandeur sur une carte récente : un modèle de 5 Go génère environ 100 tokens/s.
LOCAL_SPEED_FACTOR = 500
# Un modèle « Mixture of Experts » ne lit, pour chaque token, que ses experts actifs et une
# part commune (attention, embeddings) : environ 5 % des poids pour gpt-oss, Qwen3 30B-A3B
# ou Mixtral. Aiguiller les tokens entre experts a un coût, calibré sur gpt-oss:20b
# (105 tokens/s mesurés sur une RTX 4080 Super) : seule une mesure réelle fait foi.
SHARED_WEIGHTS = 0.05
MOE_SPEED_PENALTY = 2
# Au-delà, une vitesse est jugée excellente (en local, puis chez un fournisseur cloud).
FAST_LOCAL = 80
FAST_CLOUD = 150
# Une tâche sur laquelle on ne sait rien du modèle : ni bonne ni mauvaise note.
UNKNOWN_SKILL = 0.4
# Quand d'autres modèles ont des mesures publiques, une note de la grille seule (sans preuve
# mesurée) compte un peu moins : sinon, ne pas avoir de benchmark deviendrait un avantage.
GRID_ONLY_CONFIDENCE = 0.9


@dataclass
class Candidate:
    model: str
    provider: str | None  # None : pas encore installé
    local: bool
    # Utilisable tout de suite : installé, ou chez un fournisseur distant disponible.
    ready: bool
    capabilities: set[str]
    size_gb: float | None
    context_length: int | None
    free: bool | None
    measured_tps: float | None = None
    # « Mixture of Experts » : (experts, experts actifs par token).
    experts: tuple[int, int] | None = None
    profile: FamilyProfile | None = None
    benchmark: BenchmarkMatch | None = None
    # Ce qui a été mesuré ici, sur vos usages (page /quality) : une note de 0 à 1 par tâche
    # (vos avis et le juge), et la part des appels d'outils réussis en mode agent.
    quality: dict[str, float] = field(default_factory=dict)
    agent_reliability: float | None = None


@dataclass
class Scored:
    candidate: Candidate
    fit: float
    speed: float
    score: float
    reasons: list[str] = field(default_factory=list)
    warnings: list[str] = field(default_factory=list)


def build_candidates(
    cards: list[ModelCard],
    stats: dict[tuple[str, str], ModelStats],
    index: BenchmarkIndex | None,
    *,
    suggest_downloads: bool,
    experts: dict[str, tuple[int, int]] | None = None,
    quality: dict[tuple[str, str], ModelQuality] | None = None,
) -> list[Candidate]:
    """Les modèles disponibles, plus ceux qu'on pourrait conseiller de télécharger."""
    candidates = []
    for card in cards:
        if "embedding" in card.capabilities:
            continue  # ils ne savent pas discuter
        measured = stats.get((card.provider, card.id))
        known = (quality or {}).get((card.provider, card.id))
        candidates.append(
            Candidate(
                model=card.id,
                provider=card.provider,
                local=card.local,
                ready=True,
                capabilities=set(card.capabilities),
                size_gb=card.size_bytes / 1e9 if card.size_bytes else None,
                context_length=card.context_length,
                free=card.free,
                measured_tps=measured.avg_tokens_per_second if measured else None,
                experts=(experts or {}).get(card.id) if card.local else None,
                profile=profile_for(card.id),
                benchmark=(
                    index.match(
                        card.id, reasoning="reasoning" in card.capabilities, small=card.local
                    )
                    if index
                    else None
                ),
                quality={
                    task: q.score for task, q in (known.tasks if known else {}).items() if q.score
                }
                if known
                else {},
                agent_reliability=agent_reliability(known.agent) if known else None,
            )
        )

    # Sans Ollama joignable, on ne sait pas ce qui est installé : on s'abstient de conseiller
    # de télécharger un modèle peut-être déjà là.
    if suggest_downloads:
        installed = {installed_key(c.model) for c in candidates if c.local}
        for suggestion in SUGGESTIONS:
            if installed_key(suggestion.model) in installed:
                continue
            candidates.append(
                Candidate(
                    model=suggestion.model,
                    provider=None,
                    local=True,
                    ready=False,
                    capabilities=set(suggestion.capabilities),
                    size_gb=suggestion.size_gb,
                    context_length=suggestion.context_length,
                    free=True,
                    experts=suggestion.experts,
                    profile=profile_for(suggestion.model),
                    benchmark=(
                        index.match(
                            suggestion.model,
                            reasoning="reasoning" in suggestion.capabilities,
                            small=True,
                        )
                        if index
                        else None
                    ),
                )
            )
    return candidates


def evaluate(
    candidate: Candidate, needs: Needs, vram_gb: float, benchmarks_available: bool = False
) -> Scored | None:
    """La note d'un modèle pour ces besoins, ou None s'il ne peut pas convenir du tout."""
    c = candidate
    # Les exigences strictes d'abord : inutile de noter un modèle qui ne peut pas faire.
    if "vision" in needs.requires and "vision" not in c.capabilities:
        return None
    if "tools" in needs.requires and "tools" not in c.capabilities:
        return None
    if needs.local_only and not c.local:
        return None
    too_big = c.local and c.size_gb is not None and c.size_gb + CONTEXT_OVERHEAD_GB > vram_gb
    if too_big and not c.ready:
        return None  # on ne conseille pas de télécharger un modèle qui ne tient pas

    reasons: list[str] = []
    warnings: list[str] = []
    skills = []
    for task in needs.tasks:
        skill, reason = _skill(c, task, benchmarks_available)
        skills.append(skill)
        if reason:
            reasons.append(reason)
        else:
            warnings.append(f"No data on {TASK_LABELS[task].lower()} for this model")
    fit = sum(skills) / len(skills)

    if "long_context" in needs.requires:
        if c.context_length is None:
            warnings.append("Context length unknown")
        elif c.context_length < LONG_CONTEXT:
            fit *= 0.6
            warnings.append(
                f"Short context ({_thousands(c.context_length)} tokens) for long documents"
            )
        else:
            reasons.append(f"Long context: {_thousands(c.context_length)} tokens")
    if "vision" in needs.requires:
        reasons.append("Reads images")
    if "tools" in needs.requires:
        reasons.append("Can use tools (agent mode)")

    speed, speed_reason = _speed(c, too_big)
    if speed_reason:
        reasons.append(speed_reason)

    if not c.local:
        warnings.append("Runs in the cloud: your requests leave your machine")
        if c.free:
            reasons.append("Free to use")
    elif too_big:
        warnings.append(
            f"{c.size_gb:.1f} GB: more than your {vram_gb:g} GB of VRAM can hold, "
            "expect slow answers"
        )
    elif c.size_gb is not None:
        reasons.append(f"Fits your {vram_gb:g} GB of VRAM ({c.size_gb:.1f} GB)")

    fit_weight, speed_weight = WEIGHTS[needs.priority]
    # Un petit avantage à ce qui est prêt tout de suite, et à ce qui reste sur la machine.
    bonus = (0.05 if c.ready else 0.0) + (0.03 if c.local else 0.0)
    score = fit_weight * fit + speed_weight * speed + bonus
    return Scored(c, fit, speed, score, reasons, warnings)


def recommend_models(
    needs: Needs,
    candidates: list[Candidate],
    vram_gb: float,
    benchmarks_available: bool = False,
) -> list[tuple[Role, Scored]]:
    """Le podium : le meilleur choix, un compromis plus rapide, et une piste à explorer."""
    scored = sorted(
        (
            s
            for c in candidates
            if (s := evaluate(c, needs, vram_gb, benchmarks_available)) is not None
        ),
        key=lambda s: s.score,
        reverse=True,
    )
    ready = [s for s in scored if s.candidate.ready]

    picks: list[tuple[Role, Scored]] = []
    if ready:
        best = ready[0]
        picks.append(("best", best))
        # Presque aussi compétent (80 % au moins) mais plus rapide : le bon compromis.
        faster = [s for s in ready[1:] if s.fit >= 0.8 * best.fit and s.speed > best.speed]
        if faster:
            picks.append(("fastest", max(faster, key=lambda s: s.speed)))

    taken = {id(s) for _, s in picks}
    best_fit = picks[0][1].fit if picks else 0.0
    downloads = [s for s in scored if not s.candidate.ready]
    cloud = [s for s in ready if not s.candidate.local and id(s) not in taken]
    # À télécharger seulement s'il fait mieux que ce qu'on a déjà.
    better = next((s for s in downloads if s.fit > best_fit), None)
    if better:
        picks.append(("download", better))
    elif cloud:
        picks.append(("cloud", cloud[0]))
    elif downloads and not picks:
        picks.append(("download", downloads[0]))
    return picks


def _skill(c: Candidate, task: str, benchmarks_available: bool) -> tuple[float, str | None]:
    """L'aptitude à une tâche (de 0 à 1), et ce qui la justifie.

    Ce qui a été mesuré ici (vos avis, le juge, les outils de l'agent) pèse autant que tout le
    reste réuni : c'est la seule mesure faite sur vos propres demandes.
    """
    skill, reason = _known_skill(c, task, benchmarks_available)
    local = c.quality.get(task)
    if task == "agent" and c.agent_reliability is not None:
        local = c.agent_reliability if local is None else (local + c.agent_reliability) / 2
    if local is None:
        return skill, reason
    label = TASK_LABELS[task]
    mine = f"{label}: {round(local * 100)}% on your own requests"
    if reason is None:
        return local, mine
    return (skill + local) / 2, f"{mine}; {reason[len(label) + 2 :]}"


def _known_skill(c: Candidate, task: str, benchmarks_available: bool) -> tuple[float, str | None]:
    """L'aptitude d'après la grille et les benchmarks publics."""
    label = TASK_LABELS[task]
    grid = c.profile.strengths.get(task) if c.profile else None
    metric = BENCHMARK_METRICS.get(task)
    measured = c.benchmark.percentiles.get(metric) if c.benchmark and metric else None

    if measured is not None:
        # Le benchmark mesure le modèle réel ; la grille corrige ce qu'il ne voit pas.
        skill = measured if grid is None else (measured + grid / 5) / 2
        percent = round(measured * 100)
        compared = "open models up to 35B" if c.benchmark.small else "models"
        return (
            skill,
            f"{label}: better than {percent}% of the {compared} benchmarked by {SOURCE_NAME}",
        )
    if grid is not None:
        if metric and benchmarks_available:
            # La tâche est mesurée publiquement, mais pas pour ce modèle : moins de preuves.
            # Le modèle peut être évalué ailleurs (vitesse, autres scores) sans l'être ici.
            missing = "no public score for this task" if c.benchmark else "no public benchmark"
            return (
                grid / 5 * GRID_ONLY_CONFIDENCE,
                f"{label}: {grid}/5 in Netherbrain's model grid ({missing})",
            )
        return grid / 5, f"{label}: {grid}/5 in Netherbrain's model grid"
    return UNKNOWN_SKILL, None


def _speed(c: Candidate, too_big: bool) -> tuple[float, str | None]:
    """La vitesse (de 0 à 1) : mesurée ici si possible, sinon estimée."""
    if c.measured_tps:
        return min(c.measured_tps / FAST_LOCAL, 1.0), f"Measured here: {c.measured_tps:g} tok/s"
    if c.local and c.size_gb:
        # Un modèle qui déborde de la VRAM passe en partie sur le processeur : bien plus lent.
        estimate = (
            LOCAL_SPEED_FACTOR / _weights_read_gb(c.size_gb, c.experts) / (5 if too_big else 1)
        )
        reason = f"About {round(estimate)} tok/s expected on your GPU"
        if c.experts:
            total, used = c.experts
            reason += f" (only {used} of its {total} experts work on each token)"
        return min(estimate / FAST_LOCAL, 1.0), reason
    if c.benchmark and c.benchmark.output_speed:
        speed = c.benchmark.output_speed
        return min(speed / FAST_CLOUD, 1.0), f"About {round(speed)} tok/s at cloud providers"
    return 0.5, None


def _weights_read_gb(size_gb: float, experts: tuple[int, int] | None) -> float:
    """Les Go de poids lus pour générer un token : tout le modèle, sauf pour un MoE."""
    if not experts:
        return size_gb
    total, used = experts
    share = SHARED_WEIGHTS + (1 - SHARED_WEIGHTS) * used / total
    return size_gb * min(share * MOE_SPEED_PENALTY, 1.0)


def _thousands(tokens: int) -> str:
    return f"{round(tokens / 1000)}K"
