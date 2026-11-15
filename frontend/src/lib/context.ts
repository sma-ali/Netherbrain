import type { ChatMetrics } from "@/lib/api"

// Au-delà, la conversation est compactée avant d'envoyer le message suivant : la réponse
// et ce message doivent encore tenir dans la fenêtre.
export const AUTO_COMPACT_RATIO = 0.8

export interface ContextUsage {
  used: number
  window: number
  ratio: number
}

/**
 * La place prise dans la fenêtre du modèle : ce que la dernière réponse a reçu (prompt) et
 * écrit, mesuré par le fournisseur. Inconnue sans fenêtre ou sans réponse mesurée.
 */
export function contextUsage(
  messages: { role: string; metrics?: ChatMetrics }[],
  window: number | null | undefined,
): ContextUsage | null {
  if (!window) return null
  const last = messages.findLast((message) => message.role === "assistant" && message.metrics)
  const prompt = last?.metrics?.prompt_tokens
  if (!prompt) return null
  const used = prompt + (last.metrics?.completion_tokens ?? 0)
  return { used, window, ratio: Math.min(1, used / window) }
}
