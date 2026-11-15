"use client"

import {
  ArrowUp,
  FolderUp,
  LoaderCircle,
  Mic,
  MicOff,
  Paperclip,
  Plus,
  Square,
  X,
} from "lucide-react"
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react"

import { Button } from "@/components/ui/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { Textarea } from "@/components/ui/textarea"
import { DRAFT_WINDOW_S, useVoiceInput } from "@/hooks/use-voice-input"
import { filesFromFolderInput, MAX_FILES, type PickedFile } from "@/lib/attachments"
import { dictationParts, insertDictation } from "@/lib/dictation"
import { cn } from "@/lib/utils"

interface ComposerProps {
  onSend: (text: string) => void
  onStop: () => void
  streaming: boolean
  disabled: boolean
  placeholder?: string
  /**
   * Reçoit les fichiers choisis, et le nombre de fichiers du dossier avant tri quand on le
   * connaît ; sans cette fonction, pas de bouton pour en joindre.
   */
  onAttach?: (files: PickedFile[], total?: number) => void
  /** Les fichiers joints en attente, affichés au-dessus du texte. */
  attachments?: ReactNode
  /** Des fichiers sont encore en cours d'envoi ou de lecture : on ne peut pas envoyer. */
  busy?: boolean
  /** Ce qui empêche d'envoyer (des images pour un modèle qui ne les lit pas), affiché tel quel. */
  blocked?: string | null
  /** Des remarques sous les fichiers joints, qui n'empêchent pas d'envoyer (voir ComposerNotice). */
  notices?: ReactNode
  /** D'autres boutons, sous le texte, à gauche : le mode agent, par exemple. */
  toolbar?: ReactNode
  /** Le texte déjà saisi à l'ouverture (une demande reprise d'une autre page). */
  initialValue?: string
  /** Suit le texte en cours de saisie (le garde-fou du modèle le lit). */
  onDraftChange?: (text: string) => void
}

export function Composer({
  onSend,
  onStop,
  streaming,
  disabled,
  placeholder,
  onAttach,
  attachments,
  busy = false,
  blocked = null,
  notices,
  toolbar,
  initialValue = "",
  onDraftChange,
}: ComposerProps) {
  const [value, setDraft] = useState(initialValue)
  const setValue = (text: string) => {
    setDraft(text)
    onDraftChange?.(text)
  }
  // Le texte courant, pour la dictée qui arrive plus tard (sans effet de bord dans un updater).
  const valueRef = useRef(value)
  useEffect(() => {
    valueRef.current = value
  }, [value])
  // Le curseur de la zone de saisie, là où la dictée s'insère, comme dans Claude Code.
  // null : jamais placé (zone pas encore touchée, ou vidée par un envoi) : à la fin.
  const caret = useRef<number | null>(null)
  // Le curseur à replacer après une dictée, une fois le nouveau texte affiché.
  const pendingCaret = useRef<number | null>(null)
  // L'endroit où la dictée en cours s'insère, figé à son démarrage.
  const [insertAt, setInsertAt] = useState(0)
  const insertAtRef = useRef(0)
  // La dictée s'insère au curseur, sans être envoyée : on peut la relire, puis Entrée.
  const voice = useVoiceInput(
    useCallback(
      (text: string) => {
        const { value: next, caret: after } = insertDictation(
          valueRef.current,
          text,
          insertAtRef.current,
        )
        valueRef.current = next
        // Une dictée suivante reprend juste après celle-ci.
        caret.current = after
        pendingCaret.current = after
        setDraft(next)
        onDraftChange?.(next)
      },
      [onDraftChange],
    ),
  )
  const startDictation = () => {
    const at = caret.current ?? valueRef.current.length
    insertAtRef.current = at
    setInsertAt(at)
    void voice.start()
  }
  const filesInput = useRef<HTMLInputElement>(null)
  const folderInput = useRef<HTMLInputElement>(null)
  // Pendant la dictée, la zone de saisie montre ce que Whisper entend, en surbrillance à
  // l'endroit du curseur, entre le texte déjà saisi ; le texte final le remplace à l'arrêt.
  const dictating = voice.state !== "idle"
  const heard =
    voice.preview && voice.seconds > DRAFT_WINDOW_S ? `… ${voice.preview}` : voice.preview
  const parts = dictationParts(value, heard, insertAt)
  const textarea = useRef<HTMLTextAreaElement>(null)
  const previewMark = useRef<HTMLSpanElement>(null)
  useEffect(() => {
    // L'aperçu s'allonge : on le garde à l'écran.
    if (dictating) previewMark.current?.scrollIntoView({ block: "nearest" })
  }, [dictating, heard])
  useEffect(() => {
    // La dictée finie, le curseur suit le texte dicté : Entrée l'envoie, ou on le corrige.
    const box = textarea.current
    if (dictating || !box || pendingCaret.current === null) return
    box.focus()
    box.setSelectionRange(pendingCaret.current, pendingCaret.current)
    pendingCaret.current = null
  }, [dictating, value])
  const canSend = !dictating && !disabled && !streaming && !busy && !blocked && value.trim() !== ""

  const submit = () => {
    if (!canSend) return
    onSend(value.trim())
    setValue("")
    caret.current = null
  }

  return (
    <form
      onSubmit={(event) => {
        event.preventDefault()
        submit()
      }}
      onKeyDown={(event) => {
        // Échap, où que soit le focus dans le formulaire (y compris sur le bouton micro) :
        // annule la dictée en cours, sinon arrête la réponse qui s'écrit.
        if (event.key !== "Escape") return
        // Traité ici : la page n'interrompt pas une seconde fois.
        if (voice.state === "recording") voice.cancel()
        else if (streaming) onStop()
        else return
        event.preventDefault()
      }}
      className="rounded-2xl border bg-card/60 transition-colors focus-within:border-ring"
    >
      {attachments && <div className="px-3 pt-3">{attachments}</div>}
      {blocked && (
        <p role="status" className="px-4 pt-2 text-xs text-amber-600 dark:text-amber-400">
          {blocked}
        </p>
      )}
      {notices}
      {dictating ? (
        // Rien à taper pendant la dictée : la zone montre le texte saisi et, à sa place,
        // ce que Whisper entend, distinct du reste jusqu'au texte final.
        <div
          role="textbox"
          aria-readonly
          aria-label="Message"
          aria-busy
          className="max-h-60 min-h-12 w-full overflow-y-auto px-4 py-3 text-base break-words whitespace-pre-wrap md:text-sm"
        >
          {parts.before}
          <span
            ref={previewMark}
            className="rounded-sm bg-primary/10 text-primary decoration-primary/40 decoration-dotted underline-offset-4 [&:not(:empty)]:underline"
          >
            {parts.inserted}
          </span>
          {/* Le curseur de la dictée : là où le texte s'écrit. */}
          <span
            aria-hidden
            className="ml-px inline-block h-[1.1em] w-0.5 translate-y-[0.15em] animate-pulse bg-primary"
          />
          {parts.after}
          {!value && !heard && (
            <span className="text-muted-foreground">
              {voice.state === "recording" ? "Listening…" : "Transcribing…"}
            </span>
          )}
        </div>
      ) : (
        <Textarea
          ref={textarea}
          value={value}
          onChange={(event) => {
            setValue(event.target.value)
            caret.current = event.target.selectionStart
          }}
          // Le curseur, gardé pour la dictée : cliquer sur le micro fait perdre le focus.
          onSelect={(event) => {
            caret.current = event.currentTarget.selectionStart
          }}
          onKeyDown={(event) => {
            // Entrée envoie, Maj+Entrée ajoute une ligne. isComposing : ignore une saisie
            // encore en cours de composition (claviers japonais, chinois…).
            if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
              event.preventDefault()
              submit()
            }
          }}
          onPaste={(event) => {
            // Coller un fichier copié (ou une capture d'écran) le joint au message.
            const files = Array.from(event.clipboardData.files)
            if (!onAttach || files.length === 0) return
            event.preventDefault()
            onAttach(files.map((file) => ({ file })))
          }}
          placeholder={placeholder ?? (disabled ? "No model available" : "Ask the Netherbrain…")}
          disabled={disabled}
          rows={1}
          aria-label="Message"
          className="max-h-60 min-h-12 resize-none border-0 bg-transparent px-4 py-3 shadow-none focus-visible:ring-0 dark:bg-transparent"
        />
      )}
      <div className="flex items-center gap-1.5 px-2 pb-2">
        {onAttach && (
          <>
            <DropdownMenu>
              <DropdownMenuTrigger
                render={
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    aria-label="Attach files or a folder"
                    disabled={disabled}
                  />
                }
              >
                <Plus />
              </DropdownMenuTrigger>
              <DropdownMenuContent className="w-60">
                <DropdownMenuItem onClick={() => filesInput.current?.click()}>
                  <Paperclip />
                  <MenuLabel hint="Read-only copies for the model">Add files</MenuLabel>
                </DropdownMenuItem>
                <DropdownMenuItem onClick={() => folderInput.current?.click()}>
                  <FolderUp />
                  <MenuLabel hint={`Read-only copies, up to ${MAX_FILES} files`}>
                    Add a folder
                  </MenuLabel>
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
            <input
              ref={filesInput}
              type="file"
              multiple
              hidden
              onChange={(event) => {
                const files = Array.from(event.target.files ?? [])
                if (files.length > 0) onAttach(files.map((file) => ({ file })))
                // Permet de rejoindre le même fichier juste après.
                event.target.value = ""
              }}
            />
            <input
              ref={folderInput}
              type="file"
              hidden
              // Choisir un dossier entier : l'attribut n'est pas dans les types de React.
              {...{ webkitdirectory: "" }}
              onChange={(event) => {
                const files = event.target.files
                if (files) onAttach(filesFromFolderInput(files), files.length)
                event.target.value = ""
              }}
            />
          </>
        )}
        {toolbar}
        <div className="ml-auto flex items-center gap-1.5">
          {voice.error && voice.state === "idle" && (
            <span role="status" className="text-xs text-destructive">
              {voice.error}
            </span>
          )}
          {voice.state === "recording" && (
            <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
              <span className="size-2 animate-pulse rounded-full bg-destructive" />
              {Math.floor(voice.seconds / 60)}:{String(voice.seconds % 60).padStart(2, "0")}
            </span>
          )}
          {voice.available && (
            <Button
              type="button"
              size="icon"
              variant={voice.state === "recording" ? "destructive" : "ghost"}
              disabled={disabled || voice.state === "transcribing"}
              onClick={() => (voice.state === "recording" ? voice.stop() : startDictation())}
              aria-label={voice.state === "recording" ? "Stop and transcribe" : "Dictate"}
              title={
                voice.state === "recording"
                  ? "Stop and transcribe (Esc cancels)"
                  : voice.state === "transcribing"
                    ? "Transcribing on your machine…"
                    : "Dictate: transcribed on your machine"
              }
            >
              {voice.state === "transcribing" ? (
                <LoaderCircle className="animate-spin" />
              ) : voice.state === "recording" ? (
                <MicOff />
              ) : (
                <Mic />
              )}
            </Button>
          )}
          {streaming ? (
            <Button
              type="button"
              size="icon"
              variant="secondary"
              onClick={onStop}
              aria-label="Stop"
            >
              <Square className="fill-current" />
            </Button>
          ) : (
            <Button
              type="submit"
              size="icon"
              disabled={!canSend}
              aria-label="Send"
              title={blocked ?? (busy ? "Wait until the attached files are read" : undefined)}
            >
              <ArrowUp />
            </Button>
          )}
        </div>
      </div>
    </form>
  )
}

function MenuLabel({ children, hint }: { children: ReactNode; hint: string }) {
  return (
    <span className="flex flex-col">
      {children}
      <span className="text-xs text-muted-foreground">{hint}</span>
    </span>
  )
}

interface ComposerNoticeProps {
  children: ReactNode
  /** warning : ce qui empêche d'obtenir ce qu'on attend ; info : un simple rappel. */
  tone?: "info" | "warning"
  /** Un bouton qui règle le problème d'un clic. */
  action?: ReactNode
  onDismiss?: () => void
}

/** Une remarque sous les fichiers joints : ce qui risque de ne pas marcher, et comment faire. */
export function ComposerNotice({
  children,
  tone = "info",
  action,
  onDismiss,
}: ComposerNoticeProps) {
  return (
    <div
      role="status"
      className={cn(
        "flex flex-wrap items-center gap-x-3 gap-y-1 px-4 pt-2 text-xs",
        tone === "warning" ? "text-amber-600 dark:text-amber-400" : "text-muted-foreground",
      )}
    >
      <span className="min-w-0 flex-1">{children}</span>
      {action}
      {onDismiss && (
        <button
          type="button"
          onClick={onDismiss}
          aria-label="Dismiss"
          className="rounded p-0.5 text-muted-foreground hover:bg-accent hover:text-foreground"
        >
          <X className="size-3.5" />
        </button>
      )}
    </div>
  )
}
