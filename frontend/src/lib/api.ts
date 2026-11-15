import { SSEParser, type SSEMessage } from "@/lib/sse"

export const API_URL = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:8000"

export type Role = "system" | "user" | "assistant"

export interface ChatMessage {
  role: Role
  content: string
}

export interface ModelInfo {
  id: string
  provider: string
  // Sait appeler des outils : sans ça, pas de mode agent.
  tools?: boolean
  // Sait lire des images : sans ça, impossible de lui en envoyer.
  vision?: boolean
  // La fenêtre de contexte vraiment utilisée, en tokens ; absente si on ne la connaît pas.
  context_window?: number | null
}

export interface ProviderStatus {
  name: string
  // Modèles exécutés sur la machine de l'utilisateur : ils se partagent le GPU.
  local: boolean
  available: boolean
  error: string | null
}

export interface ModelsResponse {
  models: ModelInfo[]
  providers: ProviderStatus[]
}

export interface ChatMetrics {
  total_ms: number
  ttft_ms: number | null
  prompt_tokens?: number
  completion_tokens?: number
  tokens_per_second?: number | null
}

/** Un extrait de document retrouvé pour répondre (RAG). */
export interface Source {
  document_id: string
  document_name: string
  page: number | null
  content: string
  // Similarité cosinus avec la question : proche de 1 = même sens.
  score: number
}

/** Ce qu'une écriture de l'agent change dans un fichier, présenté comme un `git diff`. */
export interface FileDiff {
  path: string
  // Le fichier n'existait pas encore.
  created: boolean
  added: number
  removed: number
  // Les blocs : un en-tête « @@ -3,4 +3,6 @@ », puis les lignes préfixées par +, - ou une espace.
  lines: string[]
  // Trop long : seul le début est là.
  truncated: boolean
}

/** Un appel d'outil de l'agent : ce qu'il a demandé, et ce que ça a donné. */
export interface AgentStep {
  id: string
  name: string
  // Résumé court : read_file(src/api.ts)
  summary: string
  // running et asking n'existent que pendant la réponse ; le serveur renvoie les trois autres.
  status: "running" | "asking" | "done" | "error" | "denied"
  output: string
  // Les arguments de l'appel, envoyés quand il faut l'accord de l'utilisateur.
  arguments?: Record<string, unknown>
  // approval : l'agent demande une autorisation ; question : il pose une question (ask_user).
  kind?: "approval" | "question"
  question?: string
  options?: string[]
  // Le dossier hors du projet que l'appel veut ouvrir (chemin absolu) : « always » l'ouvre
  // pour toute la conversation.
  folder?: string
  // Un fichier de secrets (à lire, ou embarqué par un commit).
  sensitive?: boolean
  // L'accord ne vaut que cette fois, « always » n'est pas proposé : un secret, une commande
  // (elle peut tout lire), ou le dossier personnel entier.
  once_only?: boolean
  // Ce que l'action change, fichier par fichier, à relire avant d'autoriser : un fichier pour
  // write_file et edit_file, tous ceux du commit pour git_commit.
  diffs?: FileDiff[] | null
  // L'ancien format, un seul fichier, des réponses enregistrées avant `diffs`.
  diff?: FileDiff | null
  // Où l'appel tombe dans le texte de la réponse (sa longueur à ce moment) ; absent des
  // anciennes réponses, qui montrent alors les outils avant le texte.
  at?: number | null
}

// once, always, deny : pour une action ; answer : pour répondre à une question de l'agent.
export type ToolDecision = "once" | "always" | "deny" | "answer"

export type ChatEvent =
  // L'identifiant sous lequel la réponse sera enregistrée : de quoi la noter tout de suite.
  | { type: "start"; messageId: string }
  | { type: "sources"; sources: Source[]; warning: string | null }
  | { type: "reasoning"; content: string }
  | { type: "token"; content: string }
  | { type: "tool_call"; id: string; name: string; summary: string }
  | {
      type: "tool_request"
      id: string
      name: string
      summary: string
      kind: "approval" | "question"
      arguments?: Record<string, unknown>
      question?: string
      options?: string[]
      diffs?: FileDiff[]
      folder?: string
      sensitive?: boolean
      once_only?: boolean
    }
  | {
      type: "tool_result"
      id: string
      name: string
      summary: string
      status: string
      output: string
      diffs?: FileDiff[]
    }
  | { type: "done"; metrics: ChatMetrics }
  | { type: "error"; message: string }

// --- Catalogue des modèles ---

export interface ModelStats {
  answers: number
  avg_ttft_ms: number | null
  avg_tokens_per_second: number | null
}

export interface ModelCard {
  id: string
  provider: string
  local: boolean
  name: string
  description: string | null
  family: string | null
  parameters_b: number | null
  quantization: string | null
  size_bytes: number | null
  context_length: number | null
  // Parmi : reasoning, tools, vision, code, embedding.
  capabilities: string[]
  free: boolean | null
  stats: ModelStats | null
}

export interface CatalogResponse {
  models: ModelCard[]
  providers: ProviderStatus[]
  stats_available: boolean
}

// --- Conversations enregistrées ---

export interface ConversationSummary {
  id: string
  title: string | null
  // Le projet de la conversation ; null pour une simple discussion.
  project_id: string | null
  created_at: string
  updated_at: string
}

export interface StoredMessage {
  id: string
  role: "user" | "assistant"
  content: string
  reasoning: string | null
  provider: string | null
  model: string | null
  metrics: ChatMetrics | null
  error: string | null
  stopped: boolean
  sources: Source[] | null
  // Les outils utilisés par l'agent pour produire cette réponse.
  steps: AgentStep[] | null
  // Le type de tâche de la question, et votre avis sur la réponse.
  task?: string | null
  rating?: Rating | null
  rating_reason?: RatingReason | null
  // Fichiers écrits par l'agent dans cette réponse et pas encore annulés.
  changes?: number
  // Les fichiers joints à ce message (messages de l'utilisateur).
  attachments: AttachmentInfo[]
  created_at: string
}

export type Rating = 1 | -1
export type RatingReason = "wrong" | "slow" | "off_topic" | "made_up" | "incomplete"

/** Votre avis sur une réponse ; `rating` à null le retire. */
export interface RevertResult {
  restored: string[]
  conflicts: { path: string; reason: string }[]
}

/** Remet les fichiers écrits par l'agent dans cette réponse, et dans les suivantes. */
export async function revertChanges(
  conversationId: string,
  messageId: string,
): Promise<RevertResult> {
  const response = await request(
    `/api/conversations/${conversationId}/messages/${messageId}/revert`,
    { method: "POST" },
  )
  return response.json()
}

export async function rateMessage(
  conversationId: string,
  messageId: string,
  rating: Rating | null,
  reason: RatingReason | null = null,
): Promise<StoredMessage> {
  const response = await request(
    `/api/conversations/${conversationId}/messages/${messageId}/rating`,
    {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ rating, reason }),
    },
  )
  return response.json()
}

// --- Qualité mesurée ---

export interface TaskQuality {
  answers: number
  up: number
  down: number
  judged: number
  judge_avg: number | null
  score: number | null
}

export interface AgentQuality {
  runs: number
  failed_runs: number
  tool_calls: number
  tool_errors: number
  tool_denied: number
}

export interface ModelQuality {
  provider: string
  model: string
  answers: number
  rated_up: number
  rated_down: number
  reasons: Partial<Record<RatingReason, number>>
  tasks: Record<string, TaskQuality>
  agent: AgentQuality | null
  avg_tokens_per_second: number | null
}

export async function fetchModelsQuality(signal?: AbortSignal): Promise<ModelQuality[]> {
  const response = await request("/api/quality/models", { signal })
  return response.json()
}

export interface ConversationDetail extends ConversationSummary {
  messages: StoredMessage[]
  // Conversation compactée : le modèle reçoit ce résumé à la place des messages jusqu'à
  // summary_until (inclus), qui restent affichés.
  summary?: string | null
  summary_until?: string | null
}

export interface CompactResult {
  summary: string
  summary_until: string
  summarized: number
}

// --- Comparaisons enregistrées ---

export type ResultState = "pending" | "running" | "done" | "error" | "stopped"

export interface ComparisonResultData {
  id: string
  position: number
  provider: string
  model: string
  state: ResultState
  content: string
  reasoning: string | null
  metrics: ChatMetrics | null
  error: string | null
  // La note du juge (de 1 à 10) et ce qu'il en dit.
  judge_score?: number | null
  judge_notes?: { strengths: string; weaknesses: string } | null
}

export interface Judgement {
  provider: string
  model: string
  best_position: number | null
  summary: string
  // Le juge était l'un des modèles comparés : il a pu se favoriser.
  self_judged: boolean
  judged_at: string
}

export interface ComparisonSummary {
  id: string
  prompt: string
  created_at: string
  models: string[]
}

export interface ComparisonDetail {
  id: string
  prompt: string
  task?: string | null
  judgement?: Judgement | null
  created_at: string
  results: ComparisonResultData[]
}

/** Fait noter les réponses d'une comparaison terminée par un modèle juge. */
export async function judgeComparison(id: string, judge: ModelInfo): Promise<ComparisonDetail> {
  const response = await request(`/api/comparisons/${id}/judge`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ provider: judge.provider, model: judge.id }),
  })
  return response.json()
}

// --- Fichiers joints ---

/** Un fichier joint à une conversation. */
export interface AttachmentInfo {
  id: string
  conversation_id: string | null
  name: string
  // Chemin dans le dossier joint (« app/src/main.py ») ; null pour un fichier joint seul.
  path: string | null
  // Une image (image/png…) s'affiche, et part telle quelle aux modèles qui savent la lire.
  content_type: string
  size_bytes: number
  // processing : lecture en cours ; ready : utilisable ; error : voir `error`.
  status: "processing" | "ready" | "error"
  error: string | null
  chunk_count: number
  // Le message qui l'a envoyé ; null tant qu'il attend dans la zone de saisie.
  message_id: string | null
  created_at: string
}

// --- Projets et dossier de travail ---

export interface Project {
  id: string
  name: string
  // Le chemin absolu du dossier.
  path: string
  created_at: string
  // false si le dossier a disparu depuis (déplacé, renommé, supprimé).
  available: boolean
  git_branch: string | null
  // Le fichier de consignes transmis au modèle (AGENTS.md ou CLAUDE.md), s'il y en a un.
  instructions_file: string | null
  // Les dossiers liés : l'agent les lit sans demander dans toutes les conversations du projet.
  linked_folders: LinkedFolder[]
}

export interface LinkedFolder {
  // Absolu.
  path: string
  available: boolean
}

export interface FolderInfo {
  name: string
  path: string
  is_git: boolean
}

export interface DirectoryListing {
  // Le dossier atteignable (votre dossier personnel), tel que le voit le serveur.
  root: string
  // Le dossier listé, relatif au dossier atteignable ("" pour la racine).
  path: string
  parent: string | null
  directories: FolderInfo[]
}

// Définie avec le choix du modèle par défaut, et toujours importable d'ici.
export { modelKey } from "@/lib/models"

export async function fetchModels(signal?: AbortSignal): Promise<ModelsResponse> {
  const response = await request("/api/models", { signal })
  return response.json()
}

export async function fetchCatalog(signal?: AbortSignal): Promise<CatalogResponse> {
  const response = await request("/api/catalog", { signal })
  return response.json()
}

// --- Conversations ---

export async function listConversations(signal?: AbortSignal): Promise<ConversationSummary[]> {
  const response = await request("/api/conversations", { signal })
  return response.json()
}

/** Crée une conversation, rattachée au projet `projectId` s'il y en a un. */
export async function createConversation(
  projectId: string | null = null,
): Promise<ConversationSummary> {
  const response = await request("/api/conversations", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ project_id: projectId }),
  })
  return response.json()
}

export async function getConversation(id: string): Promise<ConversationDetail> {
  const response = await request(`/api/conversations/${id}`, {})
  return response.json()
}

/**
 * Fait résumer les anciens messages par ce modèle ; le dernier échange reste tel quel.
 * null : rien à compacter (un seul échange depuis le dernier résumé).
 */
export async function compactConversation(
  id: string,
  model: ModelInfo,
): Promise<CompactResult | null> {
  try {
    const response = await request(`/api/conversations/${id}/compact`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ provider: model.provider, model: model.id }),
    })
    return await response.json()
  } catch (error) {
    if (error instanceof ApiError && error.status === 409) return null
    throw error
  }
}

export async function deleteConversation(id: string): Promise<void> {
  await request(`/api/conversations/${id}`, { method: "DELETE" })
}

/** Renomme une conversation : le titre choisi n'est plus remplacé automatiquement. */
export async function renameConversation(id: string, title: string): Promise<ConversationSummary> {
  const response = await request(`/api/conversations/${id}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ title }),
  })
  return response.json()
}

/** Une conversation trouvée par la recherche ; `snippet` : le passage du message trouvé. */
export interface ConversationMatch extends ConversationSummary {
  snippet: string | null
}

/** Cherche dans les titres et le contenu des conversations. */
export async function searchConversations(
  query: string,
  signal?: AbortSignal,
): Promise<ConversationMatch[]> {
  const params = new URLSearchParams({ q: query })
  const response = await request(`/api/conversations/search?${params}`, { signal })
  return response.json()
}

/**
 * Envoie un message dans une conversation enregistrée : le serveur connaît déjà l'historique.
 * `attachmentIds` : les fichiers joints au message, déjà envoyés et lus par le serveur.
 * `agent` : le modèle peut lire et modifier les fichiers du projet.
 */
export async function* streamMessage(
  conversationId: string,
  model: ModelInfo,
  content: string,
  signal: AbortSignal,
  {
    attachmentIds = [],
    agent = false,
    regenerate = false,
  }: { attachmentIds?: string[]; agent?: boolean; regenerate?: boolean } = {},
): AsyncGenerator<ChatEvent> {
  const response = await request(`/api/conversations/${conversationId}/messages`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      provider: model.provider,
      model: model.id,
      content,
      attachment_ids: attachmentIds,
      agent,
      regenerate,
    }),
    signal,
  })
  yield* readEvents(response)
}

/** Répond à l'agent : autoriser ou refuser une action, ou répondre à sa question. */
export async function approveTool(
  conversationId: string,
  callId: string,
  decision: ToolDecision,
  answer?: string,
): Promise<void> {
  await request(`/api/conversations/${conversationId}/approvals/${callId}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ decision, answer: answer ?? null }),
  })
}

// --- Comparaisons ---

export async function listComparisons(signal?: AbortSignal): Promise<ComparisonSummary[]> {
  const response = await request("/api/comparisons", { signal })
  return response.json()
}

export async function createComparison(
  prompt: string,
  models: ModelInfo[],
): Promise<ComparisonDetail> {
  const response = await request("/api/comparisons", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      prompt,
      contenders: models.map((model) => ({
        provider: model.provider,
        model: model.id,
      })),
    }),
  })
  return response.json()
}

export async function getComparison(id: string): Promise<ComparisonDetail> {
  const response = await request(`/api/comparisons/${id}`, {})
  return response.json()
}

export async function deleteComparison(id: string): Promise<void> {
  await request(`/api/comparisons/${id}`, { method: "DELETE" })
}

/** Lance la réponse d'un modèle d'une comparaison enregistrée ; le serveur l'enregistre. */
export async function* streamComparisonResult(
  comparisonId: string,
  resultId: string,
  signal: AbortSignal,
): AsyncGenerator<ChatEvent> {
  const response = await request(`/api/comparisons/${comparisonId}/results/${resultId}/run`, {
    method: "POST",
    signal,
  })
  yield* readEvents(response)
}

// --- Fichiers joints ---

export async function listAttachments(
  conversationId: string,
  signal?: AbortSignal,
): Promise<AttachmentInfo[]> {
  const response = await request(`/api/conversations/${conversationId}/attachments`, { signal })
  return response.json()
}

/** Joint un fichier ; le serveur répond tout de suite et le lit en tâche de fond. */
export async function uploadAttachment(
  conversationId: string,
  file: File,
  path?: string,
): Promise<AttachmentInfo> {
  const body = new FormData()
  body.append("file", file)
  if (path) body.append("path", path)
  // Pas d'en-tête Content-Type : le navigateur l'écrit lui-même, avec la « boundary »
  // qui sépare les parties du formulaire.
  const response = await request(`/api/conversations/${conversationId}/attachments`, {
    method: "POST",
    body,
  })
  return response.json()
}

/** L'adresse d'une image jointe, pour l'afficher (balise <img>, lien vers l'original). */
export const attachmentUrl = (conversationId: string, id: string) =>
  `${API_URL}/api/conversations/${conversationId}/attachments/${id}/content`

export async function deleteAttachment(conversationId: string, id: string): Promise<void> {
  await request(`/api/conversations/${conversationId}/attachments/${id}`, {
    method: "DELETE",
  })
}

// --- Projets ---

export async function listProjects(signal?: AbortSignal): Promise<Project[]> {
  const response = await request("/api/projects", { signal })
  return response.json()
}

/** Crée un projet à partir d'un dossier, relatif au dossier atteignable ; son nom par défaut
 * est celui du dossier. */
export async function createProject(path: string, name?: string): Promise<Project> {
  const response = await request("/api/projects", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ path, name: name || null }),
  })
  return response.json()
}

/** Lie un dossier au projet (`path` relatif au dossier atteignable). */
export async function linkFolder(projectId: string, path: string): Promise<Project> {
  const response = await request(`/api/projects/${projectId}/folders`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ path }),
  })
  return response.json()
}

/** Délie un dossier (`path` absolu, tel que listé) ; le dossier n'est jamais touché. */
export async function unlinkFolder(projectId: string, path: string): Promise<Project> {
  const query = new URLSearchParams({ path })
  const response = await request(`/api/projects/${projectId}/folders?${query}`, {
    method: "DELETE",
  })
  return response.json()
}

/** Oublie un projet : ses conversations restent, son dossier n'est jamais touché. */
export async function deleteProject(id: string): Promise<void> {
  await request(`/api/projects/${id}`, { method: "DELETE" })
}

/** Les sous-dossiers de `path` dans le dossier atteignable ("" pour la racine). */
export async function listDirectories(
  path: string,
  signal?: AbortSignal,
): Promise<DirectoryListing> {
  const query = new URLSearchParams({ path })
  const response = await request(`/api/workspace/directories?${query}`, {
    signal,
  })
  return response.json()
}

// --- Conseiller de modèles ---

export type AdvisorTask =
  "code" | "reasoning" | "writing" | "summary" | "chat" | "vision" | "agent" | "multilingual"

/** Ce que la demande exige d'un modèle, tel que le serveur l'a compris. */
export interface Needs {
  tasks: AdvisorTask[]
  requires: ("vision" | "tools" | "long_context")[]
  priority: "quality" | "balanced" | "speed"
  local_only: boolean
}

export interface ModelPick {
  // best : le meilleur choix ; fastest : presque aussi bon, plus rapide ;
  // download : meilleur que ce qui est installé ; cloud : une alternative distante.
  role: "best" | "fastest" | "download" | "cloud"
  // null pour un modèle pas encore installé.
  provider: string | null
  model: string
  local: boolean
  // Utilisable tout de suite : installé, ou chez un fournisseur distant disponible.
  ready: boolean
  score: number
  reasons: string[]
  warnings: string[]
  pull_command: string | null
  // Le modèle retrouvé dans les benchmarks en ligne, s'il y en a un.
  benchmark: string | null
}

export interface BenchmarksStatus {
  source: string
  url: string
  // false sans clé d'API : le classement n'utilise que la grille écrite à la main.
  configured: boolean
  models: number
  fetched_at: string | null
  error: string | null
}

export interface Recommendation {
  query: string
  needs: Needs
  // Le modèle qui a compris la demande, ou « keywords ».
  understood_by: string
  picks: ModelPick[]
  benchmarks: BenchmarksStatus
  warnings: string[]
}

/**
 * Le podium des modèles adaptés à une demande décrite en une phrase.
 * `understand: false` : lecture par mots-clés, instantanée ; sinon un LLM lit la demande.
 */
export interface ModelSuggestion {
  provider: string
  model: string
  reasons: string[]
}

export interface ModelCheck {
  verdict: "ok" | "better" | "blocking"
  task: AdvisorTask
  message: string | null
  suggestion: ModelSuggestion | null
}

/** Le garde-fou du chat : le modèle choisi convient-il à ce message ? Sans LLM, donc rapide. */
export async function checkModel(
  model: ModelInfo,
  content: string,
  {
    agent = false,
    images = false,
    signal,
  }: { agent?: boolean; images?: boolean; signal?: AbortSignal },
): Promise<ModelCheck> {
  const response = await request("/api/advisor/check", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ provider: model.provider, model: model.id, content, agent, images }),
    signal,
  })
  return response.json()
}

export async function recommendModels(
  query: string,
  { understand = true, signal }: { understand?: boolean; signal?: AbortSignal } = {},
): Promise<Recommendation> {
  const response = await request("/api/advisor/recommend", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ query, understand }),
    signal,
  })
  return response.json()
}

export async function fetchBenchmarksStatus(signal?: AbortSignal): Promise<BenchmarksStatus> {
  const response = await request("/api/advisor/benchmarks", { signal })
  return response.json()
}

/** Met à jour les benchmarks en ligne tout de suite. */
export async function syncBenchmarks(): Promise<BenchmarksStatus> {
  const response = await request("/api/advisor/benchmarks/sync", {
    method: "POST",
  })
  return response.json()
}

// --- Mode sans historique ---

/** Envoie toute la conversation ; rien n'est enregistré côté serveur. */
export async function* streamChat(
  model: ModelInfo,
  messages: ChatMessage[],
  signal: AbortSignal,
): AsyncGenerator<ChatEvent> {
  const response = await request("/api/chat", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      provider: model.provider,
      model: model.id,
      messages,
    }),
    signal,
  })
  yield* readEvents(response)
}

/**
 * Lit la réponse SSE et renvoie les événements un par un.
 *
 * L'EventSource du navigateur ne gère que GET : le stream SSE est donc lu à la main
 * depuis le corps de la réponse de fetch.
 */
async function* readEvents(response: Response): AsyncGenerator<ChatEvent> {
  if (!response.body) throw new Error("The API returned an empty response")

  const parser = new SSEParser()
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader()
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) return
      for (const message of parser.feed(value)) {
        const event = toChatEvent(message)
        if (event) yield event
      }
    }
  } finally {
    // Ferme la connexion si l'appelant s'arrête avant la fin ; sans effet si le stream est fini.
    await reader.cancel().catch(() => {})
  }
}

function toChatEvent({ event, data }: SSEMessage): ChatEvent | null {
  const payload = JSON.parse(data)
  switch (event) {
    case "start":
      return { type: "start", messageId: payload.message_id }
    case "sources":
      return {
        type: "sources",
        sources: payload.sources,
        warning: payload.warning ?? null,
      }
    case "reasoning":
    case "token":
      return { type: event, content: payload.content }
    case "tool_call":
    case "tool_request":
    case "tool_result":
      return { type: event, ...payload }
    case "done":
      return { type: "done", metrics: payload }
    case "error":
      return { type: "error", message: payload.message }
    default:
      return null
  }
}

/** Une erreur renvoyée par l'API, avec son code HTTP. */
export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message)
  }
}

async function request(path: string, init: RequestInit): Promise<Response> {
  let response: Response
  try {
    response = await fetch(`${API_URL}${path}`, init)
  } catch (error) {
    if (init.signal?.aborted) throw error
    throw new Error(`Cannot reach the Netherbrain API at ${API_URL}`)
  }
  if (!response.ok) throw new ApiError(await errorMessage(response), response.status)
  return response
}

async function errorMessage(response: Response): Promise<string> {
  try {
    const body = await response.json()
    if (typeof body.detail === "string") return body.detail
  } catch {
    // Pas du JSON : on se rabat sur la ligne de statut.
  }
  return `HTTP ${response.status} ${response.statusText}`
}

// --- Banc d'essai ---

export type CheckKind = "none" | "contains" | "regex"

export interface BenchCaseInput {
  prompt: string
  check_kind: CheckKind
  check_value: string | null
  reference: string | null
}

export interface BenchCase extends BenchCaseInput {
  id: string
  task: string | null
  created_at: string
}

export interface BenchResult {
  id: string
  case_id: string
  content: string
  metrics: ChatMetrics | null
  error: string | null
  passed: boolean | null
  judge_score: number | null
  judge_notes: { strengths: string; weaknesses: string } | null
}

export interface BenchRun {
  id: string
  provider: string
  model: string
  judge_provider: string | null
  judge_model: string | null
  label: string | null
  state: "running" | "done" | "stopped" | "error"
  error: string | null
  created_at: string
  finished_at: string | null
  results: BenchResult[]
}

export interface BenchOverview {
  cases: BenchCase[]
  runs: BenchRun[]
}

export async function fetchBench(signal?: AbortSignal): Promise<BenchOverview> {
  const response = await request("/api/bench", { signal })
  return response.json()
}

/** Ajoute une question au banc, ou la modifie quand `id` est donné. */
export async function saveBenchCase(case_: BenchCaseInput, id?: string): Promise<BenchCase> {
  const response = await request(id ? `/api/bench/cases/${id}` : "/api/bench/cases", {
    method: id ? "PUT" : "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(case_),
  })
  return response.json()
}

export async function deleteBenchCase(id: string): Promise<void> {
  await request(`/api/bench/cases/${id}`, { method: "DELETE" })
}

export async function startBenchRun(
  model: ModelInfo,
  judge: ModelInfo | null,
  label: string | null,
): Promise<BenchRun> {
  const response = await request("/api/bench/runs", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      provider: model.provider,
      model: model.id,
      judge_provider: judge?.provider ?? null,
      judge_model: judge?.id ?? null,
      label,
    }),
  })
  return response.json()
}

export async function stopBenchRun(id: string): Promise<void> {
  await request(`/api/bench/runs/${id}/stop`, { method: "POST" })
}

export async function deleteBenchRun(id: string): Promise<void> {
  await request(`/api/bench/runs/${id}`, { method: "DELETE" })
}

// --- Dictée ---

export interface VoiceStatus {
  available: boolean
  model: string
}

export async function fetchVoiceStatus(signal?: AbortSignal): Promise<VoiceStatus> {
  const response = await request("/api/voice", { signal })
  return response.json()
}

/** Transcrit un enregistrement du micro, sur la machine (Whisper). */
/**
 * Transcrit un enregistrement. `draft` : aperçu pendant qu'on parle (rapide, dernières secondes
 * seulement), refusé avec une erreur 409 si une autre transcription tourne déjà.
 */
export async function transcribeAudio(
  audio: Blob,
  { signal, draft = false }: { signal?: AbortSignal; draft?: boolean } = {},
): Promise<string> {
  const form = new FormData()
  form.append("audio", audio, audio.type.includes("ogg") ? "dictee.ogg" : "dictee.webm")
  if (draft) form.append("draft", "true")
  const response = await request("/api/voice/transcribe", { method: "POST", body: form, signal })
  const body: { text: string } = await response.json()
  return body.text
}
