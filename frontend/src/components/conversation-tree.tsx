"use client"

import {
  ChevronRight,
  Folder,
  FolderPlus,
  FolderSymlink,
  Plus,
  Search,
  SquarePen,
  Trash2,
  TriangleAlert,
  X,
} from "lucide-react"
import { useEffect, useRef, useState, type ReactNode } from "react"

import { HistoryRow, HistoryUnavailable } from "@/components/history-list"
import { Button } from "@/components/ui/button"
import { useConversationSearch } from "@/hooks/use-conversation-search"
import type { ConversationSummary, Project } from "@/lib/api"
import { groupConversations } from "@/lib/projects"
import { chatPath } from "@/lib/routes"
import { cn } from "@/lib/utils"

interface ConversationTreeProps {
  projects: Project[]
  conversations: ConversationSummary[]
  status: "loading" | "ready" | "error"
  activeConversationId: string | null
  activeProjectId: string | null
  onSelect: (conversation: ConversationSummary) => void
  /** Nouvelle conversation, dans le projet donné (null : une simple discussion). */
  onNewChat: (projectId: string | null) => void
  onDelete: (id: string) => void
  onRename: (id: string, title: string) => Promise<void>
  onAddProject: () => void
  onDeleteProject: (project: Project) => void
  onEditFolders: (project: Project) => void
}

/**
 * La barre latérale du chat, façon Claude Code : chaque projet (un dossier) avec ses
 * conversations, puis les discussions qui n'appartiennent à aucun projet.
 */
export function ConversationTree({
  projects,
  conversations,
  status,
  activeConversationId,
  activeProjectId,
  onSelect,
  onNewChat,
  onDelete,
  onRename,
  onAddProject,
  onDeleteProject,
  onEditFolders,
}: ConversationTreeProps) {
  const [query, setQuery] = useState("")
  const search = useConversationSearch(query, conversations)
  const searchInput = useRef<HTMLInputElement>(null)
  // Ctrl+K (Cmd+K sur Mac) : chercher dans l'historique, où que soit le focus.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key.toLowerCase() !== "k" || !(event.ctrlKey || event.metaKey)) return
      event.preventDefault()
      searchInput.current?.focus()
      searchInput.current?.select()
    }
    window.addEventListener("keydown", onKeyDown)
    return () => window.removeEventListener("keydown", onKeyDown)
  }, [])
  // Les projets repliés par l'utilisateur ; tous sont dépliés par défaut.
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(new Set())
  const { byProject, loose } = groupConversations(conversations, projects)

  const toggle = (id: string) =>
    setCollapsed((previous) => {
      const next = new Set(previous)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })

  const row = (conversation: ConversationSummary) => (
    <HistoryRow
      key={conversation.id}
      item={{ id: conversation.id, title: conversation.title ?? "Untitled" }}
      active={conversation.id === activeConversationId}
      onSelect={() => onSelect(conversation)}
      onDelete={onDelete}
      onRename={onRename}
      href={chatPath(conversation.id)}
    />
  )

  const select = (conversation: ConversationSummary) => {
    setQuery("")
    onSelect(conversation)
  }

  return (
    <>
      <div className="border-t px-3 pt-3 pb-2">
        <Button variant="outline" className="w-full justify-start" onClick={() => onNewChat(null)}>
          <Plus />
          New chat
        </Button>
        <div className="relative mt-2">
          <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
          <input
            ref={searchInput}
            type="search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Escape" && query) {
                event.preventDefault()
                setQuery("")
              }
            }}
            placeholder="Search chats"
            aria-label="Search chats (Ctrl+K)"
            title="Search titles and messages (Ctrl+K)"
            className="h-8 w-full rounded-md border border-input bg-transparent pr-7 pl-8 text-sm outline-none placeholder:text-muted-foreground focus-visible:border-ring [&::-webkit-search-cancel-button]:hidden"
          />
          {query && (
            <button
              type="button"
              onClick={() => {
                setQuery("")
                searchInput.current?.focus()
              }}
              aria-label="Clear the search"
              className="absolute top-1/2 right-1.5 -translate-y-1/2 rounded p-0.5 text-muted-foreground hover:text-foreground"
            >
              <X className="size-3.5" />
            </button>
          )}
        </div>
      </div>

      <nav aria-label="History" className="flex-1 overflow-y-auto px-2 pb-4">
        {search.status !== "idle" ? (
          <SearchResults
            state={search}
            activeConversationId={activeConversationId}
            onSelect={select}
            onDelete={onDelete}
            onRename={onRename}
          />
        ) : status === "error" ? (
          <HistoryUnavailable />
        ) : (
          <>
            <SectionTitle
              action={
                <IconButton label="Add a project" onClick={onAddProject}>
                  <FolderPlus />
                </IconButton>
              }
            >
              Projects
            </SectionTitle>
            {status === "ready" && projects.length === 0 && (
              <button
                type="button"
                onClick={onAddProject}
                className="w-full rounded-md px-2 py-1.5 text-left text-xs text-muted-foreground hover:bg-accent hover:text-foreground"
              >
                Link a folder to chat about its code.
              </button>
            )}
            <ul className="flex flex-col gap-0.5">
              {projects.map((project) => {
                const open = !collapsed.has(project.id)
                const items = byProject.get(project.id) ?? []
                const current = project.id === activeProjectId && activeConversationId === null
                return (
                  <li key={project.id}>
                    <div
                      className={cn(
                        "group relative flex items-center rounded-md hover:bg-accent",
                        current && "bg-accent",
                      )}
                    >
                      <button
                        type="button"
                        onClick={() => toggle(project.id)}
                        aria-expanded={open}
                        title={
                          project.available ? project.path : `Folder not found: ${project.path}`
                        }
                        className="flex min-w-0 flex-1 items-center gap-1.5 py-1.5 pr-20 pl-1 text-left text-sm"
                      >
                        <ChevronRight
                          className={cn(
                            "size-3.5 shrink-0 text-muted-foreground transition-transform",
                            open && "rotate-90",
                          )}
                        />
                        {project.available ? (
                          <Folder className="size-4 shrink-0 text-primary" />
                        ) : (
                          <TriangleAlert className="size-4 shrink-0 text-destructive" />
                        )}
                        <span className="truncate">{project.name}</span>
                      </button>
                      <div className="absolute right-1 flex opacity-0 group-hover:opacity-100 focus-within:opacity-100">
                        <IconButton
                          label={`New chat in ${project.name}`}
                          onClick={() => onNewChat(project.id)}
                        >
                          <SquarePen />
                        </IconButton>
                        <IconButton
                          label={`Linked folders of ${project.name}`}
                          onClick={() => onEditFolders(project)}
                        >
                          <FolderSymlink />
                        </IconButton>
                        <IconButton
                          label={`Remove the project ${project.name}`}
                          onClick={() => onDeleteProject(project)}
                          destructive
                        >
                          <Trash2 />
                        </IconButton>
                      </div>
                    </div>
                    {open && (
                      <ul className="ml-3 flex flex-col gap-0.5 border-l pl-1.5">
                        {items.length === 0 ? (
                          <li className="px-2 py-1 text-xs text-muted-foreground">
                            No conversations yet.
                          </li>
                        ) : (
                          items.map(row)
                        )}
                      </ul>
                    )}
                  </li>
                )
              })}
            </ul>

            <SectionTitle>Chats</SectionTitle>
            {status === "ready" && loose.length === 0 ? (
              <p className="px-2 text-xs text-muted-foreground">No conversations yet.</p>
            ) : (
              <ul className="flex flex-col gap-0.5">{loose.map(row)}</ul>
            )}
          </>
        )}
      </nav>
    </>
  )
}

/** Les conversations trouvées, avec le passage qui correspond sous le titre. */
function SearchResults({
  state,
  activeConversationId,
  onSelect,
  onDelete,
  onRename,
}: {
  state: Exclude<ReturnType<typeof useConversationSearch>, { status: "idle" }>
  activeConversationId: string | null
  onSelect: (conversation: ConversationSummary) => void
  onDelete: (id: string) => void
  onRename: (id: string, title: string) => Promise<void>
}) {
  if (state.status === "searching")
    return <p className="px-2 pt-2 text-xs text-muted-foreground">Searching…</p>
  if (state.status === "error")
    return <p className="px-2 pt-2 text-xs text-muted-foreground">Search unavailable.</p>
  if (state.results.length === 0)
    return <p className="px-2 pt-2 text-xs text-muted-foreground">No chat matches.</p>
  return (
    <>
      <SectionTitle>
        {state.results.length === 1 ? "1 result" : `${state.results.length} results`}
      </SectionTitle>
      <ul className="flex flex-col gap-0.5">
        {state.results.map((match) => (
          <HistoryRow
            key={match.id}
            item={{
              id: match.id,
              title: match.title ?? "Untitled",
              subtitle: match.snippet ?? undefined,
            }}
            active={match.id === activeConversationId}
            onSelect={() => onSelect(match)}
            onDelete={onDelete}
            onRename={onRename}
            href={chatPath(match.id)}
          />
        ))}
      </ul>
    </>
  )
}

function SectionTitle({ children, action }: { children: ReactNode; action?: ReactNode }) {
  return (
    <div className="mt-3 mb-1 flex items-center justify-between px-2 first:mt-1">
      <h2 className="text-xs font-medium text-muted-foreground">{children}</h2>
      {action}
    </div>
  )
}

interface IconButtonProps {
  label: string
  onClick: () => void
  destructive?: boolean
  children: ReactNode
}

function IconButton({ label, onClick, destructive = false, children }: IconButtonProps) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={label}
      title={label}
      className={cn(
        "rounded p-1 text-muted-foreground hover:text-foreground [&_svg]:size-3.5",
        destructive && "hover:text-destructive",
      )}
    >
      {children}
    </button>
  )
}
