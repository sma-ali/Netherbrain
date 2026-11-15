import { useCallback, useEffect, useRef, useState, type RefObject } from "react"

import { cycle, findOffsets } from "@/lib/find"

// Les noms des surlignages, stylés dans globals.css (::highlight).
const ALL = "find-match"
const CURRENT = "find-current"

/** Le surlignage du navigateur (CSS Custom Highlight API), absent des plus anciens. */
function highlights(): HighlightRegistry | null {
  return typeof CSS !== "undefined" && "highlights" in CSS ? CSS.highlights : null
}

/** Les passages qui contiennent `query` dans le texte affiché sous `root`. */
function rangesIn(root: HTMLElement, query: string): Range[] {
  const ranges: Range[] = []
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const text = node.textContent ?? ""
    for (const at of findOffsets(text, query)) {
      const range = document.createRange()
      range.setStart(node, at)
      range.setEnd(node, at + query.length)
      ranges.push(range)
    }
  }
  return ranges
}

/**
 * Chercher dans la conversation affichée, comme Ctrl+F : chaque passage trouvé est surligné,
 * le résultat courant est centré dans `container`. Rien n'est modifié dans le texte affiché
 * (React le garde) : le navigateur peint le surlignage par-dessus. `content` : ce qui change
 * quand la conversation change (les messages), pour relancer la recherche.
 */
export function useFindInConversation(
  container: RefObject<HTMLElement | null>,
  query: string,
  content: unknown,
) {
  const [ranges, setRanges] = useState<Range[]>([])
  const [index, setIndex] = useState(0)
  const lastQuery = useRef("")
  // Centrer la vue seulement à la demande (nouvelle recherche, ↑ ↓) : pas à chaque morceau
  // d'une réponse qui s'écrit, qui ramènerait sans cesse l'écran sur le résultat.
  const reveal = useRef(false)

  // Les passages trouvés, recalculés quand la recherche ou la conversation change.
  // Au prochain affichage : le texte des messages vient d'être rendu.
  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      const root = container.current
      const found = root && query ? rangesIn(root, query) : []
      setRanges(found)
      // Une nouvelle recherche repart du premier résultat ; une réponse qui s'écrit garde le
      // résultat courant.
      const fresh = query !== lastQuery.current
      if (fresh) reveal.current = true
      setIndex((current) => (fresh ? 0 : Math.min(current, Math.max(found.length - 1, 0))))
      lastQuery.current = query
    })
    return () => cancelAnimationFrame(frame)
  }, [container, query, content])

  // Le surlignage, et le résultat courant ramené au milieu de la vue.
  useEffect(() => {
    const registry = highlights()
    const current = ranges[index]
    if (registry) {
      registry.set(ALL, new Highlight(...ranges))
      registry.set(CURRENT, current ? new Highlight(current) : new Highlight())
    }
    const root = container.current
    if (current && root && reveal.current) {
      reveal.current = false
      const box = current.getBoundingClientRect()
      const view = root.getBoundingClientRect()
      if (box.top < view.top || box.bottom > view.bottom) {
        root.scrollBy({ top: box.top - view.top - view.height / 2 })
      }
    }
    return () => {
      registry?.delete(ALL)
      registry?.delete(CURRENT)
    }
  }, [container, ranges, index])

  const step = useCallback(
    (direction: 1 | -1) => {
      reveal.current = true
      setIndex((i) => cycle(i, ranges.length, direction))
    },
    [ranges.length],
  )
  const next = useCallback(() => step(1), [step])
  const previous = useCallback(() => step(-1), [step])

  return { count: ranges.length, index, next, previous }
}
