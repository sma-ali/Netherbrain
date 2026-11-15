"use client"

import {
  BookOpen,
  BrainCircuit,
  Check,
  ChevronRight,
  Copy,
  FlaskConical,
  ThumbsDown,
  ThumbsUp,
  TriangleAlert,
} from "lucide-react"
import { useState } from "react"
import ReactMarkdown from "react-markdown"
import remarkGfm from "remark-gfm"

import { AttachmentChips } from "@/components/attachment-chips"
import { Metrics } from "@/components/metrics"
import { ToolStep, type ApproveHandler } from "@/components/tool-step"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible"
import type { UIMessage } from "@/hooks/use-chat"
import type { Rating, RatingReason, Source } from "@/lib/api"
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
}

export function Message({
  message,
  streaming,
  showModel = true,
  onApprove,
  onRate,
  onAddToBench,
}: MessageProps) {
  if (message.role === "user") {
    return (
      <div className="group flex flex-col items-end gap-2">
        {message.attachments && message.attachments.length > 0 && (
          <AttachmentChips items={message.attachments} className="max-w-[85%] justify-end" large />
        )}
        <div className="max-w-[85%] rounded-2xl bg-secondary px-4 py-2.5 whitespace-pre-wrap">
          {message.content}
        </div>
        <div className="flex gap-1 opacity-0 transition-opacity group-focus-within:opacity-100 group-hover:opacity-100">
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

  return (
    <div className="flex flex-col gap-2">
      {showModel && (
        <div className="flex items-center gap-2 text-xs text-muted-foreground">
          <BrainCircuit className="size-4 text-primary" />
          {message.model && (
            <>
              <span className="font-mono">{message.model.id}</span>
              <span className="text-muted-foreground/70">via {message.model.provider}</span>
            </>
          )}
        </div>
      )}

      {message.reasoning && <Reasoning text={message.reasoning} active={thinking} />}

      {message.steps && message.steps.length > 0 && (
        <div className="flex flex-col gap-2">
          {message.steps.map((step) => (
            <ToolStep key={step.id} step={step} onApprove={onApprove} />
          ))}
        </div>
      )}

      {message.content ? (
        // react-markdown n'affiche jamais de HTML brut venant du modèle : pas de XSS possible.
        <div className="markdown">
          <ReactMarkdown remarkPlugins={[remarkGfm]}>{message.content}</ReactMarkdown>
        </div>
      ) : (
        thinking && !message.reasoning && <p className="animate-pulse text-muted-foreground">…</p>
      )}

      {message.error && (
        <p className="flex items-center gap-2 text-sm text-destructive">
          <TriangleAlert className="size-4 shrink-0" />
          {message.error}
        </p>
      )}
      {message.stopped && <p className="text-xs text-muted-foreground">Stopped.</p>}
      {message.sourcesWarning && (
        <p className="flex items-center gap-2 text-xs text-muted-foreground">
          <TriangleAlert className="size-3.5 shrink-0" />
          {message.sourcesWarning}
        </p>
      )}
      {message.sources && message.sources.length > 0 && <Sources sources={message.sources} />}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        {message.metrics && <Metrics metrics={message.metrics} />}
        {!streaming && message.content && <AnswerActions message={message} onRate={onRate} />}
      </div>
    </div>
  )
}

/** Copier la réponse, et donner son avis : il compte dans les notes du modèle. */
function AnswerActions({ message, onRate }: { message: UIMessage; onRate?: RateHandler }) {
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
          {active ? "Thinking…" : "Reasoning"}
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

/** Copie un texte, et le confirme d'une coche pendant un instant. */
function CopyButton({ text, label }: { text: string; label: string }) {
  const [copied, setCopied] = useState(false)
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text)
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
