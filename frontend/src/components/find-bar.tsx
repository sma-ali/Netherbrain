"use client"

import { ChevronDown, ChevronUp, X } from "lucide-react"
import { useEffect, useRef } from "react"

interface FindBarProps {
  query: string
  onQueryChange: (query: string) => void
  count: number
  index: number
  onNext: () => void
  onPrevious: () => void
  onClose: () => void
}

/** La barre de recherche dans la conversation : Entrée suivant, Maj+Entrée précédent, Échap ferme. */
export function FindBar({
  query,
  onQueryChange,
  count,
  index,
  onNext,
  onPrevious,
  onClose,
}: FindBarProps) {
  const input = useRef<HTMLInputElement>(null)
  // Ctrl+F alors que la barre est déjà ouverte : on resélectionne la recherche.
  useEffect(() => {
    input.current?.focus()
    input.current?.select()
  }, [])

  const button =
    "rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground disabled:pointer-events-none disabled:opacity-40"
  return (
    <div
      role="search"
      className="flex items-center gap-1 rounded-md border bg-background py-0.5 pr-1 pl-2 focus-within:border-ring"
    >
      <input
        ref={input}
        data-find-input
        value={query}
        onChange={(event) => onQueryChange(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            event.preventDefault()
            if (event.shiftKey) onPrevious()
            else onNext()
          } else if (event.key === "Escape") {
            // Traité ici : Échap n'interrompt pas la réponse en cours.
            event.preventDefault()
            onClose()
          }
        }}
        placeholder="Find in this chat"
        aria-label="Find in this chat"
        className="w-36 bg-transparent text-sm outline-none placeholder:text-muted-foreground sm:w-48"
      />
      <span aria-live="polite" className="min-w-10 text-right text-xs text-muted-foreground tabular-nums">
        {query ? (count === 0 ? "0/0" : `${index + 1}/${count}`) : ""}
      </span>
      <button type="button" className={button} onClick={onPrevious} disabled={count === 0} aria-label="Previous match" title="Previous (Shift+Enter)">
        <ChevronUp className="size-4" />
      </button>
      <button type="button" className={button} onClick={onNext} disabled={count === 0} aria-label="Next match" title="Next (Enter)">
        <ChevronDown className="size-4" />
      </button>
      <button type="button" className={button} onClick={onClose} aria-label="Close the search" title="Close (Esc)">
        <X className="size-4" />
      </button>
    </div>
  )
}
