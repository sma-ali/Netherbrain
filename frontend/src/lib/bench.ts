import type { BenchCase, BenchResult, BenchRun } from "./api"

export interface RunSummary {
  answered: number
  checked: number
  passed: number
  judged: number
  // Moyenne des notes du juge, de 1 à 10.
  judgeAvg: number | null
}

/** Ce qu'un passage a donné : réponses, vérifications réussies, note moyenne du juge. */
export function summarizeRun(run: BenchRun): RunSummary {
  const checked = run.results.filter((r) => r.passed !== null)
  const judged = run.results.filter((r) => r.judge_score !== null)
  const total = judged.reduce((sum, r) => sum + (r.judge_score ?? 0), 0)
  return {
    answered: run.results.length,
    checked: checked.length,
    passed: checked.filter((r) => r.passed).length,
    judged: judged.length,
    judgeAvg: judged.length ? Math.round((total / judged.length) * 10) / 10 : null,
  }
}

/** Le résultat d'une question dans un passage, s'il y en a un. */
export const resultFor = (run: BenchRun, caseId: string): BenchResult | undefined =>
  run.results.find((r) => r.case_id === caseId)

/**
 * Les questions qui ont régressé dans ce passage par rapport au passage précédent du même
 * modèle : vérification réussie puis ratée, ou note du juge en baisse d'au moins 2 points.
 * `runs` va du plus récent au plus ancien, comme l'API les renvoie.
 */
export function regressions(run: BenchRun, runs: BenchRun[], cases: BenchCase[]): Set<string> {
  const index = runs.indexOf(run)
  const previous = runs
    .slice(index + 1)
    .find((other) => other.provider === run.provider && other.model === run.model)
  const regressed = new Set<string>()
  if (!previous) return regressed
  for (const { id } of cases) {
    const now = resultFor(run, id)
    const before = resultFor(previous, id)
    if (!now || !before) continue
    const lostCheck = before.passed === true && now.passed === false
    const lostScore =
      before.judge_score !== null &&
      now.judge_score !== null &&
      now.judge_score <= before.judge_score - 2
    if (lostCheck || lostScore) regressed.add(id)
  }
  return regressed
}
