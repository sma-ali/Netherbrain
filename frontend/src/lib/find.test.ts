import { describe, expect, it } from "vitest"

import { cycle, findOffsets } from "./find"

describe("find in the conversation", () => {
  it("finds every occurrence, whatever the case", () => {
    expect(findOffsets("Docker, docker et DOCKER", "docker")).toEqual([0, 8, 18])
  })

  it("does not overlap and ignores an empty search", () => {
    expect(findOffsets("aaaa", "aa")).toEqual([0, 2])
    expect(findOffsets("texte", "")).toEqual([])
    expect(findOffsets("texte", "absent")).toEqual([])
  })

  it("loops from the last result to the first, and back", () => {
    expect(cycle(2, 3, 1)).toBe(0)
    expect(cycle(0, 3, -1)).toBe(2)
    expect(cycle(0, 0, 1)).toBe(0)
  })
})
