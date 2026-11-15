import { describe, expect, it } from "vitest"

import { upToLastQuestion } from "./history"

describe("upToLastQuestion", () => {
  it("coupe les réponses qui suivent la dernière question", () => {
    const messages = [
      { role: "user", id: 1 },
      { role: "assistant", id: 2 },
      { role: "user", id: 3 },
      { role: "assistant", id: 4 },
    ]
    expect(upToLastQuestion(messages).map((m) => m.id)).toEqual([1, 2, 3])
  })

  it("laisse une conversation sans question telle quelle", () => {
    expect(upToLastQuestion([{ role: "assistant" }])).toHaveLength(1)
  })
})
