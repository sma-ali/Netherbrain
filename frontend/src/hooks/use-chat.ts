import { useCallback, useRef, useState } from "react"

import {
  approveTool,
  createConversation,
  compactConversation,
  revertChanges,
  type RevertResult,
  getConversation,
  streamChat,
  streamMessage,
  type AgentStep,
  type ChatEvent,
  type ChatMetrics,
  type ConversationDetail,
  type ModelInfo,
  rateMessage,
  type Rating,
  type RatingReason,
  type Source,
  type StoredMessage,
  type ToolDecision,
} from "@/lib/api"
import { fromAttachmentInfo, type AttachmentItem } from "@/lib/attachments"
import { upToLastQuestion } from "@/lib/history"

export interface UIMessage {
  id: string
  role: "user" | "assistant"
  content: string
  reasoning?: string
  model?: ModelInfo
  metrics?: ChatMetrics
  error?: string
  stopped?: boolean
  // Passages de fichiers retrouvés pour répondre (RAG), et avertissement éventuel.
  sources?: Source[]
  sourcesWarning?: string
  // Les outils utilisés par l'agent, dans l'ordre où il les a demandés.
  steps?: AgentStep[]
  // Les fichiers joints au message (messages de l'utilisateur).
  attachments?: AttachmentItem[]
  // L'identifiant de la réponse enregistrée (connu dès le début du stream), et votre avis.
  serverId?: string
  rating?: Rating | null
  ratingReason?: RatingReason | null
  // L'heure de la demande (réponse en cours) : la ligne d'activité en tire le temps écoulé.
  startedAt?: number
  // Écritures de l'agent encore annulables ; absent pendant la session : déduit des étapes.
  changes?: number
}

export type ChatStatus = "idle" | "streaming"

interface UseChatOptions {
  /** Enregistrer la conversation côté serveur ; false quand l'historique est indisponible. */
  persist: boolean
  /** Appelé quand une conversation a été créée ou modifiée côté serveur. */
  onSaved: () => void
}

interface SendOptions {
  /** Le projet d'une nouvelle conversation ; ignoré si la conversation existe déjà. */
  projectId?: string | null
  /** Mode agent : le modèle peut lire et modifier les fichiers du projet. */
  agent?: boolean
  /** Les fichiers joints au message, déjà envoyés et lus par le serveur. */
  attachments?: AttachmentItem[]
  /** Refaire la dernière réponse : `content` est alors le dernier message, déjà envoyé. */
  regenerate?: boolean
}

/** Remplace un appel d'outil dans la liste, sans toucher aux autres. */
function updateStep(
  steps: AgentStep[] | undefined,
  id: string,
  changes: Partial<AgentStep>,
): AgentStep[] {
  return (steps ?? []).map((step) => (step.id === id ? { ...step, ...changes } : step))
}

/** La conversation affichée : ses messages, l'envoi et l'arrêt d'une réponse streamée. */
export function useChat({ persist, onSaved }: UseChatOptions) {
  const [conversationId, setConversationId] = useState<string | null>(null)
  const [messages, setMessages] = useState<UIMessage[]>([])
  const [status, setStatus] = useState<ChatStatus>("idle")
  // Conversation compactée : le résumé, et le dernier message qu'il remplace auprès du modèle.
  const [summary, setSummary] = useState<{ text: string; until: string } | null>(null)
  // Les réponses mesurées avant un compactage ne disent plus rien de la place prise : la jauge
  // ne regarde que celles venues après ce rang.
  const [measuredFrom, setMeasuredFrom] = useState(0)
  const [compacting, setCompacting] = useState(false)
  const abortRef = useRef<AbortController | null>(null)
  // La dernière conversation demandée : ignore les réponses arrivées trop tard
  // si l'utilisateur a cliqué entre-temps sur une autre (« race condition »).
  const requestedRef = useRef<string | null>(null)
  // La conversation affichée, lisible sans attendre un nouveau rendu : joindre un fichier
  // puis envoyer aussitôt doit viser la même conversation.
  const conversationRef = useRef<string | null>(null)
  // La création en cours, partagée : plusieurs fichiers joints d'un coup n'en créent qu'une.
  const creatingRef = useRef<Promise<string> | null>(null)

  const select = useCallback((id: string | null) => {
    conversationRef.current = id
    requestedRef.current = id
    setConversationId(id)
  }, [])

  /** La conversation affichée, créée si besoin : au premier message ou au premier fichier. */
  const ensureConversation = useCallback(
    (projectId: string | null = null): Promise<string> => {
      if (conversationRef.current !== null) return Promise.resolve(conversationRef.current)
      creatingRef.current ??= createConversation(projectId)
        .then((conversation) => {
          select(conversation.id)
          return conversation.id
        })
        .finally(() => {
          creatingRef.current = null
        })
      return creatingRef.current
    },
    [select],
  )

  const send = useCallback(
    async (
      content: string,
      model: ModelInfo,
      { projectId = null, agent = false, attachments = [], regenerate = false }: SendOptions = {},
    ) => {
      const userMessage: UIMessage = {
        id: crypto.randomUUID(),
        role: "user",
        content,
        attachments,
      }
      const assistantId = crypto.randomUUID()

      const answer: UIMessage = {
        id: assistantId,
        role: "assistant",
        content: "",
        model,
        startedAt: Date.now(),
      }
      // Refaire : on garde tout jusqu'au dernier message de l'utilisateur, la nouvelle réponse
      // remplace celles qui suivaient.
      const asked = upToLastQuestion(messages)
      setMessages((prev) =>
        regenerate ? [...upToLastQuestion(prev), answer] : [...prev, userMessage, answer],
      )

      const patchAnswer = (update: (message: UIMessage) => Partial<UIMessage>) =>
        setMessages((prev) =>
          prev.map((message) =>
            message.id === assistantId ? { ...message, ...update(message) } : message,
          ),
        )

      const controller = new AbortController()
      abortRef.current = controller
      setStatus("streaming")

      try {
        let events: AsyncGenerator<ChatEvent>
        if (persist) {
          // Le serveur garde l'historique : on n'envoie que le nouveau message.
          const id = await ensureConversation(projectId)
          events = streamMessage(id, model, content, controller.signal, {
            agent,
            attachmentIds: attachments.map((attachment) => attachment.id),
            regenerate,
          })
        } else {
          // Sans historique côté serveur, toute la conversation part à chaque requête
          // (les API de LLM sont sans état).
          const history = (regenerate ? asked : [...messages, userMessage])
            .filter((message) => message.content)
            .map(({ role, content }) => ({ role, content }))
          events = streamChat(model, history, controller.signal)
        }

        let announced = false
        for await (const event of events) {
          // Le premier événement prouve que le message est enregistré : la conversation
          // peut apparaître dans la barre latérale.
          if (persist && !announced) {
            announced = true
            onSaved()
          }
          switch (event.type) {
            case "start":
              patchAnswer(() => ({ serverId: event.messageId }))
              break
            case "sources":
              patchAnswer(() => ({
                sources: event.sources,
                sourcesWarning: event.warning ?? undefined,
              }))
              break
            case "reasoning":
              patchAnswer((m) => ({
                reasoning: (m.reasoning ?? "") + event.content,
              }))
              break
            case "token":
              patchAnswer((m) => ({ content: m.content + event.content }))
              break
            case "tool_call":
              patchAnswer((m) => ({
                steps: [
                  ...(m.steps ?? []),
                  {
                    id: event.id,
                    name: event.name,
                    summary: event.summary,
                    status: "running",
                    output: "",
                    at: m.content.length,
                  },
                ],
              }))
              break
            case "tool_request":
              // L'agent attend : le stream ne reprendra qu'après la réponse de l'utilisateur.
              patchAnswer((m) => ({
                steps: updateStep(m.steps, event.id, {
                  status: "asking",
                  kind: event.kind,
                  arguments: event.arguments,
                  question: event.question,
                  options: event.options,
                  diffs: event.diffs,
                  folder: event.folder,
                  sensitive: event.sensitive,
                  once_only: event.once_only,
                }),
              }))
              break
            case "tool_result":
              patchAnswer((m) => ({
                steps: updateStep(m.steps, event.id, {
                  status: event.status as AgentStep["status"],
                  output: event.output,
                  // Un appel autorisé d'avance n'a pas eu de demande : le diff arrive ici.
                  ...(event.diffs ? { diffs: event.diffs } : {}),
                }),
              }))
              break
            case "done":
              patchAnswer(() => ({ metrics: event.metrics }))
              break
            case "error":
              patchAnswer(() => ({ error: event.message }))
              break
          }
        }
      } catch (error) {
        if (controller.signal.aborted) {
          patchAnswer(() => ({ stopped: true }))
        } else {
          patchAnswer(() => ({
            error: error instanceof Error ? error.message : String(error),
          }))
        }
      } finally {
        abortRef.current = null
        setStatus("idle")
        if (persist) onSaved()
      }
    },
    [ensureConversation, messages, onSaved, persist],
  )

  /** Répond à l'agent : autoriser une fois ou toujours, refuser, ou répondre à sa question. */
  const approve = useCallback(async (callId: string, decision: ToolDecision, answer?: string) => {
    const id = conversationRef.current
    if (id === null) return

    const patchStep = (changes: Partial<AgentStep>) =>
      setMessages((prev) =>
        prev.map((message) =>
          message.steps
            ? {
                ...message,
                steps: updateStep(message.steps, callId, changes),
              }
            : message,
        ),
      )

    // La demande disparaît dès le clic ; le résultat arrivera par le stream.
    patchStep({ status: "running" })
    try {
      await approveTool(id, callId, decision, answer)
    } catch (error) {
      patchStep({
        status: "error",
        output: error instanceof Error ? error.message : String(error),
      })
    }
  }, [])

  /**
   * Annule les écritures de l'agent dans cette réponse et dans les suivantes. Les réponses
   * concernées n'ont plus rien à annuler, même si un fichier a été laissé (modifié depuis).
   */
  const revert = useCallback(
    async (localId: string): Promise<RevertResult | null> => {
      const id = conversationRef.current
      const index = messages.findIndex((message) => message.id === localId)
      const target = messages[index]
      if (id === null || !target?.serverId) return null
      const result = await revertChanges(id, target.serverId)
      setMessages((prev) =>
        prev.map((message, position) => (position >= index ? { ...message, changes: 0 } : message)),
      )
      return result
    },
    [messages],
  )

  /** Votre avis sur une réponse, affiché tout de suite puis enregistré. */
  const rate = useCallback(
    async (localId: string, rating: Rating | null, reason: RatingReason | null = null) => {
      const id = conversationRef.current
      const target = messages.find((message) => message.id === localId)
      if (id === null || !target?.serverId) return
      const patch = (changes: Partial<UIMessage>) =>
        setMessages((prev) =>
          prev.map((message) => (message.id === localId ? { ...message, ...changes } : message)),
        )
      const before = {
        rating: target.rating,
        ratingReason: target.ratingReason,
      }
      patch({ rating, ratingReason: rating === -1 ? reason : null })
      try {
        await rateMessage(id, target.serverId, rating, reason)
      } catch {
        patch(before) // l'avis n'a pas été enregistré : on remet l'ancien
      }
    },
    [messages],
  )

  const stop = useCallback(() => abortRef.current?.abort(), [])

  /** Ouvre une conversation ; rend son contenu, ou null si elle est introuvable ou dépassée. */
  const open = useCallback(
    async (id: string): Promise<ConversationDetail | null> => {
      abortRef.current?.abort()
      select(id)
      setMessages([])
      setSummary(null)
      setMeasuredFrom(0)
      try {
        const conversation = await getConversation(id)
        if (requestedRef.current !== id) return null
        setMessages(conversation.messages.map(toUIMessage))
        setSummary(
          conversation.summary && conversation.summary_until
            ? { text: conversation.summary, until: conversation.summary_until }
            : null,
        )
        return conversation
      } catch (error) {
        if (requestedRef.current !== id) return null
        const message = error instanceof Error ? error.message : String(error)
        setMessages([{ id: "load-error", role: "assistant", content: "", error: message }])
        return null
      }
    },
    [select],
  )

  const reset = useCallback(() => {
    abortRef.current?.abort()
    select(null)
    setMessages([])
    setSummary(null)
    setMeasuredFrom(0)
  }, [select])

  /**
   * Compacte la conversation : le modèle résume les anciens messages, qui ne lui seront plus
   * envoyés. false : rien à compacter. Lève une erreur si le résumé a échoué.
   */
  const compact = useCallback(
    async (model: ModelInfo): Promise<boolean> => {
      const id = conversationRef.current
      if (id === null) return false
      setCompacting(true)
      try {
        const result = await compactConversation(id, model)
        if (result === null || requestedRef.current !== id) return false
        setSummary({ text: result.summary, until: result.summary_until })
        setMeasuredFrom(messages.length)
        return true
      } finally {
        setCompacting(false)
      }
    },
    [messages.length],
  )

  return {
    revert,
    summary,
    measuredFrom,
    compacting,
    compact,
    conversationId,
    messages,
    status,
    send,
    stop,
    open,
    reset,
    approve,
    rate,
    ensureConversation,
  }
}

function toUIMessage(message: StoredMessage): UIMessage {
  return {
    id: message.id,
    role: message.role,
    content: message.content,
    reasoning: message.reasoning ?? undefined,
    model:
      message.provider && message.model
        ? { provider: message.provider, id: message.model }
        : undefined,
    metrics: message.metrics ?? undefined,
    error: message.error ?? undefined,
    stopped: message.stopped,
    sources: message.sources ?? undefined,
    steps: message.steps ?? undefined,
    attachments: (message.attachments ?? []).map(fromAttachmentInfo),
    serverId: message.id,
    rating: message.rating ?? null,
    ratingReason: message.rating_reason ?? null,
    changes: message.changes ?? 0,
  }
}
