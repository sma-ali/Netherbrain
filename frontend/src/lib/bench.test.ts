import { describe, expect, it } from "vitest"

import type { BenchCase, BenchResult, BenchRun } from "./api"
import { regressions, summarizeRun } from "./bench"

const cases = [{ id: "c1" }, { id: "c2" }] as BenchCase[]

function result(caseId: string, passed: boolean | null, judge: number | null = null): BenchResult {
  return {
    id: `${caseId}-${passed}-${judge}`,
    case_id: caseId,
    content: "",
    metrics: null,
    error: null,
    passed,
    judge_score: judge,
    judge_notes: null,
  }
}

function run(id: string, model: string, results: BenchResult[]): BenchRun {
  return {
    id,
    provider: "ollama",
    model,
    judge_provider: null,
    judge_model: null,
    label: null,
    state: "done",
    error: null,
    created_at: "",
    finished_at: null,
    results,
  }
}

describe("summarizeRun", () => {
  it("counts checks and averages the judge", () => {
    const summary = summarizeRun(run("r", "m", [result("c1", true, 8), result("c2", false, 5)]))
    expect(summary).toEqual({ answered: 2, checked: 2, passed: 1, judged: 2, judgeAvg: 6.5 })
  })

  it("has no judge average without grades", () => {
    expect(summarizeRun(run("r", "m", [result("c1", null)])).judgeAvg).toBeNull()
  })
})

describe("regressions", () => {
  it("compares with the previous run of the same model only", () => {
    const latest = run("r3", "a", [result("c1", false), result("c2", true, 4)])
    const other = run("r2", "b", [result("c1", true), result("c2", true, 9)])
    const before = run("r1", "a", [result("c1", true), result("c2", true, 7)])
    const runs = [latest, other, before]

    expect(regressions(latest, runs, cases)).toEqual(new Set(["c1", "c2"]))
  })

  it("finds nothing for a first run", () => {
    const only = run("r1", "a", [result("c1", false)])
    expect(regressions(only, [only], cases).size).toBe(0)
  })

  it("ignores a small drop of the judge", () => {
    const latest = run("r2", "a", [result("c1", null, 7)])
    const before = run("r1", "a", [result("c1", null, 8)])
    expect(regressions(latest, [latest, before], cases).size).toBe(0)
  })
})
