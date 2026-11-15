import { describe, expect, it } from "vitest"

import { contextUsage } from "./context"

const answer = (prompt: number, completion = 0) => ({
  role: "assistant",
  metrics: { total_ms: 1, ttft_ms: 1, prompt_tokens: prompt, completion_tokens: completion },
})

describe("contextUsage", () => {
  it("additionne le prompt et la réponse de la dernière réponse mesurée", () => {
    const usage = contextUsage([answer(1000), { role: "user" }, answer(6000, 2000)], 16000)
    expect(usage).toEqual({ used: 8000, window: 16000, ratio: 0.5 })
  })

  it("ne sait rien sans fenêtre ni réponse mesurée", () => {
    expect(contextUsage([answer(1000)], null)).toBeNull()
    expect(contextUsage([{ role: "assistant" }], 16000)).toBeNull()
  })

  it("plafonne à 100 % une conversation déjà tronquée", () => {
    expect(contextUsage([answer(20000)], 16000)?.ratio).toBe(1)
  })
})
