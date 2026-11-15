"use client"

import { useState } from "react"

import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { saveBenchCase, type BenchCase, type CheckKind } from "@/lib/api"
import { cn } from "@/lib/utils"

const CHECKS: { value: CheckKind; label: string; hint: string }[] = [
  { value: "contains", label: "Contains", hint: "Each line must appear in the answer (any case)" },
  { value: "regex", label: "Regex", hint: "A regular expression the answer must match" },
  { value: "none", label: "Judge only", hint: "No automatic check: only a judge grades it" },
]

const FIELD =
  "w-full rounded-lg border border-input bg-transparent px-2.5 py-2 text-sm outline-none placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 dark:bg-input/30"

interface BenchCaseDialogProps {
  /** La question à ajouter (texte de départ), ou à modifier ; null : fermé. */
  draft: { prompt: string; existing?: BenchCase } | null
  onClose: () => void
  onSaved?: (saved: BenchCase) => void
}

/** Ajouter une question au banc d'essai, ou la modifier, avec de quoi vérifier la réponse. */
export function BenchCaseDialog({ draft, onClose, onSaved }: BenchCaseDialogProps) {
  return (
    <Dialog open={draft !== null} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-lg">
        {draft && (
          <CaseForm
            key={draft.existing?.id ?? draft.prompt}
            draft={draft}
            onClose={onClose}
            onSaved={onSaved}
          />
        )}
      </DialogContent>
    </Dialog>
  )
}

function CaseForm({
  draft,
  onClose,
  onSaved,
}: {
  draft: { prompt: string; existing?: BenchCase }
  onClose: () => void
  onSaved?: (saved: BenchCase) => void
}) {
  const existing = draft.existing
  const [prompt, setPrompt] = useState(existing?.prompt ?? draft.prompt)
  const [kind, setKind] = useState<CheckKind>(existing?.check_kind ?? "contains")
  const [value, setValue] = useState(existing?.check_value ?? "")
  const [reference, setReference] = useState(existing?.reference ?? "")
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const save = async () => {
    setSaving(true)
    setError(null)
    try {
      const saved = await saveBenchCase(
        {
          prompt: prompt.trim(),
          check_kind: kind,
          check_value: kind === "none" ? null : value.trim() || null,
          reference: reference.trim() || null,
        },
        existing?.id,
      )
      onSaved?.(saved)
      onClose()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setSaving(false)
    }
  }

  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(event) => {
        event.preventDefault()
        void save()
      }}
    >
      <DialogHeader>
        <DialogTitle>{existing ? "Edit a bench question" : "Add to the bench"}</DialogTitle>
        <DialogDescription>
          The bench asks every question again to a model, to see what improves or breaks when you
          pull a model or change a prompt. A check by text costs nothing and never misjudges.
        </DialogDescription>
      </DialogHeader>

      <label className="flex flex-col gap-1.5 text-sm">
        Question
        <textarea
          value={prompt}
          onChange={(event) => setPrompt(event.target.value)}
          rows={4}
          className={cn(FIELD, "resize-y")}
          required
        />
      </label>

      <div className="flex flex-col gap-1.5 text-sm">
        Check
        <div className="flex flex-wrap gap-1.5">
          {CHECKS.map((check) => (
            <button
              key={check.value}
              type="button"
              title={check.hint}
              aria-pressed={kind === check.value}
              onClick={() => setKind(check.value)}
              className={cn(
                "rounded-full border px-3 py-1 text-xs hover:bg-accent",
                kind === check.value && "border-primary bg-primary/15 text-primary",
              )}
            >
              {check.label}
            </button>
          ))}
        </div>
        {kind !== "none" && (
          <textarea
            value={value}
            onChange={(event) => setValue(event.target.value)}
            rows={kind === "contains" ? 3 : 1}
            placeholder={
              kind === "contains" ? "Canberra\n(one expected text per line)" : "\\bCanberra\\b"
            }
            className={cn(FIELD, "font-mono")}
            required
          />
        )}
      </div>

      <label className="flex flex-col gap-1.5 text-sm">
        <span>
          Reference answer <span className="text-muted-foreground">(optional, for the judge)</span>
        </span>
        <textarea
          value={reference}
          onChange={(event) => setReference(event.target.value)}
          rows={2}
          className={cn(FIELD, "resize-y")}
        />
      </label>

      {error && <p className="text-sm text-destructive">{error}</p>}
      <DialogFooter>
        <Button type="button" variant="ghost" onClick={onClose}>
          Cancel
        </Button>
        <Button type="submit" disabled={saving || !prompt.trim()}>
          {existing ? "Save" : "Add"}
        </Button>
      </DialogFooter>
    </form>
  )
}
