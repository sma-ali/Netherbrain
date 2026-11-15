import { useEffect, useState } from "react"

import { searchConversations, type ConversationMatch } from "@/lib/api"

// On attend que la saisie se pose avant d'interroger l'API.
const DEBOUNCE_MS = 250

export type SearchState =
  | { status: "idle" }
  | { status: "searching" }
  | { status: "ready"; results: ConversationMatch[] }
  | { status: "error" }

// La réponse reçue, avec la recherche à laquelle elle répond.
type Answer = { query: string } & ({ status: "ready"; results: ConversationMatch[] } | { status: "error" })

/**
 * La recherche dans l'historique (titres et contenu des messages). `refreshKey` : la liste des
 * conversations ; quand elle change (renommage, suppression), la recherche est relancée.
 */
export function useConversationSearch(query: string, refreshKey: unknown): SearchState {
  const [answer, setAnswer] = useState<Answer | null>(null)
  const trimmed = query.trim()

  useEffect(() => {
    if (!trimmed) return
    const controller = new AbortController()
    const timer = setTimeout(() => {
      searchConversations(trimmed, controller.signal)
        .then((results) => setAnswer({ query: trimmed, status: "ready", results }))
        .catch(() => {
          if (!controller.signal.aborted) setAnswer({ query: trimmed, status: "error" })
        })
    }, DEBOUNCE_MS)
    return () => {
      clearTimeout(timer)
      controller.abort()
    }
  }, [trimmed, refreshKey])

  if (!trimmed) return { status: "idle" }
  // Une réponse à une autre recherche n'est jamais montrée ; après un renommage, la même
  // recherche garde ses résultats affichés pendant qu'elle se relance.
  if (answer?.query !== trimmed) return { status: "searching" }
  return answer.status === "ready" ? { status: "ready", results: answer.results } : answer
}
