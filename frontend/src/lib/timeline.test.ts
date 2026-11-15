import { describe, expect, it } from "vitest"

import type { AgentStep } from "./api"
import { timeline } from "./timeline"

const step = (id: string, at?: number): AgentStep => ({
  id,
  name: "read_file",
  summary: `read_file(${id})`,
  status: "done",
  output: "",
  at,
})

const kinds = (entries: ReturnType<typeof timeline>) =>
  entries.map((e) => (e.kind === "text" ? e.text : `[${e.step.id}]`))

describe("timeline", () => {
  it("intercale le texte et les outils dans l'ordre où ils sont venus", () => {
    const content = "Je lis le fichier.Corrigé."
    expect(kinds(timeline(content, [step("a", 18), step("b", 18)]))).toEqual([
      "Je lis le fichier.",
      "[a]",
      "[b]",
      "Corrigé.",
    ])
  })

  it("met avant le texte les étapes des anciennes réponses, sans position", () => {
    expect(kinds(timeline("Fini.", [step("a")]))).toEqual(["[a]", "Fini."])
  })

  it("ramène une position impossible dans le texte et saute les morceaux vides", () => {
    expect(kinds(timeline("Ok", [step("a", 99), step("b", 0)]))).toEqual(["Ok", "[a]", "[b]"])
    expect(kinds(timeline("", [step("a", 0)]))).toEqual(["[a]"])
  })
})
