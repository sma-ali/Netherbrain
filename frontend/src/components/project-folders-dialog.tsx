"use client"

import { FolderSymlink, Loader2, TriangleAlert, X } from "lucide-react"
import { useState } from "react"

import { FolderPicker } from "@/components/add-project-dialog"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { linkFolder, unlinkFolder, type Project } from "@/lib/api"

interface ProjectFoldersDialogProps {
  /** Le projet dont on règle les dossiers ; null : fenêtre fermée. */
  project: Project | null
  onClose: () => void
  onChanged: (project: Project) => void
}

/** Les dossiers liés à un projet : l'agent les lit sans demander, dans toutes ses conversations. */
export function ProjectFoldersDialog({ project, onClose, onChanged }: ProjectFoldersDialogProps) {
  return (
    <Dialog open={project !== null} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-lg">
        {/* Démontée à la fermeture : chaque ouverture repart de la liste. */}
        {project && <LinkedFolders project={project} onChanged={onChanged} onClose={onClose} />}
      </DialogContent>
    </Dialog>
  )
}

function LinkedFolders({
  project,
  onChanged,
  onClose,
}: {
  project: Project
  onChanged: (project: Project) => void
  onClose: () => void
}) {
  const [picking, setPicking] = useState(false)
  const [removing, setRemoving] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  if (picking) {
    return (
      <FolderPicker
        title={`Link a folder to ${project.name}`}
        description="Another repository, some docs, a shared library: the agent will be able to read it in every conversation of the project."
        trustItems={(name) => [
          `In every conversation of “${project.name}”, the agent reads and searches “${name}” without asking.`,
          "Writing a file there or running a command always asks you first.",
          "Secret files (.env, ~/.ssh, ~/.config/cles) ask every time.",
        ]}
        verb="Link"
        confirmLabel="Trust and link"
        onConfirm={async (path) => {
          onChanged(await linkFolder(project.id, path))
          setPicking(false)
        }}
        onCancel={() => setPicking(false)}
      />
    )
  }

  const unlink = async (path: string) => {
    setRemoving(path)
    setError(null)
    try {
      onChanged(await unlinkFolder(project.id, path))
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure))
    } finally {
      setRemoving(null)
    }
  }

  return (
    <>
      <DialogHeader>
        <DialogTitle>Linked folders</DialogTitle>
        <DialogDescription>
          The agent reads these folders without asking in every conversation of {project.name},
          as it does with {project.path}. Writing there still asks you first.
        </DialogDescription>
      </DialogHeader>

      {project.linked_folders.length === 0 ? (
        <p className="rounded-lg border p-3 text-sm text-muted-foreground">
          No linked folder. Without one, the agent asks you before opening any other folder.
        </p>
      ) : (
        <ul className="flex flex-col gap-1 rounded-lg border p-1">
          {project.linked_folders.map((folder) => (
            <li key={folder.path} className="flex items-center gap-2 rounded-md px-2 py-1.5">
              {folder.available ? (
                <FolderSymlink className="size-4 shrink-0 text-primary" />
              ) : (
                <TriangleAlert className="size-4 shrink-0 text-destructive" />
              )}
              <span
                className="min-w-0 flex-1 truncate font-mono text-xs"
                title={folder.available ? folder.path : `Folder not found: ${folder.path}`}
              >
                {folder.path}
              </span>
              <Button
                size="icon-sm"
                variant="ghost"
                aria-label={`Unlink ${folder.path}`}
                title="Unlink (the folder is not touched)"
                disabled={removing !== null}
                onClick={() => void unlink(folder.path)}
              >
                {removing === folder.path ? <Loader2 className="animate-spin" /> : <X />}
              </Button>
            </li>
          ))}
        </ul>
      )}
      {error && <p className="text-destructive">{error}</p>}

      <DialogFooter>
        <Button variant="ghost" onClick={onClose}>
          Done
        </Button>
        <Button onClick={() => setPicking(true)}>
          <FolderSymlink />
          Link a folder
        </Button>
      </DialogFooter>
    </>
  )
}
