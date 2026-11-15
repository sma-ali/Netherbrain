import { useCallback, useEffect, useRef, useState, type WheelEvent } from "react"

// À moins de ça du bas, on considère qu'on y est : on recolle à la réponse qui s'écrit.
const BOTTOM_PX = 24

/**
 * Suivre une réponse qui s'écrit, sans empêcher de remonter la lire.
 *
 * Avant, chaque token recollait la vue en bas : une molette de 80 px ne suffisait pas à
 * décrocher, et la vue revenait en bas avant même le prochain événement de défilement. Ici,
 * tout mouvement vers le haut décroche aussitôt (molette, barre, clavier, tactile) : un
 * défilement programmé ne va jamais vers le haut, il ne peut donc venir que de l'utilisateur.
 * Redescendre tout en bas, ou le bouton « Jump to latest », recolle.
 */
export function useStickToBottom<T>(content: T, empty: boolean) {
  const ref = useRef<HTMLElement>(null)
  const stick = useRef(true)
  const lastTop = useRef(0)
  const [atBottom, setAtBottom] = useState(true)

  const update = useCallback((value: boolean) => {
    stick.current = value
    setAtBottom(value)
  }, [])

  // Une conversation vide (nouvelle, ou en cours d'ouverture) repart collée en bas.
  const [wasEmpty, setWasEmpty] = useState(empty)
  if (empty !== wasEmpty) {
    setWasEmpty(empty)
    if (empty) setAtBottom(true)
  }

  useEffect(() => {
    if (empty) stick.current = true
    const el = ref.current
    if (!el || !stick.current) return
    el.scrollTop = el.scrollHeight
    lastTop.current = el.scrollTop
  }, [content, empty])

  const onScroll = useCallback(() => {
    const el = ref.current
    if (!el) return
    const movedUp = el.scrollTop < lastTop.current - 1
    lastTop.current = el.scrollTop
    const nearBottom = el.scrollHeight - el.scrollTop - el.clientHeight < BOTTOM_PX
    if (movedUp && !nearBottom) update(false)
    else if (nearBottom) update(true)
  }, [update])

  // La molette prévient avant le défilement : on décroche avant que le prochain token recolle.
  const onWheel = useCallback(
    (event: WheelEvent) => {
      if (event.deltaY < 0 && stick.current) update(false)
    },
    [update],
  )

  const jumpToBottom = useCallback(() => {
    const el = ref.current
    if (!el) return
    update(true)
    el.scrollTo({ top: el.scrollHeight, behavior: "smooth" })
  }, [update])

  return { ref, onScroll, onWheel, atBottom, jumpToBottom }
}
