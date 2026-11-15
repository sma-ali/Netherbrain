/** La conversation jusqu'à la dernière question de l'utilisateur, incluse. */
export function upToLastQuestion<T extends { role: string }>(messages: T[]): T[] {
  const index = messages.findLastIndex((message) => message.role === "user")
  return index < 0 ? messages : messages.slice(0, index + 1)
}
