import type { AgentQuality, ModelQuality, RatingReason } from "@/lib/api"

export const TASK_LABELS: Record<string, string> = {
  code: "Code",
  reasoning: "Reasoning",
  writing: "Writing",
  summary: "Long documents",
  chat: "Conversation",
  vision: "Images",
  agent: "Agent",
  multilingual: "Languages",
}

export const REASON_LABELS: Record<RatingReason, string> = {
  wrong: "wrong",
  made_up: "made things up",
  incomplete: "incomplete",
  off_topic: "off topic",
  slow: "too slow",
}

/** La part des appels d'outils réussis, refus exclus ; null avec trop peu d'appels. */
export function agentSuccess(agent: AgentQuality | null): number | null {
  if (!agent) return null
  const attempted = agent.tool_calls - agent.tool_denied
  if (attempted <= 0) return null
  return (attempted - agent.tool_errors) / attempted
}

export const percent = (value: number) => `${Math.round(value * 100)}%`

/** Les raisons des 👎, de la plus fréquente à la moins fréquente : « wrong ×3, slow ×1 ». */
export function topReasons(model: ModelQuality): string {
  return Object.entries(model.reasons)
    .sort(([, a], [, b]) => (b ?? 0) - (a ?? 0))
    .map(([reason, count]) => `${REASON_LABELS[reason as RatingReason] ?? reason} ×${count}`)
    .join(", ")
}
