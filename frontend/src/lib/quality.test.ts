import { describe, expect, it } from "vitest"

import type { ModelQuality } from "./api"
import { agentSuccess, percent, topReasons } from "./quality"

describe("agentSuccess", () => {
  it("ignores refusals, which are not the model's fault", () => {
    const agent = { runs: 2, failed_runs: 0, tool_calls: 10, tool_errors: 2, tool_denied: 2 }
    expect(agentSuccess(agent)).toBe(6 / 8)
  })

  it("says nothing without any attempted call", () => {
    expect(agentSuccess(null)).toBeNull()
    expect(
      agentSuccess({ runs: 1, failed_runs: 0, tool_calls: 1, tool_errors: 0, tool_denied: 1 }),
    ).toBeNull()
  })
})

describe("topReasons", () => {
  it("lists the most frequent reason first", () => {
    const model = { reasons: { slow: 1, wrong: 3 } } as unknown as ModelQuality
    expect(topReasons(model)).toBe("wrong ×3, too slow ×1")
  })
})

it("rounds percentages", () => {
  expect(percent(0.666)).toBe("67%")
})
