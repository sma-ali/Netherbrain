/** La recherche dans la conversation ouverte (Ctrl+F), sans tenir compte de la casse. */

/** Les positions de `query` dans `text`, sans chevauchement ; aucune pour une recherche vide. */
export function findOffsets(text: string, query: string): number[] {
  const needle = query.toLowerCase()
  const haystack = text.toLowerCase()
  // Quelques lettres changent de longueur en minuscules (İ) : les positions ne
  // correspondraient plus au texte affiché, on ne surligne rien plutôt que de travers.
  if (!needle || haystack.length !== text.length) return []
  const offsets: number[] = []
  for (let at = haystack.indexOf(needle); at !== -1; at = haystack.indexOf(needle, at + needle.length)) {
    offsets.push(at)
  }
  return offsets
}

/** Le résultat suivant (ou précédent, `step` = -1), en revenant au début après le dernier. */
export function cycle(index: number, count: number, step: 1 | -1): number {
  if (count === 0) return 0
  return (index + step + count) % count
}
