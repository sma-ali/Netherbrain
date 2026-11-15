/** La dictée écrite dans la zone de saisie, comme dans Claude Code : au curseur. */

/** Le texte saisi, coupé à l'endroit où la dictée s'insère. */
export type DictationParts = {
  before: string
  /** Le texte dicté, entouré des espaces qui le séparent de ses voisins. */
  inserted: string
  after: string
}

/**
 * Coupe `current` au curseur `at` et y place `text`, avec une espace de chaque côté quand le
 * voisin n'en a pas déjà une (ni retour à la ligne). Un curseur hors du texte va à la fin.
 */
export function dictationParts(current: string, text: string, at: number): DictationParts {
  const cut = Math.min(Math.max(at, 0), current.length)
  const before = current.slice(0, cut)
  const after = current.slice(cut)
  if (!text) return { before, inserted: "", after }
  const spaceBefore = before !== "" && !/\s$/.test(before) ? " " : ""
  const spaceAfter = after !== "" && !/^\s/.test(after) ? " " : ""
  return { before, inserted: `${spaceBefore}${text}${spaceAfter}`, after }
}

/** Le texte une fois la dictée insérée, et le curseur placé juste après elle. */
export function insertDictation(
  current: string,
  text: string,
  at: number,
): { value: string; caret: number } {
  const { before, inserted, after } = dictationParts(current, text, at)
  // Le curseur suit le texte dicté, pas l'espace ajoutée devant le texte suivant.
  const caret = before.length + inserted.trimEnd().length
  return { value: before + inserted + after, caret }
}
