"use client"

import { RotateCw, ThumbsDown, ThumbsUp, Wrench } from "lucide-react"
import { useCallback, useEffect, useState } from "react"

import { AppNav } from "@/components/app-nav"
import { BenchPanel } from "@/components/bench-panel"
import { Sidebar } from "@/components/sidebar"
import { Button } from "@/components/ui/button"
import { fetchModelsQuality, type ModelQuality } from "@/lib/api"
import { agentSuccess, percent, TASK_LABELS, topReasons } from "@/lib/quality"
import { cn } from "@/lib/utils"

type State =
  | { status: "loading" }
  | { status: "ready"; models: ModelQuality[] }
  | { status: "error"; error: string }

/** Ce qui marche ici : vos avis, la fiabilité de l'agent et les notes du juge, par modèle. */
export function QualityDashboard() {
  const [state, setState] = useState<State>({ status: "loading" })
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    const controller = new AbortController()
    fetchModelsQuality(controller.signal)
      .then((models) => setState({ status: "ready", models }))
      .catch((error: unknown) => {
        if (controller.signal.aborted) return
        setState({ status: "error", error: error instanceof Error ? error.message : String(error) })
      })
    return () => controller.abort()
  }, [attempt])

  const retry = useCallback(() => {
    setState({ status: "loading" })
    setAttempt((n) => n + 1)
  }, [])

  return (
    <div className="flex h-dvh">
      <Sidebar />
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="flex items-center gap-3 border-b px-4 py-2.5">
          <AppNav compact className="md:hidden" />
          <h1 className="font-semibold tracking-tight">Quality</h1>
          <Button
            variant="ghost"
            size="icon"
            className="ml-auto"
            onClick={retry}
            aria-label="Refresh"
          >
            <RotateCw />
          </Button>
        </header>

        <main className="flex-1 overflow-y-auto">
          <div className="mx-auto flex max-w-6xl flex-col gap-8 px-4 py-6">
            <BenchPanel onChanged={retry} />
            <section className="flex flex-col gap-3">
              <div>
                <h2 className="font-semibold tracking-tight">Models, measured on your use</h2>
                <p className="text-sm text-muted-foreground">
                  Rate answers with 👍 / 👎 in the chat: from 3 signals on a kind of task, a model
                  gets a score there, and the model check in the chat takes it into account.
                </p>
              </div>
              {state.status === "loading" && (
                <p className="text-sm text-muted-foreground">Loading…</p>
              )}
              {state.status === "error" && (
                <p className="text-sm text-destructive">{state.error}</p>
              )}
              {state.status === "ready" && state.models.length === 0 && (
                <p className="text-sm text-muted-foreground">
                  Nothing measured yet: chat with a model, then rate its answers.
                </p>
              )}
              {state.status === "ready" && state.models.length > 0 && (
                <div className="grid gap-3 md:grid-cols-2">
                  {state.models.map((model) => (
                    <ModelQualityCard key={`${model.provider}/${model.model}`} model={model} />
                  ))}
                </div>
              )}
            </section>
          </div>
        </main>
      </div>
    </div>
  )
}

function ModelQualityCard({ model }: { model: ModelQuality }) {
  const success = agentSuccess(model.agent)
  const reasons = topReasons(model)
  const tasks = Object.entries(model.tasks).sort(([, a], [, b]) => b.answers - a.answers)

  return (
    <article className="flex flex-col gap-2 rounded-xl border p-4">
      <header className="flex flex-wrap items-baseline gap-2">
        <span className="font-mono text-sm font-medium">{model.model}</span>
        <span className="text-xs text-muted-foreground">via {model.provider}</span>
        <span className="ml-auto text-xs text-muted-foreground">
          {model.answers} {model.answers === 1 ? "answer" : "answers"}
          {model.avg_tokens_per_second != null && ` · ${model.avg_tokens_per_second} tok/s`}
        </span>
      </header>

      <div className="flex flex-wrap items-center gap-3 text-sm">
        <span className="flex items-center gap-1">
          <ThumbsUp className="size-3.5 text-primary" /> {model.rated_up}
        </span>
        <span className="flex items-center gap-1">
          <ThumbsDown className="size-3.5 text-destructive" /> {model.rated_down}
        </span>
        {reasons && <span className="text-xs text-muted-foreground">{reasons}</span>}
      </div>

      <div className="flex flex-wrap gap-1.5">
        {tasks.map(([task, quality]) => (
          <span
            key={task}
            title={[
              `${quality.answers} answers, ${quality.up} 👍, ${quality.down} 👎`,
              quality.judged
                ? `judged ${quality.judged}× (avg ${percent(quality.judge_avg ?? 0)})`
                : "",
            ]
              .filter(Boolean)
              .join(" · ")}
            className={cn(
              "rounded-full border px-2.5 py-0.5 text-xs",
              quality.score == null && "text-muted-foreground",
              quality.score != null && quality.score >= 0.7 && "border-primary/50 text-primary",
              quality.score != null &&
                quality.score < 0.45 &&
                "border-destructive/50 text-destructive",
            )}
          >
            {TASK_LABELS[task] ?? task}
            {quality.score != null ? ` ${percent(quality.score)}` : ` · ${quality.answers}`}
          </span>
        ))}
      </div>

      {model.agent && (
        <p className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
          <Wrench className="size-3.5" />
          Agent: {model.agent.runs} {model.agent.runs === 1 ? "task" : "tasks"},{" "}
          {model.agent.tool_calls} tool calls
          {success != null && `, ${percent(success)} succeeded`}
          {model.agent.tool_denied > 0 && `, ${model.agent.tool_denied} refused by you`}
          {model.agent.failed_runs > 0 && `, ${model.agent.failed_runs} gave up`}
        </p>
      )}
    </article>
  )
}
