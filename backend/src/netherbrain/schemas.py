"""Contrats de données partagés par la couche API et les fournisseurs."""

import uuid
from datetime import datetime
from typing import Any, Literal, Self

import regex
from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator


class ImageInput(BaseModel):
    """Une image envoyée au modèle."""

    # image/png, image/jpeg, image/webp ou image/gif.
    media_type: str
    # Les octets de l'image, encodés en base64 : c'est ainsi qu'elle voyage dans du JSON.
    data: str


class ChatMessage(BaseModel):
    role: Literal["system", "user", "assistant", "tool"]
    content: str
    # Les images jointes par l'utilisateur, pour les modèles qui savent les lire.
    images: list[ImageInput] | None = None
    # Les outils demandés par le modèle (role="assistant"), au format d'OpenAI.
    tool_calls: list[dict[str, Any]] | None = None
    # La réponse à un appel d'outil (role="tool") : l'identifiant de l'appel concerné.
    tool_call_id: str | None = None


class ChatRequest(BaseModel):
    provider: str = Field(min_length=1)
    model: str = Field(min_length=1)
    messages: list[ChatMessage] = Field(min_length=1)


class ModelInfo(BaseModel):
    id: str
    provider: str
    # Sait appeler des outils : sans ça, pas de mode agent.
    tools: bool = False
    # Sait lire des images : sans ça, impossible de lui en envoyer.
    vision: bool = False
    # La fenêtre de contexte vraiment utilisée, en tokens (pour Ollama, celle demandée à
    # chaque appel) ; None si on ne la connaît pas.
    context_window: int | None = None


class ProviderStatus(BaseModel):
    name: str
    # Modèles exécutés sur cette machine : ils se partagent le GPU.
    local: bool = False
    available: bool
    error: str | None = None


class ModelsResponse(BaseModel):
    models: list[ModelInfo]
    providers: list[ProviderStatus]


# --- Catalogue des modèles ---


class ModelStats(BaseModel):
    """Ce que Netherbrain a mesuré en utilisant un modèle sur cette installation."""

    answers: int
    avg_ttft_ms: float | None = None
    avg_tokens_per_second: float | None = None


class TaskQuality(BaseModel):
    """Ce qu'on sait d'un modèle sur un type de tâche, d'après vos avis et le juge."""

    answers: int
    up: int = 0
    down: int = 0
    judged: int = 0
    judge_avg: float | None = None
    # De 0 à 1 ; None tant qu'il y a trop peu d'avis pour conclure.
    score: float | None = None


class AgentQuality(BaseModel):
    """La fiabilité d'un modèle en mode agent, d'après les traces de ses outils."""

    runs: int
    failed_runs: int = 0
    tool_calls: int = 0
    tool_errors: int = 0
    tool_denied: int = 0


class ModelQuality(BaseModel):
    provider: str
    model: str
    answers: int
    rated_up: int = 0
    rated_down: int = 0
    # Les raisons des 👎, et combien de fois chacune.
    reasons: dict[str, int] = Field(default_factory=dict)
    tasks: dict[str, TaskQuality] = Field(default_factory=dict)
    agent: AgentQuality | None = None
    avg_tokens_per_second: float | None = None


RatingReason = Literal["wrong", "slow", "off_topic", "made_up", "incomplete"]


class RateMessageRequest(BaseModel):
    """L'avis sur une réponse : 1, -1, ou None pour le retirer."""

    rating: Literal[1, -1] | None
    reason: RatingReason | None = None


class ModelCard(BaseModel):
    """La fiche d'un modèle dans le catalogue."""

    id: str
    provider: str
    local: bool = False
    name: str
    description: str | None = None
    family: str | None = None
    # Milliards de paramètres, quand on les connaît : la « taille » du modèle.
    parameters_b: float | None = None
    quantization: str | None = None
    size_bytes: int | None = None
    context_length: int | None = None
    # Parmi : reasoning, tools, vision, code, embedding.
    capabilities: list[str] = Field(default_factory=list)
    free: bool | None = None
    stats: ModelStats | None = None


class CatalogResponse(BaseModel):
    models: list[ModelCard]
    providers: list[ProviderStatus]
    # False si la base est indisponible : les fiches s'affichent quand même, sans les mesures.
    stats_available: bool = True


# --- Conseiller de modèles ---

# code : programmation ; reasoning : maths, logique ; writing : rédaction ; summary : longs
# documents ; chat : assistant généraliste ; vision : images ; agent : agit avec des outils ;
# multilingual : répond dans une autre langue que l'anglais.
Task = Literal["code", "reasoning", "writing", "summary", "chat", "vision", "agent", "multilingual"]
Requirement = Literal["vision", "tools", "long_context"]


class Needs(BaseModel):
    """Ce que la demande de l'utilisateur exige d'un modèle."""

    tasks: list[Task] = Field(min_length=1, max_length=3)
    requires: list[Requirement] = Field(default_factory=list)
    priority: Literal["quality", "balanced", "speed"] = "balanced"
    local_only: bool = False

    @field_validator("tasks", "requires", mode="before")
    @classmethod
    def without_duplicates(cls, value: Any) -> Any:
        # Un LLM répète parfois une tâche : on dédoublonne, et on garde les trois premières.
        return list(dict.fromkeys(value))[:3] if isinstance(value, list) else value

    @model_validator(mode="after")
    def implied_requirements(self) -> Self:
        # Certaines tâches supposent une capacité, qu'un LLM oublie parfois d'exiger : le code
        # la rajoute, pour ne jamais proposer un modèle incapable de faire la tâche.
        for task, requirement in (("vision", "vision"), ("agent", "tools")):
            if task in self.tasks and requirement not in self.requires:
                self.requires.append(requirement)
        return self


class RecommendRequest(BaseModel):
    query: str = Field(min_length=3, max_length=1000)
    # False : lecture par mots-clés, instantanée. L'interface s'en sert pour afficher un premier
    # podium tout de suite, avant la lecture par un LLM, plus fine mais plus lente.
    understand: bool = True


class ModelPick(BaseModel):
    """Un modèle recommandé, et ce qui justifie ce choix."""

    # best : le meilleur choix ; fastest : presque aussi bon, mais plus rapide ;
    # download : meilleur que ce qui est installé ; cloud : une alternative distante.
    role: Literal["best", "fastest", "download", "cloud"]
    # None pour un modèle pas encore installé.
    provider: str | None = None
    model: str
    local: bool
    # Utilisable tout de suite : installé, ou chez un fournisseur distant disponible.
    ready: bool
    score: float
    reasons: list[str]
    warnings: list[str] = Field(default_factory=list)
    pull_command: str | None = None
    # Le modèle retrouvé dans les benchmarks en ligne, s'il y en a un.
    benchmark: str | None = None


class ModelCheckRequest(BaseModel):
    """Ce que l'utilisateur s'apprête à envoyer, et avec quel modèle."""

    provider: str = Field(min_length=1)
    model: str = Field(min_length=1)
    content: str = Field(min_length=1, max_length=20_000)
    agent: bool = False
    images: bool = False


class ModelSuggestion(BaseModel):
    provider: str
    model: str
    reasons: list[str] = Field(default_factory=list)


class ModelCheck(BaseModel):
    """ok, better (un autre modèle ferait nettement mieux) ou blocking (il ne peut pas)."""

    verdict: Literal["ok", "better", "blocking"]
    task: Task
    message: str | None = None
    suggestion: ModelSuggestion | None = None


class BenchmarksStatus(BaseModel):
    source: str
    url: str
    # False sans clé d'API : le conseiller n'utilise alors que la grille écrite à la main.
    configured: bool
    models: int = 0
    fetched_at: datetime | None = None
    error: str | None = None


class Recommendation(BaseModel):
    query: str
    needs: Needs
    # Le modèle qui a compris la demande, ou « keywords » s'il a fallu s'en passer.
    understood_by: str
    picks: list[ModelPick]
    benchmarks: BenchmarksStatus
    warnings: list[str] = Field(default_factory=list)


# --- Conversations enregistrées ---


class ConversationSummary(BaseModel):
    # from_attributes : ces schémas se construisent directement depuis les objets de l'ORM.
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    title: str | None
    project_id: uuid.UUID | None = None
    created_at: datetime
    updated_at: datetime


class ConversationMatch(ConversationSummary):
    """Une conversation trouvée par la recherche, avec le passage qui correspond."""

    # Un extrait du message qui contient la recherche ; None si seul le titre correspond.
    snippet: str | None = None


class RenameConversationRequest(BaseModel):
    title: str = Field(min_length=1, max_length=200)

    @field_validator("title")
    @classmethod
    def strip_title(cls, value: str) -> str:
        value = " ".join(value.split())
        if not value:
            raise ValueError("The title cannot be blank")
        return value


class CreateConversationRequest(BaseModel):
    # Le projet auquel rattacher la conversation ; aucun pour une simple discussion.
    project_id: uuid.UUID | None = None


class Source(BaseModel):
    """Un extrait de document retrouvé pour répondre (RAG)."""

    document_id: uuid.UUID
    document_name: str
    page: int | None = None
    content: str
    # Similarité cosinus avec la question : proche de 1 = même sens.
    score: float


class AttachmentInfo(BaseModel):
    """Un fichier joint à une conversation."""

    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    conversation_id: uuid.UUID | None = None
    name: str
    # Chemin dans le dossier joint (« app/src/main.py ») ; None pour un fichier joint seul.
    path: str | None = None
    # Une image (image/png…) s'affiche, et part telle quelle aux modèles qui savent la lire.
    content_type: str
    size_bytes: int
    # processing : lecture en cours ; ready : utilisable ; error : voir `error`.
    status: Literal["processing", "ready", "error"]
    error: str | None = None
    chunk_count: int
    # Le message qui l'a envoyé ; None tant qu'il attend dans la zone de saisie.
    message_id: uuid.UUID | None = None
    created_at: datetime


class FileDiff(BaseModel):
    """Ce qu'une écriture de l'agent change dans un fichier, présenté comme un `git diff`."""

    path: str
    # Le fichier n'existait pas encore.
    created: bool = False
    added: int
    removed: int
    # Les blocs de changements (« hunks ») : un en-tête « @@ -3,4 +3,6 @@ » (où commence le
    # bloc, et sur combien de lignes, avant et après), puis chaque ligne, préfixée par « + »
    # (ajoutée), « - » (retirée) ou une espace (contexte inchangé, pour se repérer).
    lines: list[str]
    # Trop long pour être montré en entier : seul le début l'est.
    truncated: bool = False


class AgentStep(BaseModel):
    """Un appel d'outil de l'agent, tel qu'on l'affiche et l'enregistre."""

    id: str
    name: str
    # Résumé court affiché dans l'interface : read_file(src/api.ts)
    summary: str
    # done : exécuté ; error : l'outil a échoué ; denied : l'utilisateur a refusé.
    status: Literal["done", "error", "denied"]
    output: str
    # Ce que l'action change, fichier par fichier (ou aurait changé, si elle a été refusée) :
    # un fichier pour write_file et edit_file, tous ceux du commit pour git_commit.
    diffs: list[FileDiff] | None = None
    # L'ancien format, un seul fichier : les réponses enregistrées avant `diffs` le gardent.
    diff: FileDiff | None = None
    # La longueur du texte de la réponse au moment de l'appel ; absent des anciennes réponses.
    at: int | None = None


class ApprovalRequest(BaseModel):
    """La réponse de l'utilisateur à l'agent : une autorisation, ou la réponse à sa question."""

    # Pour une action : once (cette fois), always (pour toute la conversation : l'outil, ou
    # le dossier hors du projet qu'il demandait) ou deny. Pour une question de l'agent
    # (ask_user) : answer, avec le texte choisi.
    decision: Literal["once", "always", "deny", "answer"]
    answer: str | None = Field(default=None, max_length=4000)

    @model_validator(mode="after")
    def an_answer_needs_text(self) -> Self:
        if self.decision == "answer" and not (self.answer or "").strip():
            raise ValueError("An answer needs some text")
        return self


class StoredMessage(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    role: Literal["user", "assistant"]
    content: str
    reasoning: str | None = None
    provider: str | None = None
    model: str | None = None
    metrics: dict[str, Any] | None = None
    error: str | None = None
    stopped: bool = False
    sources: list[Source] | None = None
    # Les outils utilisés par l'agent pour produire cette réponse.
    steps: list[AgentStep] | None = None
    task: str | None = None
    rating: int | None = None
    rating_reason: str | None = None
    # Fichiers écrits par l'agent dans cette réponse et pas encore annulés.
    changes: int = 0
    # Les fichiers joints à ce message (messages de l'utilisateur).
    attachments: list[AttachmentInfo] = Field(default_factory=list)
    created_at: datetime


class RevertConflict(BaseModel):
    path: str
    reason: str


class RevertResult(BaseModel):
    """Les fichiers remis comme avant, et ceux laissés tels quels (modifiés depuis…)."""

    restored: list[str]
    conflicts: list[RevertConflict]


class ConversationDetail(ConversationSummary):
    messages: list[StoredMessage]
    # La conversation compactée : le résumé envoyé au modèle à la place des messages jusqu'à
    # `summary_until` (inclus), qui restent affichés.
    summary: str | None = None
    summary_until: uuid.UUID | None = None


class CompactRequest(BaseModel):
    """Le modèle qui écrit le résumé : en général, celui de la conversation."""

    provider: str = Field(min_length=1)
    model: str = Field(min_length=1)


class CompactResult(BaseModel):
    summary: str
    summary_until: uuid.UUID
    # Messages résumés par ce compactage (sans compter ceux d'un résumé précédent).
    summarized: int


class SendMessageRequest(BaseModel):
    provider: str = Field(min_length=1)
    model: str = Field(min_length=1)
    content: str = Field(min_length=1)
    # Les fichiers joints à ce message : déjà importés dans la conversation, et prêts.
    attachment_ids: list[uuid.UUID] = Field(default_factory=list, max_length=500)
    # Mode agent : le modèle peut lire et modifier les fichiers du projet avec ses outils.
    agent: bool = False
    # Refaire la dernière réponse : le dernier message de l'utilisateur repart (le contenu
    # envoyé est ignoré), avec ce modèle, et les réponses qui le suivaient sont effacées.
    regenerate: bool = False


# --- Projets et dossier de travail ---


class LinkedFolder(BaseModel):
    # Absolu.
    path: str
    # False si le dossier a disparu depuis.
    available: bool


class ProjectOut(BaseModel):
    id: uuid.UUID
    name: str
    # Le chemin absolu du dossier (l'enregistré tel quel s'il a disparu).
    path: str
    created_at: datetime
    # False si le dossier a disparu depuis (déplacé, renommé, supprimé).
    available: bool
    git_branch: str | None = None
    # Le fichier de consignes transmis au modèle (AGENTS.md ou CLAUDE.md), s'il y en a un.
    instructions_file: str | None = None
    # Les dossiers liés, ouverts à l'agent dans toutes les conversations du projet.
    linked_folders: list[LinkedFolder] = []


class LinkFolderRequest(BaseModel):
    # Relatif au dossier atteignable, comme les chemins du navigateur de dossiers.
    path: str


class CreateProjectRequest(BaseModel):
    # Relatif au dossier atteignable, comme les chemins du navigateur de dossiers.
    path: str
    # Par défaut : le nom du dossier.
    name: str | None = Field(default=None, max_length=200)


class FolderInfo(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    name: str
    path: str
    is_git: bool


class DirectoryListing(BaseModel):
    # Le dossier atteignable, tel que le voit le serveur (votre dossier personnel).
    root: str
    # Le dossier listé, relatif au dossier atteignable ("" pour la racine).
    path: str
    # Le dossier parent, ou None à la racine.
    parent: str | None
    directories: list[FolderInfo]


# --- Comparaisons enregistrées ---

# pending : pas encore lancée ; running : en cours ; puis done, error ou stopped.
ResultState = Literal["pending", "running", "done", "error", "stopped"]


class Contender(BaseModel):
    provider: str = Field(min_length=1)
    model: str = Field(min_length=1)


class CreateComparisonRequest(BaseModel):
    prompt: str = Field(min_length=1)
    contenders: list[Contender] = Field(min_length=2, max_length=4)


class ComparisonResultOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    position: int
    provider: str
    model: str
    state: ResultState
    content: str
    reasoning: str | None = None
    metrics: dict[str, Any] | None = None
    error: str | None = None
    # La note du juge, de 1 à 10, et ce qu'il en dit ({strengths, weaknesses}).
    judge_score: float | None = None
    judge_notes: dict[str, str] | None = None


class Judgement(BaseModel):
    """Le verdict du juge sur une comparaison."""

    provider: str
    model: str
    # La position de la meilleure réponse, et le résumé du juge.
    best_position: int | None = None
    summary: str = ""
    # Le juge était l'un des modèles comparés : il a pu se favoriser.
    self_judged: bool = False
    judged_at: datetime


class JudgeRequest(BaseModel):
    provider: str = Field(min_length=1)
    model: str = Field(min_length=1)


class ComparisonSummary(BaseModel):
    id: uuid.UUID
    prompt: str
    created_at: datetime
    models: list[str]


class ComparisonDetail(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    prompt: str
    task: str | None = None
    judgement: Judgement | None = None
    created_at: datetime
    results: list[ComparisonResultOut]


# --- Dictée ---


class VoiceStatus(BaseModel):
    available: bool
    model: str


class TranscriptOut(BaseModel):
    text: str
    language: str | None = None
    duration_s: float


# --- Banc d'essai ---

CheckKind = Literal["none", "contains", "regex"]


class BenchCaseIn(BaseModel):
    """Une question du banc, et comment vérifier la réponse sans modèle quand c'est possible."""

    prompt: str = Field(min_length=1, max_length=20_000)
    # contains : chaque ligne de check_value doit figurer dans la réponse (sans tenir compte
    # des majuscules) ; regex : check_value doit y être trouvée ; none : seul le juge note.
    check_kind: CheckKind = "none"
    check_value: str | None = Field(default=None, max_length=5_000)
    reference: str | None = Field(default=None, max_length=20_000)

    @model_validator(mode="after")
    def a_check_needs_a_value(self) -> Self:
        if self.check_kind != "none" and not (self.check_value or "").strip():
            raise ValueError("This check needs a value")
        if self.check_kind == "regex":
            try:
                regex.compile(self.check_value or "")
            except regex.error as exc:
                raise ValueError(f"Invalid regular expression: {exc}") from exc
        return self


class BenchCaseOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    prompt: str
    task: str | None = None
    check_kind: CheckKind
    check_value: str | None = None
    reference: str | None = None
    created_at: datetime


class BenchRunRequest(BaseModel):
    provider: str = Field(min_length=1)
    model: str = Field(min_length=1)
    # Facultatif : un juge note aussi chaque réponse (plus lent, mais voit ce qu'un test rate).
    judge_provider: str | None = None
    judge_model: str | None = None
    label: str | None = Field(default=None, max_length=200)


class BenchResultOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    case_id: uuid.UUID
    content: str
    metrics: dict[str, Any] | None = None
    error: str | None = None
    passed: bool | None = None
    judge_score: float | None = None
    judge_notes: dict[str, str] | None = None


class BenchRunOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    provider: str
    model: str
    judge_provider: str | None = None
    judge_model: str | None = None
    label: str | None = None
    state: Literal["running", "done", "stopped", "error"]
    error: str | None = None
    created_at: datetime
    finished_at: datetime | None = None
    results: list[BenchResultOut] = Field(default_factory=list)


class BenchOverview(BaseModel):
    cases: list[BenchCaseOut]
    # Les passages les plus récents d'abord.
    runs: list[BenchRunOut]


# --- Événements émis par un fournisseur pendant qu'il streame une réponse ---


class TokenEvent(BaseModel):
    """Un morceau de la réponse finale."""

    type: Literal["token"] = "token"
    content: str


class ReasoningEvent(BaseModel):
    """Un morceau de la « réflexion » du modèle.

    Concerne les modèles de raisonnement, comme Qwen3 ou DeepSeek-R1.
    """

    type: Literal["reasoning"] = "reasoning"
    content: str


class ToolCallEvent(BaseModel):
    """Le modèle demande à utiliser un outil."""

    type: Literal["tool_call"] = "tool_call"
    id: str
    name: str
    # Les arguments tels que le modèle les a écrits : du JSON, parfois mal formé.
    arguments: str


class UsageEvent(BaseModel):
    """Décompte des tokens, envoyé une seule fois à la fin du stream."""

    type: Literal["usage"] = "usage"
    prompt_tokens: int
    completion_tokens: int


StreamEvent = TokenEvent | ReasoningEvent | UsageEvent | ToolCallEvent
