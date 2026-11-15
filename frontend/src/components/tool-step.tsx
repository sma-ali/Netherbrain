"use client"

import { ChevronRight, FolderOpen, KeyRound, MessageSquare, ShieldAlert } from "lucide-react"
import { useState, type ReactNode } from "react"

import { DiffStats, DiffView } from "@/components/diff-view"
import { Button } from "@/components/ui/button"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible"
import { Input } from "@/components/ui/input"
import type { AgentStep, FileDiff, ToolDecision } from "@/lib/api"
import { stepDiffs, totalChanges } from "@/lib/diff"
import { basename } from "@/lib/projects"
import { cn } from "@/lib/utils"

// Le nom qu'affiche Claude Code pour chaque outil : un verbe court, plus parlant que read_file.
const LABELS: Record<string, string> = {
  list_files: "List",
  read_file: "Read",
  search_files: "Search",
  write_file: "Write",
  edit_file: "Update",
  run_command: "Run",
  git_status: "Git status",
  git_diff: "Git diff",
  git_log: "Git log",
  git_commit: "Commit",
  ask_user: "Question",
}

export type ApproveHandler = (callId: string, decision: ToolDecision, answer?: string) => void

interface ToolStepProps {
  step: AgentStep
  onApprove?: ApproveHandler
}

/** « read_file(src/api.ts) » devient « Read » et « src/api.ts ». */
export function stepTitle(step: Pick<AgentStep, "name" | "summary">): {
  label: string
  target: string
} {
  const label = LABELS[step.name] ?? step.name
  const match = /^[\w-]+\(([\s\S]*)\)$/.exec(step.summary)
  return { label, target: match ? match[1] : step.summary === step.name ? "" : step.summary }
}

/** Un appel d'outil de l'agent, sur une ligne comme dans Claude Code ; son résultat en retrait. */
export function ToolStep({ step, onApprove }: ToolStepProps) {
  const asking = step.status === "asking"
  const diffs = stepDiffs(step)
  const { label, target } = stepTitle(step)

  return (
    <TimelineItem marker={<StatusDot status={step.status} />}>
      <div className="flex min-w-0 items-baseline gap-1.5 text-sm">
        <span className="shrink-0 font-semibold">{label}</span>
        {target && (
          <span className="truncate font-mono text-xs text-muted-foreground" title={target}>
            ({target})
          </span>
        )}
        {asking && (
          <span className="ml-auto flex shrink-0 items-center gap-1 text-xs text-primary">
            {step.kind === "question" ? (
              <MessageSquare className="size-3.5" />
            ) : (
              <ShieldAlert className="size-3.5" />
            )}
            {step.kind === "question" ? "Waiting for your answer" : "Needs your permission"}
          </span>
        )}
      </div>

      {asking && step.kind === "question" ? (
        <Prompt>
          <Question step={step} onAnswer={(answer) => onApprove?.(step.id, "answer", answer)} />
        </Prompt>
      ) : asking ? (
        <Prompt>
          {/* Un commit montre son message puis ses fichiers ; une écriture, son seul diff. */}
          {(step.name === "git_commit" || diffs.length === 0) && <Preview step={step} />}
          {diffs.length > 0 && <DiffList diffs={diffs} />}
          <Access step={step} />
          <div className="mt-3 flex flex-wrap gap-2">
            <Button size="sm" onClick={() => onApprove?.(step.id, "once")}>
              Allow once
            </Button>
            {/* Un secret ou une commande se redemande à chaque fois : pas d'accord pour la suite. */}
            {!step.sensitive && !step.once_only && (
              <Button size="sm" variant="outline" onClick={() => onApprove?.(step.id, "always")}>
                {step.folder
                  ? `Open ${basename(step.folder)} for this conversation`
                  : `Always allow ${LABELS[step.name] ?? step.name}`}
              </Button>
            )}
            <Button size="sm" variant="ghost" onClick={() => onApprove?.(step.id, "deny")}>
              Deny
            </Button>
          </div>
        </Prompt>
      ) : step.status === "running" ? (
        <Result>
          <span className="animate-pulse">Running…</span>
        </Result>
      ) : step.status === "denied" ? (
        <Result>
          <span>Denied by you</span>
        </Result>
      ) : diffs.length > 0 && step.status === "done" ? (
        <Changes diffs={diffs} summary={step.output} />
      ) : (
        step.output && <Output text={step.output} failed={step.status !== "done"} />
      )}
    </TimelineItem>
  )
}

/** Une ligne de la chronologie d'une réponse : une puce dans la marge, le contenu à droite. */
export function TimelineItem({ marker, children }: { marker: ReactNode; children: ReactNode }) {
  return (
    <div className="grid grid-cols-[1.25rem_minmax(0,1fr)]">
      <span className="flex h-6 items-center">{marker}</span>
      <div className="min-w-0">{children}</div>
    </div>
  )
}

const DOT: Record<AgentStep["status"], string> = {
  running: "animate-pulse bg-primary",
  asking: "animate-pulse bg-amber-500",
  done: "bg-emerald-500",
  error: "bg-destructive",
  denied: "bg-muted-foreground",
}

function StatusDot({ status }: { status: AgentStep["status"] }) {
  return <span aria-label={status} className={cn("size-2 rounded-full", DOT[status])} />
}

/** La demande d'accord, encadrée : c'est le seul endroit où la réponse attend quelque chose. */
function Prompt({ children }: { children: ReactNode }) {
  return (
    <div className="mt-2 rounded-xl border border-primary/50 bg-primary/5 px-3 py-3">
      {children}
    </div>
  )
}

/** Le résultat d'un appel, sous lui, comme le « ⎿ » de Claude Code. */
function Result({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <div className={cn("flex min-w-0 gap-2 text-xs text-muted-foreground", className)}>
      {/* Le coude de Claude Code (⎿), dessiné : peu de polices ont ce caractère. */}
      <span
        aria-hidden
        className="mt-0.5 ml-0.5 h-2 w-2.5 shrink-0 rounded-bl-[3px] border-b border-l border-muted-foreground/60"
      />
      <div className="min-w-0 flex-1">{children}</div>
    </div>
  )
}

/** Ce que l'appel ouvre en plus du projet : un autre dossier, ou un fichier de secrets. */
function Access({ step }: { step: AgentStep }) {
  if (!step.folder && !step.sensitive) return null
  return (
    <div className="mt-2 flex flex-col gap-1 text-sm">
      {step.folder && (
        <p className="flex items-start gap-1.5">
          <FolderOpen className="mt-0.5 size-4 shrink-0 text-primary" />
          <span>
            Outside the project: the agent asks to open{" "}
            <code className="font-mono text-xs break-all">{step.folder}</code>
          </span>
        </p>
      )}
      {step.sensitive && (
        <p className="flex items-start gap-1.5">
          <KeyRound className="mt-0.5 size-4 shrink-0 text-destructive" />
          <span>
            {step.name === "git_commit"
              ? "This commit includes a secret file (not ignored by Git)."
              : "Secret file: the agent will ask every time it wants it."}
          </span>
        </p>
      )}
    </div>
  )
}

/** La question de l'agent : une réponse d'un clic, ou la vôtre, tapée à la main. */
function Question({ step, onAnswer }: { step: AgentStep; onAnswer: (answer: string) => void }) {
  const [other, setOther] = useState("")

  return (
    <div className="mt-2 flex flex-col gap-2">
      <p className="text-sm font-medium">{step.question}</p>
      {step.options && step.options.length > 0 && (
        <div className="flex flex-wrap gap-2">
          {step.options.map((option) => (
            <Button key={option} size="sm" variant="outline" onClick={() => onAnswer(option)}>
              {option}
            </Button>
          ))}
        </div>
      )}
      <form
        className="flex gap-2"
        onSubmit={(event) => {
          event.preventDefault()
          if (other.trim()) onAnswer(other.trim())
        }}
      >
        <Input
          value={other}
          onChange={(event) => setOther(event.target.value)}
          placeholder="Or type your own answer…"
          aria-label="Your answer"
        />
        <Button type="submit" size="sm" disabled={!other.trim()}>
          Answer
        </Button>
      </form>
    </div>
  )
}

/** Ce que l'agent s'apprête à faire, quand ce n'est pas une écriture : à lire avant d'autoriser. */
function Preview({ step }: { step: AgentStep }) {
  const args = step.arguments ?? {}
  const text =
    typeof args.command === "string"
      ? args.command
      : typeof args.message === "string"
        ? `Commit message: ${args.message}`
        : typeof args.new_string === "string"
          ? `- ${args.old_string ?? ""}\n+ ${args.new_string}`
          : typeof args.content === "string"
            ? args.content
            : JSON.stringify(args, null, 2)

  return (
    <pre className="mt-2 max-h-40 overflow-auto rounded bg-muted p-2 text-xs whitespace-pre-wrap">
      {text.slice(0, 2000)}
    </pre>
  )
}

/** Les fichiers d'une écriture ou d'un commit, chacun avec son diff. */
function DiffList({ diffs, className = "mt-2" }: { diffs: FileDiff[]; className?: string }) {
  return (
    <div className={cn("flex flex-col gap-2", className)}>
      {diffs.map((diff) => (
        <DiffView key={diff.path} diff={diff} />
      ))}
    </div>
  )
}

/** Une écriture ou un commit fait : son résultat, et les diffs à déplier pour revoir. */
function Changes({ diffs, summary }: { diffs: FileDiff[]; summary: string }) {
  return (
    <Result>
      <Collapsible>
        <CollapsibleTrigger className="group flex w-full items-center gap-1 text-xs text-muted-foreground hover:text-foreground">
          <ChevronRight className="size-3.5 shrink-0 transition-transform group-data-panel-open:rotate-90" />
          {/* Un commit résume ses fichiers sur plusieurs lignes : la première suffit ici. */}
          <span className="truncate">{summary.split("\n")[0]}</span>
          {diffs.length > 1 && <span className="shrink-0">· {diffs.length} files</span>}
          <DiffStats diff={totalChanges(diffs)} className="ml-1" />
        </CollapsibleTrigger>
        <CollapsibleContent>
          <DiffList diffs={diffs} className="mt-1" />
        </CollapsibleContent>
      </Collapsible>
    </Result>
  )
}

function Output({ text, failed }: { text: string; failed: boolean }) {
  const lines = text.split("\n")

  return (
    <Result>
      <Collapsible>
        <CollapsibleTrigger className="group flex w-full items-center gap-1 text-xs text-muted-foreground hover:text-foreground">
          <span className={cn("truncate", failed && "text-destructive")}>{lines[0]}</span>
          {lines.length > 1 && (
            <span className="flex shrink-0 items-center">
              … +{lines.length - 1} lines
              <ChevronRight className="size-3.5 transition-transform group-data-panel-open:rotate-90" />
            </span>
          )}
        </CollapsibleTrigger>
        <CollapsibleContent>
          <pre className="mt-1 max-h-64 overflow-auto rounded bg-muted p-2 text-xs whitespace-pre-wrap">
            {text}
          </pre>
        </CollapsibleContent>
      </Collapsible>
    </Result>
  )
}
