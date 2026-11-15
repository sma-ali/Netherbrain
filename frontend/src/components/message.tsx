"use client"

import {
  BookOpen,
  Check,
  ChevronRight,
  Copy,
  FlaskConical,
  ThumbsDown,
  ThumbsUp,
  TriangleAlert,
} from "lucide-react"
import { useEffect, useRef, useState, type ComponentProps, type ReactNode } from "react"
import ReactMarkdown from "react-markdown"
import remarkGfm from "remark-gfm"

import { AttachmentChips } from "@/components/attachment-chips"
import { Metrics } from "@/components/metrics"
import { TimelineItem, ToolStep, type ApproveHandler } from "@/components/tool-step"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible"
import type { UIMessage } from "@/hooks/use-chat"
import type { Rating, RatingReason, Source } from "@/lib/api"
import { timeline } from "@/lib/timeline"
import { cn } from "@/lib/utils"

export type RateHandler = (messageId: string, rating: Rating | null, reason?: RatingReason) => void

const REASONS: { value: RatingReason; label: string }[] = [
  { value: "wrong", label: "Wrong" },
  { value: "made_up", label: "Made things up" },
  { value: "incomplete", label: "Incomplete" },
  { value: "off_topic", label: "Off topic" },
  { value: "slow", label: "Too slow" },
]

interface MessageProps {
  message: UIMessage
  streaming: boolean
  /** Afficher le modèle au-dessus de la réponse (inutile quand une colonne le montre déjà). */
  showModel?: boolean
  /** Réponse à l'agent : autorisation, ou réponse à sa question. */
  onApprove?: ApproveHandler
  /** Votre avis sur la réponse : sans lui, pas de boutons 👍/👎. */
  onRate?: RateHandler
  /** Garder une de vos questions dans le banc d'essai, pour la rejouer sur d'autres modèles. */
  onAddToBench?: (prompt: string) => void
  /** D'autres boutons sous la réponse (régénérer…). */
  actions?: ReactNode
}

export function Message({
  message,
  streaming,
  showModel = true,
  onApprove,
  onRate,
  onAddToBench,
  actions,
}: MessageProps) {
  if (message.role === "user") {
    return (
      <div className="group flex flex-col gap-1.5">
        {message.attachments && message.attachments.length > 0 && (
          <AttachmentChips items={message.attachments} className="pl-8" large />
        )}
        <div className="flex gap-3 rounded-xl border border-border/60 bg-secondary/60 px-3 py-2.5">
          <span aria-hidden className="font-mono text-primary select-none">
            ›
          </span>
          <div className="min-w-0 flex-1 whitespace-pre-wrap">{message.content}</div>
        </div>
        <div className="flex gap-1 pl-6 opacity-0 transition-opacity group-focus-within:opacity-100 group-hover:opacity-100">
          <CopyButton text={message.content} label="Copy the message" />
          {onAddToBench && (
            <button
              type="button"
              onClick={() => onAddToBench(message.content)}
              className="flex items-center gap-1 rounded px-1.5 py-1 text-xs text-muted-foreground hover:bg-muted hover:text-foreground"
              title="Keep this question in the bench, to ask it again to other models"
            >
              <FlaskConical className="size-3.5" />
              Add to bench
            </button>
          )}
        </div>
      </div>
    )
  }

  const thinking = streaming && !message.content
  const done = !streaming && Boolean(message.content)

  return (
    <div className="group/answer flex flex-col gap-2">
      {message.reasoning && (
        <TimelineItem marker={<Glyph>✻</Glyph>}>
          <Reasoning text={message.reasoning} active={thinking} />
        </TimelineItem>
      )}

      {timeline(message.content, message.steps).map((entry, index) =>
        entry.kind === "step" ? (
          <ToolStep key={entry.step.id} step={entry.step} onApprove={onApprove} />
        ) : (
          <TimelineItem
            key={`text-${index}`}
            marker={<span className="size-2 rounded-full bg-foreground/80" />}
          >
            {/* react-markdown n'affiche jamais de HTML brut venant du modèle : pas de XSS. */}
            <div className="markdown">
              <ReactMarkdown remarkPlugins={[remarkGfm]} components={MARKDOWN_COMPONENTS}>
                {entry.text}
              </ReactMarkdown>
            </div>
          </TimelineItem>
        ),
      )}

      {message.error && (
        <TimelineItem marker={<span className="size-2 rounded-full bg-destructive" />}>
          <p className="flex items-center gap-2 text-sm text-destructive">
            <TriangleAlert className="size-4 shrink-0" />
            {message.error}
          </p>
        </TimelineItem>
      )}

      <div className="flex flex-col gap-1.5 pl-5">
        {streaming && <Activity message={message} />}
        {message.stopped && <p className="text-xs text-muted-foreground">Interrupted by you.</p>}
        {message.sourcesWarning && (
          <p className="flex items-center gap-2 text-xs text-muted-foreground">
            <TriangleAlert className="size-3.5 shrink-0" />
            {message.sourcesWarning}
          </p>
        )}
        {message.sources && message.sources.length > 0 && <Sources sources={message.sources} />}
        {!streaming && (message.metrics || done) && (
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-muted-foreground">
            {showModel && message.model && (
              <span className="font-mono text-xs" title={`via ${message.model.provider}`}>
                {message.model.id}
              </span>
            )}
            {message.metrics && <Metrics metrics={message.metrics} />}
            {done && (
              <div className="opacity-60 transition-opacity group-hover/answer:opacity-100 focus-within:opacity-100">
                <AnswerActions message={message} onRate={onRate} extra={actions} />
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  )
}

function Glyph({ children, spin = false }: { children: ReactNode; spin?: boolean }) {
  return (
    <span
      aria-hidden
      className={cn(
        "text-sm leading-none text-primary",
        spin && "inline-block animate-spin [animation-duration:3s]",
      )}
    >
      {children}
    </span>
  )
}

/**
 * Ce que fait le modèle en ce moment, comme la ligne d'état de Claude Code : l'étape, le temps
 * écoulé, les tokens reçus (estimés : ~4 caractères par token) et comment l'interrompre.
 */
function Activity({ message }: { message: UIMessage }) {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [])

  const steps = message.steps ?? []
  const phase = steps.some((step) => step.status === "asking")
    ? "Waiting for you"
    : steps.some((step) => step.status === "running")
      ? "Working"
      : message.content
        ? "Writing"
        : message.reasoning
          ? "Thinking"
          : "Loading the model"
  const seconds = message.startedAt ? Math.max(0, Math.round((now - message.startedAt) / 1000)) : 0
  const tokens = Math.round(((message.content?.length ?? 0) + (message.reasoning?.length ?? 0)) / 4)

  return (
    <p role="status" className="flex items-center gap-2 text-sm">
      <Glyph spin>✻</Glyph>
      <span className="font-medium text-primary">{phase}…</span>
      <span className="font-mono text-xs text-muted-foreground">
        ({formatElapsed(seconds)}
        {tokens > 0 && ` · ↓ ${formatTokens(tokens)} tokens`} · esc to interrupt)
      </span>
    </p>
  )
}

function formatElapsed(seconds: number): string {
  return seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m ${seconds % 60}s`
}

export function formatTokens(tokens: number): string {
  return tokens < 1000 ? String(tokens) : `${(tokens / 1000).toFixed(1)}k`
}

/** Copier la réponse, et donner son avis : il compte dans les notes du modèle. */
function AnswerActions({
  message,
  onRate,
  extra,
}: {
  message: UIMessage
  onRate?: RateHandler
  extra?: ReactNode
}) {
  const [asking, setAsking] = useState(false)
  const canRate = onRate !== undefined && message.serverId !== undefined && message.model

  const thumb = (rating: Rating) => {
    const cleared = message.rating === rating
    onRate?.(message.id, cleared ? null : rating)
    // Une mauvaise réponse : on propose d'en dire la raison, en un clic et sans obligation.
    setAsking(rating === -1 && !cleared)
  }

  const button = "rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
  return (
    <div className="flex flex-wrap items-center gap-1">
      <CopyButton text={message.content} label="Copy the answer" />
      {extra}
      {canRate && (
        <>
          <button
            type="button"
            className={cn(button, message.rating === 1 && "text-primary")}
            onClick={() => thumb(1)}
            aria-pressed={message.rating === 1}
            title="Good answer"
          >
            <ThumbsUp className="size-3.5" />
          </button>
          <button
            type="button"
            className={cn(button, message.rating === -1 && "text-destructive")}
            onClick={() => thumb(-1)}
            aria-pressed={message.rating === -1}
            title="Bad answer"
          >
            <ThumbsDown className="size-3.5" />
          </button>
          {message.rating === -1 && asking && (
            <span className="flex flex-wrap gap-1">
              {REASONS.map((reason) => (
                <button
                  key={reason.value}
                  type="button"
                  onClick={() => {
                    onRate?.(message.id, -1, reason.value)
                    setAsking(false)
                  }}
                  className="rounded-full border px-2 py-0.5 text-xs text-muted-foreground hover:bg-muted hover:text-foreground"
                >
                  {reason.label}
                </button>
              ))}
            </span>
          )}
          {message.rating === -1 && !asking && message.ratingReason && (
            <span className="text-xs text-muted-foreground">
              {REASONS.find((reason) => reason.value === message.ratingReason)?.label}
            </span>
          )}
        </>
      )}
    </div>
  )
}

function Reasoning({ text, active }: { text: string; active: boolean }) {
  return (
    <Collapsible>
      <CollapsibleTrigger className="group flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
        <ChevronRight className="size-4 transition-transform group-data-panel-open:rotate-90" />
        <span className={active ? "animate-pulse" : undefined}>
          {active ? "Thinking…" : "Thought process"}
        </span>
      </CollapsibleTrigger>
      <CollapsibleContent>
        <p className="mt-2 max-h-80 overflow-y-auto border-l-2 border-primary/40 pl-3 text-sm whitespace-pre-wrap text-muted-foreground">
          {text}
        </p>
      </CollapsibleContent>
    </Collapsible>
  )
}

/** Les extraits de documents sur lesquels s'appuie la réponse, numérotés comme les [1] cités. */
function Sources({ sources }: { sources: Source[] }) {
  return (
    <Collapsible>
      <CollapsibleTrigger className="group flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
        <ChevronRight className="size-4 transition-transform group-data-panel-open:rotate-90" />
        <BookOpen className="size-4" />
        {sources.length} {sources.length === 1 ? "source" : "sources"}
      </CollapsibleTrigger>
      <CollapsibleContent>
        <ol className="mt-2 flex flex-col gap-3 border-l-2 border-primary/40 pl-3">
          {sources.map((source, index) => (
            <li key={`${source.document_id}-${index}`} className="text-sm">
              <p className="font-medium">
                [{index + 1}] {source.document_name}
                {source.page != null && `, page ${source.page}`}
                <span className="ml-2 font-mono text-xs text-muted-foreground">
                  {Math.round(source.score * 100)}% match
                </span>
              </p>
              <p className="line-clamp-3 text-muted-foreground" title={source.content}>
                {source.content}
              </p>
            </li>
          ))}
        </ol>
      </CollapsibleContent>
    </Collapsible>
  )
}

/** Un bloc de code, avec son bouton pour le copier (visible au survol, comme sur Claude). */
function CodeBlock({ node, className, ...props }: ComponentProps<"pre"> & { node?: unknown }) {
  // L'arbre Markdown passé par react-markdown : à ne pas transmettre au <pre>.
  void node
  const pre = useRef<HTMLPreElement>(null)
  return (
    <div className="group/code relative">
      <pre ref={pre} className={className} {...props} />
      <div className="absolute top-1.5 right-1.5 rounded bg-background/80 opacity-0 backdrop-blur-sm transition-opacity group-hover/code:opacity-100 focus-within:opacity-100">
        <CopyButton text={() => pre.current?.innerText ?? ""} label="Copy the code" />
      </div>
    </div>
  )
}

const MARKDOWN_COMPONENTS = { pre: CodeBlock }

/** Copie un texte (ou le lit au moment du clic), et le confirme d'une coche un instant. */
function CopyButton({ text, label }: { text: string | (() => string); label: string }) {
  const [copied, setCopied] = useState(false)
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(typeof text === "function" ? text() : text)
      setCopied(true)
      setTimeout(() => setCopied(false), 1500)
    } catch {
      // Presse-papiers refusé (page non sécurisée) : rien à faire.
    }
  }
  return (
    <button
      type="button"
      onClick={copy}
      title={label}
      aria-label={label}
      className="rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
    >
      {copied ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
    </button>
  )
}
