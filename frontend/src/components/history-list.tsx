"use client"

import { Ellipsis, ExternalLink, Link2, Pencil, Plus, Trash2 } from "lucide-react"
import { useEffect, useRef, useState } from "react"

import { Button } from "@/components/ui/button"
import { ContextMenu, ContextMenuContent, ContextMenuTrigger } from "@/components/ui/context-menu"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { cn } from "@/lib/utils"

export interface HistoryItem {
  id: string
  title: string
  subtitle?: string
}

interface HistoryListProps {
  items: HistoryItem[]
  status: "loading" | "ready" | "error"
  activeId: string | null
  onSelect: (id: string) => void
  onNew: () => void
  onDelete: (id: string) => void
  newLabel: string
  emptyLabel: string
}

/** L'historique d'une page (conversations ou comparaisons) : ouvrir, créer, supprimer. */
export function HistoryList({
  items,
  status,
  activeId,
  onSelect,
  onNew,
  onDelete,
  newLabel,
  emptyLabel,
}: HistoryListProps) {
  return (
    <>
      <div className="border-t px-3 pt-3 pb-2">
        <Button variant="outline" className="w-full justify-start" onClick={onNew}>
          <Plus />
          {newLabel}
        </Button>
      </div>

      <nav aria-label="History" className="flex-1 overflow-y-auto px-2 pb-4">
        {status === "error" ? (
          <HistoryUnavailable />
        ) : status === "ready" && items.length === 0 ? (
          <p className="px-2 text-xs text-muted-foreground">{emptyLabel}</p>
        ) : (
          <ul className="flex flex-col gap-0.5">
            {items.map((item) => (
              <HistoryRow
                key={item.id}
                item={item}
                active={item.id === activeId}
                onSelect={onSelect}
                onDelete={onDelete}
              />
            ))}
          </ul>
        )}
      </nav>
    </>
  )
}

export function HistoryUnavailable() {
  return (
    <p className="px-2 text-xs text-muted-foreground">
      History unavailable: nothing new will be saved.
    </p>
  )
}

interface HistoryRowProps {
  item: HistoryItem
  active: boolean
  onSelect: (id: string) => void
  onDelete: (id: string) => void
  /** L'adresse de l'élément : la ligne devient un lien, qu'on peut ouvrir dans un nouvel onglet. */
  href?: string
  /**
   * Renommer l'élément. Avec cette fonction, la ligne a son menu (clic droit, ou le bouton
   * « … » au survol) : renommer, ouvrir dans un onglet, copier le lien, supprimer.
   */
  onRename?: (id: string, title: string) => Promise<void>
}

/** Une ligne de l'historique : cliquer l'ouvre ; la corbeille ou le menu, au survol, agissent. */
export function HistoryRow({ item, active, onSelect, onDelete, href, onRename }: HistoryRowProps) {
  const [renaming, setRenaming] = useState(false)
  // Le menu se ferme en rendant le focus à la ligne : pas quand on vient de choisir Renommer,
  // le champ du titre le garde.
  const keepFocus = useRef(false)
  // Après un renommage, le focus revient sur la ligne (utile au clavier).
  const link = useRef<HTMLAnchorElement>(null)
  const refocus = useRef(false)
  useEffect(() => {
    if (renaming || !refocus.current) return
    refocus.current = false
    link.current?.focus()
  }, [renaming])
  const className = cn(
    "flex w-full flex-col rounded-md py-1.5 pr-8 pl-2 text-left hover:bg-accent",
    active && "bg-accent",
  )
  const label = (
    <>
      <span className="truncate text-sm">{item.title}</span>
      {item.subtitle && (
        <span className="truncate text-xs text-muted-foreground">{item.subtitle}</span>
      )}
    </>
  )

  const main = renaming && onRename ? (
    <RenameField
      title={item.title}
      onDone={async (title) => {
        keepFocus.current = false
        refocus.current = true
        setRenaming(false)
        if (title && title !== item.title) await onRename(item.id, title)
      }}
    />
  ) : href ? (
    <a
      ref={link}
      href={href}
      onClick={(event) => {
        // Ctrl, Cmd, Maj ou clic du milieu : le navigateur ouvre un nouvel onglet, comme
        // pour tout lien. Un clic simple, lui, ouvre la conversation sans recharger la page.
        if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey) return
        event.preventDefault()
        onSelect(item.id)
      }}
      // F2 renomme, comme dans un explorateur de fichiers.
      onKeyDown={(event) => {
        if (event.key === "F2" && onRename) {
          event.preventDefault()
          setRenaming(true)
        }
      }}
      aria-current={active ? "page" : undefined}
      title={item.title}
      className={className}
    >
      {label}
    </a>
  ) : (
    <button
      type="button"
      onClick={() => onSelect(item.id)}
      aria-current={active ? "page" : undefined}
      title={item.title}
      className={className}
    >
      {label}
    </button>
  )

  if (!onRename) {
    return (
      <li className="group relative">
        {main}
        <button
          type="button"
          onClick={() => onDelete(item.id)}
          aria-label={`Delete "${item.title}"`}
          className="absolute top-1/2 right-1 -translate-y-1/2 rounded p-1 text-muted-foreground opacity-0 group-hover:opacity-100 hover:text-destructive focus-visible:opacity-100"
        >
          <Trash2 className="size-3.5" />
        </button>
      </li>
    )
  }

  // Les mêmes actions dans le menu du clic droit et dans celui du bouton « … ».
  const items = (
    <>
      <DropdownMenuItem
        onClick={() => {
          keepFocus.current = true
          setRenaming(true)
        }}
      >
        <Pencil />
        Rename
      </DropdownMenuItem>
      {href && (
        <>
          <DropdownMenuItem onClick={() => window.open(href, "_blank", "noopener")}>
            <ExternalLink />
            Open in a new tab
          </DropdownMenuItem>
          <DropdownMenuItem
            onClick={() =>
              void navigator.clipboard
                ?.writeText(new URL(href, window.location.origin).toString())
                .catch(() => {})
            }
          >
            <Link2 />
            Copy link
          </DropdownMenuItem>
        </>
      )}
      <DropdownMenuSeparator />
      <DropdownMenuItem variant="destructive" onClick={() => onDelete(item.id)}>
        <Trash2 />
        Delete
      </DropdownMenuItem>
    </>
  )
  const finalFocus = () => {
    const keep = !keepFocus.current
    keepFocus.current = false
    return keep
  }

  return (
    <ContextMenu>
      <ContextMenuTrigger render={<li className="group relative" />}>
        {main}
        {/* Masqué, pas retiré, pendant le renommage : le menu finit de se fermer proprement. */}
        <DropdownMenu>
          <DropdownMenuTrigger
            aria-label={`Actions for "${item.title}"`}
            hidden={renaming}
            className="absolute top-1/2 right-1 -translate-y-1/2 rounded p-1 text-muted-foreground opacity-0 group-hover:opacity-100 hover:text-foreground focus-visible:opacity-100 data-popup-open:opacity-100"
          >
            <Ellipsis className="size-3.5" />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-48" finalFocus={finalFocus}>
            {items}
          </DropdownMenuContent>
        </DropdownMenu>
      </ContextMenuTrigger>
      <ContextMenuContent finalFocus={finalFocus}>{items}</ContextMenuContent>
    </ContextMenu>
  )
}

/** Le titre en cours de modification : Entrée ou quitter le champ valide, Échap annule. */
function RenameField({
  title,
  onDone,
}: {
  title: string
  onDone: (title: string | null) => Promise<void>
}) {
  const done = useRef(false)
  // Le menu qui se ferme peut reprendre le focus juste après l'ouverture du champ : ce blur-là
  // ne valide pas, le champ reprend le focus.
  const openedAt = useRef(0)
  useEffect(() => {
    openedAt.current = performance.now()
  }, [])
  const finish = (value: string | null) => {
    // Entrée puis la perte du focus qui suit : une seule validation.
    if (done.current) return
    done.current = true
    void onDone(value === null ? null : value.trim())
  }
  return (
    <input
      autoFocus
      defaultValue={title}
      maxLength={200}
      aria-label="Conversation title"
      onFocus={(event) => event.currentTarget.select()}
      onBlur={(event) => {
        const input = event.currentTarget
        if (performance.now() - openedAt.current < 300) {
          requestAnimationFrame(() => input.focus())
          return
        }
        finish(input.value)
      }}
      onKeyDown={(event) => {
        if (event.key === "Enter") {
          event.preventDefault()
          finish(event.currentTarget.value)
        } else if (event.key === "Escape") {
          event.preventDefault()
          finish(null)
        }
      }}
      className="w-full rounded-md border border-ring bg-background px-2 py-1.5 text-sm outline-none"
    />
  )
}
