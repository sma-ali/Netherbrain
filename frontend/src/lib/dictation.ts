/** La dictée écrite dans la zone de saisie, comme dans Claude Code. */

/** Le texte dicté s'ajoute à la suite de ce qui est déjà saisi, séparé par une espace. */
export function joinDictation(current: string, text: string): string {
  if (!text) return current
  return current.trim() ? `${current.trimEnd()} ${text}` : text
}

/**
 * Ce que montre la zone de saisie pendant qu'on parle : le texte saisi, puis l'aperçu de ce
 * que Whisper entend. `truncated` : l'aperçu ne couvre plus que la fin de l'enregistrement.
 */
export function dictationView(current: string, preview: string, truncated: boolean): string {
  if (!preview) return current
  return joinDictation(current, truncated ? `… ${preview}` : preview)
}
