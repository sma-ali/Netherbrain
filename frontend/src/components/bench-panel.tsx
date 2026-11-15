"use client"

import { Check, LoaderCircle, Pencil, Play, Plus, Square, Trash2, X } from "lucide-react"
import { useCallback, useEffect, useState } from "react"

import { BenchCaseDialog } from "@/components/bench-case-dialog"
import { ModelPicker } from "@/components/model-picker"
import { Button } from "@/components/ui/button"
import { useModels } from "@/hooks/use-models"
import {
  deleteBenchCase,
  deleteBenchRun,
  fetchBench,
  modelKey,
  startBenchRun,
  stopBenchRun,
  type BenchCase,
  type BenchOverview,
  type BenchRun,
} from "@/lib/api"
import { regressions, resultFor, summarizeRun } from "@/lib/bench"
import { formatAge } from "@/lib/format"
import { TASK_LABELS } from "@/lib/quality"
import { cn } from "@/lib/utils"

// Les passages affichés côte à côte : assez pour voir une tendance.
const SHOWN_RUNS = 6
const POLL_MS = 2000

/** Le banc d'essai : des questions gardées, rejouées sur un modèle, vérifiées et comparées. */
export function BenchPanel({ onChanged }: { onChanged?: () => void }) {
  const models = useModels()
  const [bench, setBench] = useState<BenchOverview | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [editing, setEditing] = useState<{ prompt: string; existing?: BenchCase } | null>(null)
  const [modelPick, setModelPick] = useState<string | null>(null)
  const [judgePick, setJudgePick] = useState<string | null>(null)
  const [label, setLabel] = useState("")

  const load = useCallback(async () => {
    try {
      setBench(await fetchBench())
      setError(null)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }, [])

  const running = bench?.runs.find((run) => run.state === "running") ?? null

  useEffect(() => {
    const controller = new AbortController()
    fetchBench(controller.signal)
      .then(setBench)
      .catch((err: unknown) => {
        if (!controller.signal.aborted) setError(err instanceof Error ? err.message : String(err))
      })
    return () => controller.abort()
  }, [])

  // Pendant un passage, on relit le banc régulièrement : chaque réponse s'enregistre à part.
  useEffect(() => {
    if (!running) return
    const timer = setInterval(() => void load(), POLL_MS)
    return () => clearInterval(timer)
  }, [running, load])

  // Un passage vient de finir : ses notes comptent désormais sur la page.
  const [wasRunning, setWasRunning] = useState(false)
  if (wasRunning !== (running !== null)) {
    setWasRunning(running !== null)
    if (running === null) onChanged?.()
  }

  const model = models.models.find((m) => modelKey(m) === modelPick) ?? models.models[0] ?? null
  const judge = models.models.find((m) => modelKey(m) === judgePick) ?? null

  const act = async (action: () => Promise<unknown>) => {
    try {
      await action()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
    await load()
  }

  const cases = bench?.cases ?? []
  const runs = (bench?.runs ?? []).slice(0, SHOWN_RUNS)

  return (
    <section className="flex flex-col gap-3">
      <div>
        <h2 className="font-semibold tracking-tight">Bench</h2>
        <p className="text-sm text-muted-foreground">
          Questions asked again to a model after you pull it or change a prompt. A check by text is
          free and exact; a judge also grades each answer (slower). Results count on this page.
        </p>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <ModelPicker
          models={models.models}
          providers={models.providers}
          value={model ? modelKey(model) : null}
          onChange={setModelPick}
          loading={models.status === "loading"}
          disabled={running !== null}
          placeholder="Model to test…"
        />
        <ModelPicker
          models={models.models}
          providers={models.providers}
          value={judge ? modelKey(judge) : null}
          onChange={setJudgePick}
          loading={models.status === "loading"}
          disabled={running !== null}
          placeholder="Judge (optional)…"
        />
        {judge && (
          <Button variant="ghost" size="xs" onClick={() => setJudgePick(null)}>
            No judge
          </Button>
        )}
        <input
          value={label}
          onChange={(event) => setLabel(event.target.value)}
          placeholder="Why this run? (optional)"
          className="h-8 min-w-48 flex-1 rounded-lg border border-input bg-transparent px-2.5 text-sm outline-none placeholder:text-muted-foreground focus-visible:border-ring dark:bg-input/30"
        />
        {running ? (
          <Button size="sm" variant="outline" onClick={() => act(() => stopBenchRun(running.id))}>
            <Square /> Stop after this question
          </Button>
        ) : (
          <Button
            size="sm"
            disabled={!model || cases.length === 0}
            onClick={() => model && act(() => startBenchRun(model, judge, label.trim() || null))}
          >
            <Play /> Run the bench
          </Button>
        )}
        <Button size="sm" variant="outline" onClick={() => setEditing({ prompt: "" })}>
          <Plus /> Question
        </Button>
      </div>

      {error && <p className="text-sm text-destructive">{error}</p>}
      {bench && cases.length === 0 && (
        <p className="text-sm text-muted-foreground">
          No question yet. Add one here, or from the chat: hover one of your messages and click “Add
          to bench”.
        </p>
      )}

      {cases.length > 0 && (
        <div className="overflow-x-auto rounded-xl border">
          <table className="w-full text-sm">
            <thead className="text-left text-xs text-muted-foreground">
              <tr>
                <th className="px-3 py-2 font-medium">Question</th>
                {runs.map((run) => (
                  <RunHeader
                    key={run.id}
                    run={run}
                    onDelete={() => act(() => deleteBenchRun(run.id))}
                  />
                ))}
              </tr>
            </thead>
            <tbody>
              {cases.map((benchCase) => (
                <tr key={benchCase.id} className="border-t align-top">
                  <td className="max-w-80 px-3 py-2">
                    <div className="flex items-start gap-1">
                      <p className="line-clamp-2 flex-1" title={benchCase.prompt}>
                        {benchCase.prompt}
                      </p>
                      <button
                        type="button"
                        className="rounded p-1 text-muted-foreground hover:text-foreground"
                        onClick={() =>
                          setEditing({ prompt: benchCase.prompt, existing: benchCase })
                        }
                        aria-label="Edit the question"
                      >
                        <Pencil className="size-3.5" />
                      </button>
                      <button
                        type="button"
                        className="rounded p-1 text-muted-foreground hover:text-destructive"
                        onClick={() =>
                          window.confirm("Delete this question and its results?") &&
                          act(() => deleteBenchCase(benchCase.id))
                        }
                        aria-label="Delete the question"
                      >
                        <Trash2 className="size-3.5" />
                      </button>
                    </div>
                    <p className="text-xs text-muted-foreground">
                      {TASK_LABELS[benchCase.task ?? "chat"] ?? benchCase.task} ·{" "}
                      {benchCase.check_kind === "none"
                        ? "judge only"
                        : `${benchCase.check_kind}: ${benchCase.check_value?.split("\n").join(", ")}`}
                    </p>
                  </td>
                  {runs.map((run) => (
                    <ResultCell
                      key={run.id}
                      run={run}
                      caseId={benchCase.id}
                      regressed={regressions(run, bench?.runs ?? [], cases).has(benchCase.id)}
                    />
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <BenchCaseDialog
        draft={editing}
        onClose={() => setEditing(null)}
        onSaved={() => void load()}
      />
    </section>
  )
}

function RunHeader({ run, onDelete }: { run: BenchRun; onDelete: () => void }) {
  const summary = summarizeRun(run)
  return (
    <th className="min-w-36 px-3 py-2 align-top font-medium">
      <div className="flex items-start gap-1">
        <div className="min-w-0 flex-1">
          <p
            className="truncate font-mono text-foreground"
            title={`${run.model} via ${run.provider}`}
          >
            {run.model}
          </p>
          {run.label && <p className="truncate">{run.label}</p>}
          <p className="font-normal">
            {run.state === "running" ? (
              <span className="flex items-center gap-1 text-primary">
                <LoaderCircle className="size-3 animate-spin" /> {summary.answered} answered
              </span>
            ) : (
              formatAge(run.created_at)
            )}
          </p>
          <p className="font-normal">
            {summary.checked > 0 && `${summary.passed}/${summary.checked} passed`}
            {summary.checked > 0 && summary.judgeAvg !== null && " · "}
            {summary.judgeAvg !== null && `judge ${summary.judgeAvg}/10`}
          </p>
          {run.state === "stopped" && <p className="font-normal">Stopped</p>}
          {run.state === "error" && (
            <p className="font-normal text-destructive" title={run.error ?? undefined}>
              Failed
            </p>
          )}
        </div>
        {run.state !== "running" && (
          <button
            type="button"
            className="rounded p-0.5 hover:text-destructive"
            onClick={onDelete}
            aria-label="Delete this run"
          >
            <X className="size-3.5" />
          </button>
        )}
      </div>
    </th>
  )
}

function ResultCell({
  run,
  caseId,
  regressed,
}: {
  run: BenchRun
  caseId: string
  regressed: boolean
}) {
  const result = resultFor(run, caseId)
  if (!result) {
    return <td className="px-3 py-2 text-muted-foreground">–</td>
  }
  const tooltip = [
    result.error ?? result.content.slice(0, 400),
    result.judge_notes?.strengths && `+ ${result.judge_notes.strengths}`,
    result.judge_notes?.weaknesses && `− ${result.judge_notes.weaknesses}`,
    regressed && "Worse than the previous run of this model",
  ]
    .filter(Boolean)
    .join("\n\n")
  return (
    <td className={cn("px-3 py-2", regressed && "bg-destructive/10")} title={tooltip}>
      <span className="flex items-center gap-1.5">
        {result.passed === true && <Check className="size-4 text-primary" aria-label="passed" />}
        {result.passed === false && <X className="size-4 text-destructive" aria-label="failed" />}
        {result.judge_score !== null && (
          <span className="font-mono text-xs">{result.judge_score}/10</span>
        )}
        {result.passed === null && result.judge_score === null && (
          <span className="text-xs text-muted-foreground">answered</span>
        )}
      </span>
    </td>
  )
}
