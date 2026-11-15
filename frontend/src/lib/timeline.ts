import type { AgentStep } from "@/lib/api"

export type TimelineEntry = { kind: "text"; text: string } | { kind: "step"; step: AgentStep }

/**
 * La réponse dans l'ordre où elle s'est écrite : le texte, coupé là où l'agent a appelé un
 * outil. Les étapes sans position (réponses enregistrées avant) passent avant le texte, comme
 * avant ; une position impossible est ramenée dans le texte.
 */
export function timeline(content: string, steps: AgentStep[] = []): TimelineEntry[] {
  const entries: TimelineEntry[] = []
  let cursor = 0
  const pushText = (end: number) => {
    const text = content.slice(cursor, end)
    if (text.trim()) entries.push({ kind: "text", text })
    cursor = Math.max(cursor, end)
  }
  for (const step of steps) {
    if (step.at != null) pushText(Math.min(Math.max(step.at, cursor), content.length))
    entries.push({ kind: "step", step })
  }
  pushText(content.length)
  return entries
}
