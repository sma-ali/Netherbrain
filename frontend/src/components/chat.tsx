"use client"

import {
  ArrowDown,
  ChevronRight,
  BrainCircuit,
  Folder,
  FolderSymlink,
  GitBranch,
  RotateCw,
  Search,
  SquarePen,
  Undo2,
  Upload,
  Wrench,
} from "lucide-react"
import { usePathname, useSearchParams } from "next/navigation"
import { Fragment, useEffect, useEffectEvent, useState, type DragEvent } from "react"
import ReactMarkdown from "react-markdown"
import remarkGfm from "remark-gfm"

import { AddProjectDialog } from "@/components/add-project-dialog"
import { ProjectFoldersDialog } from "@/components/project-folders-dialog"
import { AppNav } from "@/components/app-nav"
import { AttachmentChips } from "@/components/attachment-chips"
import { Composer, ComposerNotice } from "@/components/composer"
import { BenchCaseDialog } from "@/components/bench-case-dialog"
import { ConversationTree } from "@/components/conversation-tree"
import { FindBar } from "@/components/find-bar"
import { Message } from "@/components/message"
import { ModelPicker } from "@/components/model-picker"
import { Sidebar } from "@/components/sidebar"
import { formatTokens } from "@/components/message"
import { Button } from "@/components/ui/button"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible"
import { useAttachments } from "@/hooks/use-attachments"
import { useChat, type UIMessage } from "@/hooks/use-chat"
import { useFindInConversation } from "@/hooks/use-find-in-conversation"
import { useModelCheck } from "@/hooks/use-model-check"
import { useModelMemory } from "@/hooks/use-model-memory"
import { useStickToBottom } from "@/hooks/use-stick-to-bottom"
import { useModels } from "@/hooks/use-models"
import { useSavedList } from "@/hooks/use-saved-list"
import {
  deleteConversation,
  deleteProject,
  listConversations,
  listProjects,
  renameConversation,
  modelKey,
  type ConversationSummary,
  type Project,
  type ProviderStatus,
  type RevertResult,
} from "@/lib/api"
import {
  filesFromDrop,
  imageBlocker,
  isImage,
  isLargeFolder,
  type PickedFile,
} from "@/lib/attachments"
import { AUTO_COMPACT_RATIO, contextUsage, type ContextUsage } from "@/lib/context"
import { writes } from "@/lib/diff"
import { defaultModel, rememberPick } from "@/lib/models"
import { chatPath, conversationIdFromPath } from "@/lib/routes"
import { cn } from "@/lib/utils"

export function Chat() {
  const models = useModels()
  const conversations = useSavedList(listConversations, deleteConversation)
  // On enregistre tant que l'historique répond. S'il est indisponible, le chat continue
  // de fonctionner sans rien enregistrer (dégradation gracieuse).
  const {
    conversationId,
    messages,
    status,
    send,
    stop,
    open,
    reset,
    approve,
    rate,
    ensureConversation,
    revert,
    summary,
    measuredFrom,
    compacting,
    compact,
  } = useChat({
    persist: conversations.status !== "error",
    onSaved: conversations.refresh,
  })

  const projects = useSavedList(listProjects, deleteProject)
  // Le projet de la conversation affichée, ou celui d'une nouvelle conversation.
  const searchParams = useSearchParams()
  // Une conversation a son adresse (/c/<id>) ; une nouvelle, celle de son projet (/?project=<id>).
  const pathname = usePathname()
  const addressedConversationId = conversationIdFromPath(pathname)
  const [projectId, setProjectId] = useState<string | null>(() => searchParams.get("project"))
  const project = projects.items.find((p) => p.id === projectId) ?? null
  const [addingProject, setAddingProject] = useState(false)

  // Mode agent : actif par défaut, comme dans Claude Code, dès qu'il est possible (un projet
  // dont le dossier existe, et un modèle qui sait appeler des outils).
  const [agent, setAgent] = useState(true)
  // Le texte en cours de saisie : le garde-fou du modèle le lit.
  const [draft, setDraft] = useState("")
  // Une question à garder dans le banc d'essai (fenêtre ouverte), ou null.
  const [benchDraft, setBenchDraft] = useState<{ prompt: string } | null>(null)

  // Les fichiers joints partent avec le prochain message. Ils vivent côté serveur : sans
  // l'historique, on ne peut pas en joindre.
  const attachments = useAttachments()
  const canAttach = conversations.status !== "error"
  const [dragging, setDragging] = useState(false)
  // Un dossier joint trop gros : on propose d'en faire un projet.
  const [largeFolder, setLargeFolder] = useState(false)

  // Le modèle choisi pour cette conversation ; null : celui proposé par défaut. Le catalogue
  // peut en présélectionner un via l'URL : /?model=ollama/qwen3:8b
  const [selectedKey, setSelectedKey] = useState<string | null>(() => searchParams.get("model"))
  const { memory, remember } = useModelMemory()
  // Dans un projet, l'agent est possible : le modèle par défaut doit savoir utiliser des outils.
  const agentContext = project !== null && project.available && conversations.status !== "error"
  // État dérivé : le modèle choisi, sinon le dernier retenu pour cet usage, sinon un modèle capable.
  const model =
    models.models.find((m) => modelKey(m) === selectedKey) ??
    defaultModel(models.models, agentContext, memory)

  const pickModel = (key: string) => {
    setSelectedKey(key)
    const picked = models.models.find((m) => modelKey(m) === key)
    if (picked) remember(rememberPick(memory, picked, agentContext))
  }

  // Suit la réponse pendant qu'elle s'affiche, sauf si l'utilisateur est remonté pour lire.
  const {
    ref: scrollRef,
    onScroll,
    onWheel,
    atBottom,
    jumpToBottom,
  } = useStickToBottom(messages, messages.length === 0)

  // Ctrl+F : chercher dans la conversation ouverte. La recherche ne vit que le temps de la
  // conversation : en ouvrir une autre la ferme.
  const [finding, setFinding] = useState(false)
  const [findQuery, setFindQuery] = useState("")
  const find = useFindInConversation(scrollRef, finding ? findQuery : "", messages)
  const closeFind = () => {
    setFinding(false)
    setFindQuery("")
  }
  const [findFor, setFindFor] = useState(conversationId)
  if (findFor !== conversationId) {
    // Ajusté pendant le rendu, comme le recommande React, plutôt que dans un effet.
    setFindFor(conversationId)
    setFinding(false)
    setFindQuery("")
  }
  const openFind = useEffectEvent((event: KeyboardEvent) => {
    if (event.key.toLowerCase() !== "f" || !(event.ctrlKey || event.metaKey) || event.altKey) return
    // Sans conversation, rien à chercher : la recherche du navigateur garde la main.
    if (messages.length === 0 || document.querySelector("[role=dialog]")) return
    event.preventDefault()
    setFinding(true)
    const input = document.querySelector<HTMLInputElement>("[data-find-input]")
    input?.focus()
    input?.select()
  })
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => openFind(event)
    window.addEventListener("keydown", onKeyDown)
    return () => window.removeEventListener("keydown", onKeyDown)
  }, [])

  // Change l'adresse sans recharger la page : Next.js synchronise usePathname avec l'historique
  // du navigateur, et les boutons précédent / suivant fonctionnent.
  const navigate = (path: string, replace = false) => {
    if (window.location.pathname + window.location.search === path) return
    if (replace) window.history.replaceState(null, "", path)
    else window.history.pushState(null, "", path)
  }

  // Changer de conversation remet le modèle proposé par défaut pour ce nouveau contexte :
  // un modèle sans outils choisi pour discuter ne suit pas dans un projet.
  const showConversation = (id: string, knownProjectId: string | null) => {
    setProjectId(knownProjectId)
    setSelectedKey(null)
    setLargeFolder(false)
    attachments.clear()
    // Ouverte depuis son adresse, la conversation n'est pas forcément déjà dans la liste :
    // son projet arrive avec son contenu.
    void open(id).then((conversation) => {
      if (conversation) setProjectId(conversation.project_id)
    })
  }

  const startChat = (inProject: string | null) => {
    setProjectId(inProject)
    setSelectedKey(null)
    setLargeFolder(false)
    attachments.clear()
    reset()
  }

  const openConversation = (conversation: ConversationSummary) => {
    navigate(chatPath(conversation.id))
    showConversation(conversation.id, conversation.project_id)
  }

  const newChat = (inProject: string | null) => {
    navigate(chatPath(null, inProject))
    startChat(inProject)
  }

  // Ouverte depuis son adresse (lien, favori, rechargement) : la conversation s'affiche dès le
  // chargement, et son projet arrive avec son contenu.
  const openAddressed = useEffectEvent(() => {
    const id = conversationIdFromPath(window.location.pathname)
    if (id === null) return
    void open(id).then((conversation) => {
      if (conversation) setProjectId(conversation.project_id)
    })
  })
  useEffect(() => openAddressed(), [])

  // Précédent / suivant : le navigateur change l'adresse tout seul, on affiche ce qu'elle
  // désigne. useEffectEvent lit l'état le plus récent sans réabonner l'écouteur à chaque rendu.
  const followHistory = useEffectEvent(() => {
    const id = conversationIdFromPath(window.location.pathname)
    if (id === conversationId) return
    if (id === null) startChat(new URLSearchParams(window.location.search).get("project"))
    else showConversation(id, conversations.items.find((c) => c.id === id)?.project_id ?? null)
  })
  useEffect(() => {
    const onPopState = () => followHistory()
    window.addEventListener("popstate", onPopState)
    return () => window.removeEventListener("popstate", onPopState)
  }, [])

  // Une conversation vient d'être créée (premier message, premier fichier) : elle prend son
  // adresse, en remplaçant celle de la page vide pour que « précédent » n'y revienne pas.
  const followConversation = useEffectEvent((id: string | null) => {
    if (id !== null && id !== addressedConversationId) navigate(chatPath(id), true)
  })
  useEffect(() => followConversation(conversationId), [conversationId])

  // Échap interrompt la réponse où que soit le focus, comme dans Claude Code ; une fenêtre
  // ouverte garde Échap pour se fermer.
  const interrupt = useEffectEvent((event: KeyboardEvent) => {
    if (event.key !== "Escape" || event.defaultPrevented || status !== "streaming") return
    if (document.querySelector("[role=dialog]")) return
    stop()
  })
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => interrupt(event)
    window.addEventListener("keydown", onKeyDown)
    return () => window.removeEventListener("keydown", onKeyDown)
  }, [])

  // Le titre de l'onglet : celui de la conversation.
  const title = conversations.items.find((c) => c.id === conversationId)?.title
  useEffect(() => {
    document.title = title ? `${title} · Netherbrain` : "Netherbrain"
  }, [title])

  const attach = (picked: PickedFile[], total?: number) => {
    if (!canAttach) return
    if (isLargeFolder(picked, total)) setLargeFolder(true)
    void attachments.add(picked, () => ensureConversation(projectId))
  }

  // Glisser-déposer : des fichiers ou des dossiers entiers, n'importe où sur la conversation.
  const carriesFiles = (event: DragEvent) => event.dataTransfer.types.includes("Files")

  const handleDragOver = (event: DragEvent<HTMLDivElement>) => {
    if (!canAttach || !carriesFiles(event)) return
    event.preventDefault()
    setDragging(true)
  }

  const handleDragLeave = (event: DragEvent<HTMLDivElement>) => {
    // dragleave se déclenche aussi en passant sur un élément enfant : on n'efface la zone
    // de dépôt qu'en quittant vraiment la conversation.
    if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragging(false)
  }

  const handleDrop = (event: DragEvent<HTMLDivElement>) => {
    if (!canAttach || !carriesFiles(event)) return
    event.preventDefault()
    setDragging(false)
    void filesFromDrop(event.dataTransfer).then(attach)
  }

  const handleDelete = async (id: string) => {
    if (!window.confirm("Delete this conversation?")) return
    try {
      await conversations.remove(id)
      if (id === conversationId) newChat(projectId)
    } catch (error) {
      window.alert(error instanceof Error ? error.message : String(error))
    }
  }

  const handleRename = async (id: string, title: string) => {
    try {
      await renameConversation(id, title)
      conversations.refresh()
    } catch (error) {
      window.alert(error instanceof Error ? error.message : String(error))
    }
  }

  const handleDeleteProject = async (removed: Project) => {
    const question = `Remove the project "${removed.name}"? Its conversations are kept, and its folder is not touched.`
    if (!window.confirm(question)) return
    try {
      await projects.remove(removed.id)
      if (removed.id === projectId) setProjectId(null)
      // Ses conversations n'ont plus de projet : elles passent dans « Chats ».
      conversations.refresh()
    } catch (error) {
      window.alert(error instanceof Error ? error.message : String(error))
    }
  }

  // Le projet dont on règle les dossiers liés : son identifiant, pour suivre la liste rechargée.
  const [editingFolders, setEditingFolders] = useState<string | null>(null)

  const handleProjectCreated = (created: Project) => {
    setAddingProject(false)
    projects.refresh()
    newChat(created.id)
  }

  const streaming = status === "streaming"
  const canUseAgent =
    conversations.status !== "error" &&
    project !== null &&
    project.available &&
    model?.tools === true
  const agentOn = agent && canUseAgent
  const agentHint = !project?.available
    ? "The project's folder is missing"
    : model?.tools !== true
      ? `${model?.id ?? "This model"} cannot use tools: pick another model`
      : agentOn
        ? "The model can read, search and change the project's files, asking you first"
        : "Let the model read, search and change the project's files"

  // Dans un projet, avec un modèle sans outils : dire pourquoi l'agent est impossible, et
  // proposer d'un clic le modèle capable qu'on aurait eu par défaut.
  const capable =
    agentContext && model && !model.tools ? defaultModel(models.models, true, memory) : null
  const guard = useModelCheck(model ?? null, draft, {
    agent: agentOn,
    images: attachments.items.some(isImage),
    scope: conversationId,
  })
  const suggested = guard.check?.suggestion
    ? models.models.find(
        (m) =>
          m.provider === guard.check?.suggestion?.provider &&
          m.id === guard.check?.suggestion?.model,
      )
    : undefined
  // La place prise dans la fenêtre du modèle, et le compactage (à la main ou automatique).
  const usage = contextUsage(messages.slice(measuredFrom), model?.context_window)
  const [compactError, setCompactError] = useState<string | null>(null)
  const runCompact = async () => {
    if (!model || !conversationId) return
    setCompactError(null)
    try {
      await compact(model)
    } catch (error) {
      setCompactError(error instanceof Error ? error.message : String(error))
    }
  }

  // Annuler les écritures de l'agent : celles de cette réponse et des suivantes, après accord.
  const [reverted, setReverted] = useState<RevertResult | { error: string } | null>(null)
  const handleRevert = async (index: number) => {
    const later = messages.slice(index + 1).some((message) => pendingWrites(message) > 0)
    const question = `Put back the files this answer${later ? " and the later ones" : ""} changed, as they were before? Files you changed since are left alone. Commands the agent ran are not undone.`
    if (!window.confirm(question)) return
    try {
      setReverted(await revert(messages[index].id))
    } catch (error) {
      setReverted({ error: error instanceof Error ? error.message : String(error) })
    }
  }

  const notices = (
    <>
      {guard.check && suggested && (
        <ComposerNotice
          tone="warning"
          onDismiss={guard.keep}
          action={
            <Button
              type="button"
              size="xs"
              variant="outline"
              onClick={() => pickModel(modelKey(suggested))}
            >
              Use {suggested.id}
            </Button>
          }
        >
          <span title={guard.check.suggestion?.reasons.join("\n")}>{guard.check.message}</span>
        </ComposerNotice>
      )}
      {project && model && agentContext && !model.tools && (
        <ComposerNotice
          tone="warning"
          action={
            capable?.tools && (
              <Button
                type="button"
                size="xs"
                variant="outline"
                onClick={() => pickModel(modelKey(capable))}
              >
                Use {capable.id}
              </Button>
            )
          }
        >
          {model.id} can&apos;t use tools: it can&apos;t read or change the files of {project.name}.
        </ComposerNotice>
      )}
      {project && attachments.items.length > 0 && (
        <ComposerNotice>
          Attached files are read-only copies. To let the agent change a file, put it in the
          project&apos;s folder.
        </ComposerNotice>
      )}
      {reverted && (
        <ComposerNotice
          tone={"error" in reverted || reverted.conflicts.length > 0 ? "warning" : "info"}
          onDismiss={() => setReverted(null)}
        >
          {"error" in reverted ? (
            <>Could not undo the changes: {reverted.error}</>
          ) : (
            <>
              {reverted.restored.length > 0 &&
                `Put back ${reverted.restored.length} ${reverted.restored.length === 1 ? "file" : "files"} as before: ${[...new Set(reverted.restored)].join(", ")}. `}
              {reverted.conflicts.length > 0 &&
                `Left alone: ${reverted.conflicts.map((c) => `${c.path} (${c.reason})`).join(", ")}.`}
            </>
          )}
        </ComposerNotice>
      )}
      {compacting && (
        <ComposerNotice>
          Compacting: {model?.id} summarizes the older messages so the conversation fits in its
          context window again…
        </ComposerNotice>
      )}
      {compactError && (
        <ComposerNotice tone="warning" onDismiss={() => setCompactError(null)}>
          Could not compact the conversation: {compactError}
        </ComposerNotice>
      )}
      {largeFolder && (
        <ComposerNotice
          tone="warning"
          onDismiss={() => setLargeFolder(false)}
          action={
            <Button
              type="button"
              size="xs"
              variant="outline"
              onClick={() => setAddingProject(true)}
            >
              Add a project
            </Button>
          }
        >
          Big folder: only part of it was attached, as read-only copies. To let the agent read and
          change a whole codebase, add it as a project instead: nothing is imported.
        </ComposerNotice>
      )}
    </>
  )

  // Refaire la dernière réponse, avec le modèle choisi maintenant : c'est aussi la façon de
  // comparer deux modèles sur la même question, sans quitter la conversation.
  const lastQuestion = messages.findLast((message) => message.role === "user")
  // Le dernier message résumé : la séparation « compacted » vient juste après.
  const compactedIndex = summary
    ? messages.findIndex((message) => (message.serverId ?? message.id) === summary.until)
    : -1
  const handleRegenerate = () => {
    if (!model || !lastQuestion) return
    void send(lastQuestion.content, model, { projectId, agent: agentOn, regenerate: true })
  }

  const handleSend = async (text: string) => {
    if (!model) return
    // Les commandes de Claude Code : /compact résume, /clear repart d'une conversation vide.
    if (text === "/compact") return void runCompact()
    if (text === "/clear") return newChat(projectId)
    const ready = attachments.ready
    // Presque pleine : on compacte d'abord, sinon Ollama tronquerait le début en silence.
    if (usage && usage.ratio >= AUTO_COMPACT_RATIO && conversations.status !== "error") {
      await runCompact()
    }
    void send(text, model, { projectId, agent: agentOn, attachments: ready })
    attachments.clear()
    setLargeFolder(false)
  }

  return (
    <div className="flex h-dvh">
      <Sidebar>
        <ConversationTree
          projects={projects.items}
          conversations={conversations.items}
          status={conversations.status}
          activeConversationId={conversationId}
          activeProjectId={projectId}
          onSelect={openConversation}
          onNewChat={newChat}
          onDelete={handleDelete}
          onRename={handleRename}
          onAddProject={() => setAddingProject(true)}
          onDeleteProject={handleDeleteProject}
          onEditFolders={(edited) => setEditingFolders(edited.id)}
        />
      </Sidebar>
      <AddProjectDialog
        open={addingProject}
        onOpenChange={setAddingProject}
        onCreated={handleProjectCreated}
      />
      <ProjectFoldersDialog
        project={projects.items.find((p) => p.id === editingFolders) ?? null}
        onClose={() => setEditingFolders(null)}
        onChanged={() => projects.refresh()}
      />
      <BenchCaseDialog draft={benchDraft} onClose={() => setBenchDraft(null)} />

      <div
        className="relative flex min-w-0 flex-1 flex-col"
        onDragOver={handleDragOver}
        onDragLeave={handleDragLeave}
        onDrop={handleDrop}
      >
        {dragging && (
          <div className="pointer-events-none absolute inset-3 z-20 flex flex-col items-center justify-center gap-2 rounded-2xl border-2 border-dashed border-primary bg-background/85 text-center backdrop-blur-sm">
            <Upload className="size-8 text-primary" />
            <p className="font-medium">Drop files or folders to attach them</p>
            <p className="text-xs text-muted-foreground">
              Read-only copies of images, PDFs and any text file: code, Markdown, CSV…
            </p>
          </div>
        )}

        <header className="flex h-12 items-center gap-3 border-b px-4">
          <AppNav compact className="md:hidden" />
          <h1 className="min-w-0 truncate text-sm font-medium">
            {title ?? (project ? project.name : "New chat")}
          </h1>
          <div className="ml-auto flex items-center gap-2">
            {finding ? (
              <FindBar
                query={findQuery}
                onQueryChange={setFindQuery}
                count={find.count}
                index={find.index}
                onNext={find.next}
                onPrevious={find.previous}
                onClose={closeFind}
              />
            ) : (
              <Button
                variant="ghost"
                size="icon"
                onClick={() => setFinding(true)}
                disabled={messages.length === 0}
                aria-label="Find in this chat"
                title="Find in this chat (Ctrl+F)"
              >
                <Search />
              </Button>
            )}
            <Button
              variant="ghost"
              size="icon"
              onClick={() => newChat(projectId)}
              disabled={messages.length === 0}
              aria-label="New chat"
            >
              <SquarePen />
            </Button>
          </div>
        </header>

        <main
          ref={scrollRef}
          onScroll={onScroll}
          onWheel={onWheel}
          className="flex-1 overflow-y-auto"
        >
          <div className="mx-auto flex w-full max-w-3xl flex-col gap-6 px-4 py-6">
            {messages.length === 0 ? (
              <EmptyState
                error={models.error}
                ready={models.status === "ready"}
                hasModels={models.models.length > 0}
                unavailable={models.providers.filter((p) => !p.available)}
                onRetry={models.retry}
                project={project}
                agent={agentOn}
              />
            ) : (
              messages.map((message, index) => (
                <Fragment key={message.id}>
                  <div className={cn(index <= compactedIndex && "opacity-55")}>
                    <Message
                      message={message}
                      streaming={streaming && index === messages.length - 1}
                      onApprove={approve}
                      onRate={rate}
                      onAddToBench={(prompt) => setBenchDraft({ prompt })}
                      actions={
                        message.role === "assistant" && (
                          <>
                            {pendingWrites(message) > 0 && message.serverId && (
                              <UndoButton
                                count={pendingWrites(message)}
                                onClick={() => void handleRevert(index)}
                              />
                            )}
                            {index === messages.length - 1 && model && lastQuestion && (
                              <RetryButton
                                current={message.model?.id}
                                next={model.id}
                                onClick={handleRegenerate}
                              />
                            )}
                          </>
                        )
                      }
                    />
                  </div>
                  {index === compactedIndex && summary && (
                    <CompactedDivider summary={summary.text} />
                  )}
                </Fragment>
              ))
            )}
          </div>
          {!atBottom && messages.length > 0 && (
            <div className="pointer-events-none sticky bottom-3 flex justify-center">
              <Button
                type="button"
                size="sm"
                variant="secondary"
                className="pointer-events-auto shadow-md"
                onClick={jumpToBottom}
              >
                <ArrowDown />
                {streaming ? "Follow the answer" : "Jump to latest"}
              </Button>
            </div>
          )}
        </main>

        <footer className="mx-auto flex w-full max-w-3xl flex-col gap-1.5 px-4 pb-3">
          <Composer
            onSend={handleSend}
            onDraftChange={setDraft}
            onStop={stop}
            streaming={streaming}
            disabled={!model}
            busy={attachments.busy}
            blocked={imageBlocker(attachments.items, model, models.models)}
            notices={notices}
            onAttach={canAttach ? attach : undefined}
            attachments={
              attachments.items.length > 0 ? (
                <AttachmentChips items={attachments.items} onRemove={attachments.remove} />
              ) : undefined
            }
            toolbar={
              <>
                <ModelPicker
                  models={models.models}
                  providers={models.providers}
                  value={model ? modelKey(model) : null}
                  onChange={pickModel}
                  loading={models.status === "loading"}
                  disabled={streaming}
                  inline
                />
                {project && (
                  <button
                    type="button"
                    aria-pressed={agentOn}
                    disabled={!canUseAgent}
                    onClick={() => setAgent((value) => !value)}
                    title={agentHint}
                    className={cn(
                      "flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs transition-colors hover:bg-accent disabled:cursor-not-allowed disabled:opacity-50",
                      agentOn && "border-primary bg-primary/15 text-primary hover:bg-primary/20",
                    )}
                  >
                    <Wrench className="size-3.5" />
                    Agent
                  </button>
                )}
                {usage && (
                  <ContextGauge
                    usage={usage}
                    onCompact={runCompact}
                    disabled={streaming || compacting}
                  />
                )}
              </>
            }
            placeholder={
              agentOn
                ? `Ask the agent to work on ${project?.name}…`
                : project && model
                  ? `Ask about ${project.name}…`
                  : undefined
            }
          />
          <StatusLine project={project} />
        </footer>
      </div>
    </div>
  )
}

/** Le cercle de Claude Code qui se remplit : la place prise dans la fenêtre du modèle. */
function ContextGauge({
  usage,
  onCompact,
  disabled,
}: {
  usage: ContextUsage
  onCompact: () => void
  disabled: boolean
}) {
  const percent = Math.round(usage.ratio * 100)
  const tone =
    usage.ratio >= AUTO_COMPACT_RATIO
      ? "text-destructive"
      : usage.ratio >= 0.6
        ? "text-amber-500"
        : "text-muted-foreground"
  const radius = 7
  const circumference = 2 * Math.PI * radius
  return (
    <button
      type="button"
      onClick={onCompact}
      disabled={disabled}
      title={`Context: ${formatTokens(usage.used)} of ${formatTokens(usage.window)} tokens (${percent}%). Click or type /compact to summarize the older messages; done for you above ${AUTO_COMPACT_RATIO * 100}%.`}
      className={cn(
        "flex items-center gap-1.5 rounded-full px-2 py-1 font-mono text-xs hover:bg-accent disabled:opacity-50",
        tone,
      )}
    >
      <svg viewBox="0 0 18 18" className="size-4 -rotate-90" aria-hidden>
        <circle
          cx="9"
          cy="9"
          r={radius}
          fill="none"
          stroke="currentColor"
          strokeOpacity={0.2}
          strokeWidth={2.5}
        />
        <circle
          cx="9"
          cy="9"
          r={radius}
          fill="none"
          stroke="currentColor"
          strokeWidth={2.5}
          strokeDasharray={circumference}
          strokeDashoffset={circumference * (1 - usage.ratio)}
          strokeLinecap="round"
        />
      </svg>
      {percent}%
    </button>
  )
}

/** Où la conversation a été compactée : au-dessus, le modèle ne voit plus que le résumé. */
function CompactedDivider({ summary }: { summary: string }) {
  return (
    <Collapsible className="flex flex-col gap-2">
      <div className="flex items-center gap-3 text-xs text-muted-foreground">
        <span className="h-px flex-1 bg-border" />
        <CollapsibleTrigger className="group flex items-center gap-1.5 hover:text-foreground">
          <span className="text-primary">✻</span>
          Conversation compacted: the model now sees a summary of the messages above
          <ChevronRight className="size-3.5 transition-transform group-data-panel-open:rotate-90" />
        </CollapsibleTrigger>
        <span className="h-px flex-1 bg-border" />
      </div>
      <CollapsibleContent>
        <div className="markdown rounded-xl border border-dashed bg-muted/30 px-4 py-3 text-sm">
          <ReactMarkdown remarkPlugins={[remarkGfm]}>{summary}</ReactMarkdown>
        </div>
      </CollapsibleContent>
    </Collapsible>
  )
}

/** Les écritures de l'agent encore annulables dans cette réponse. */
function pendingWrites(message: UIMessage): number {
  return message.changes ?? writes(message.steps)
}

/** Remettre les fichiers comme avant cette réponse : le point de restauration de Claude Code. */
function UndoButton({ count, onClick }: { count: number; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      title={`Undo the ${count} file ${count === 1 ? "change" : "changes"} of this answer`}
      className="flex items-center gap-1 rounded px-1 py-1 text-xs text-muted-foreground hover:bg-muted hover:text-foreground"
    >
      <Undo2 className="size-3.5" />
      <span>Undo changes</span>
    </button>
  )
}

/** Refaire la réponse ; avec un autre modèle si on en a choisi un autre entre-temps. */
function RetryButton({
  current,
  next,
  onClick,
}: {
  current?: string
  next: string
  onClick: () => void
}) {
  const other = current !== undefined && current !== next
  return (
    <button
      type="button"
      onClick={onClick}
      title={`Answer again with ${next}${other ? "" : ". Pick another model below to switch."}`}
      className="flex items-center gap-1 rounded px-1 py-1 text-xs text-muted-foreground hover:bg-muted hover:text-foreground"
    >
      <RotateCw className="size-3.5" />
      {other && <span className="font-mono">Retry with {next}</span>}
    </button>
  )
}

/**
 * Sous la zone de saisie, comme la ligne d'état de Claude Code : le dossier, la branche et les
 * consignes du projet, puis les raccourcis.
 */
function StatusLine({ project }: { project: Project | null }) {
  return (
    <div className="flex min-w-0 items-center gap-3 px-2 text-xs text-muted-foreground">
      {project && <ProjectBadge project={project} />}
      <span className="ml-auto hidden shrink-0 font-mono sm:inline">
        ⏎ send · ⇧⏎ new line · esc interrupt
      </span>
    </div>
  )
}

function ProjectBadge({ project }: { project: Project }) {
  return (
    <div className="flex min-w-0 items-center gap-3">
      <span className="flex min-w-0 items-center gap-1.5 text-foreground/80" title={project.path}>
        <Folder className="size-3.5 shrink-0 text-primary" />
        <span className="truncate">{project.name}</span>
      </span>
      {project.git_branch && (
        <span className="hidden items-center gap-1 font-mono text-xs text-muted-foreground sm:flex">
          <GitBranch className="size-3.5" />
          {project.git_branch}
        </span>
      )}
      {project.linked_folders.length > 0 && (
        <span
          className="hidden items-center gap-1 text-xs text-muted-foreground md:flex"
          title={`Linked folders:\n${project.linked_folders.map((f) => f.path).join("\n")}`}
        >
          <FolderSymlink className="size-3.5" />+{project.linked_folders.length}
        </span>
      )}
      {project.instructions_file && (
        <span
          className="hidden font-mono text-xs text-muted-foreground lg:inline"
          title="Sent to the model as the project's instructions"
        >
          {project.instructions_file}
        </span>
      )}
      {!project.available && <span className="text-xs text-destructive">Folder not found</span>}
    </div>
  )
}

interface EmptyStateProps {
  error: string | null
  ready: boolean
  hasModels: boolean
  unavailable: ProviderStatus[]
  onRetry: () => void
  project: Project | null
  agent: boolean
}

function EmptyState({
  error,
  ready,
  hasModels,
  unavailable,
  onRetry,
  project,
  agent,
}: EmptyStateProps) {
  const retry = (
    <Button variant="outline" size="sm" onClick={onRetry}>
      <RotateCw />
      Retry
    </Button>
  )
  // Ollama (le fournisseur local) arrêté : le cas le plus fréquent, avec la commande pour le relancer.
  const localDown = unavailable.some((provider) => provider.local)

  return (
    <div className="flex flex-col items-center gap-3 pt-[18vh] text-center">
      <BrainCircuit className="size-12 text-primary" strokeWidth={1.5} />
      <h1 className="text-2xl font-semibold tracking-tight">
        {project ? project.name : "Many minds, one interface."}
      </h1>
      {error ? (
        <div className="flex flex-col items-center gap-2 text-sm">
          <p className="text-destructive">{error}</p>
          {retry}
        </div>
      ) : ready && !hasModels ? (
        <p className="text-sm text-destructive">No model available.</p>
      ) : project ? (
        <p className="max-w-md text-sm text-muted-foreground">
          {agent
            ? "The agent can read, search and change this project's files. It asks before writing anything or running a command."
            : "New chat in this project. The model sees its list of files."}
          {project.instructions_file && ` It follows ${project.instructions_file}.`}
        </p>
      ) : (
        <p className="text-sm text-muted-foreground">
          Pick a model and ask anything. Drop files, folders or images to talk about them.
        </p>
      )}
      {!error && unavailable.length > 0 && (
        <div className="flex max-w-md flex-col items-center gap-2 text-xs text-muted-foreground">
          <p>
            Unavailable right now: {unavailable.map((p) => p.name).join(", ")}.
            {hasModels && " The other models still work."}
          </p>
          {localDown && (
            <p>
              Local models need Ollama running. On Linux or WSL:{" "}
              <code className="rounded bg-muted px-1 py-0.5 font-mono">
                sudo systemctl start ollama
              </code>
            </p>
          )}
          {retry}
        </div>
      )}
    </div>
  )
}
