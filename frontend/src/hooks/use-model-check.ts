import { useEffect, useState } from "react"

import { checkModel, modelKey, type ModelCheck, type ModelInfo } from "@/lib/api"

// Le temps de finir sa phrase : le garde-fou ne s'exprime pas à chaque touche.
const DELAY_MS = 900
// En dessous, une demande ne dit pas encore ce qu'elle veut.
const MIN_CHARS = 15

/**
 * Le garde-fou du chat : pendant la saisie, prévient quand un autre modèle ferait nettement
 * mieux. Il ne change jamais de modèle lui-même. « Keep » le fait taire pour ce modèle et ce
 * type de tâche, jusqu'à la conversation suivante (`scope`).
 */
export function useModelCheck(
  model: ModelInfo | null,
  draft: string,
  { agent, images, scope }: { agent: boolean; images: boolean; scope: string | null },
) {
  // Le verdict, et le modèle qu'il concerne : changer de modèle rend l'ancien caduc.
  const [result, setResult] = useState<{ key: string; check: ModelCheck } | null>(null)
  const [kept, setKept] = useState<{ scope: string | null; keys: Set<string> }>({
    scope,
    keys: new Set(),
  })
  const text = draft.trim()
  const active = model !== null && text.length >= MIN_CHARS

  useEffect(() => {
    if (!active || model === null) return
    const controller = new AbortController()
    const timer = setTimeout(() => {
      checkModel(model, text, { agent, images, signal: controller.signal })
        .then((check) => setResult({ key: modelKey(model), check }))
        .catch(() => {
          // Le garde-fou est un confort : en cas d'échec, il se tait.
        })
    }, DELAY_MS)
    return () => {
      clearTimeout(timer)
      controller.abort()
    }
  }, [active, model, text, agent, images])

  // Une autre conversation : ce qu'on avait gardé ne vaut plus.
  const keys = kept.scope === scope ? kept.keys : new Set<string>()
  const check = result && model && result.key === modelKey(model) ? result.check : null
  const key = check && model ? `${modelKey(model)}:${check.task}` : null
  const visible =
    active && check?.verdict === "better" && check.suggestion && key !== null && !keys.has(key)
      ? check
      : null

  const keep = () => {
    if (key) setKept({ scope, keys: new Set([...keys, key]) })
  }
  return { check: visible, keep }
}
