"""Routes des projets : un dossier de code, auquel on rattache des conversations."""

import uuid
from pathlib import Path

from fastapi import APIRouter, HTTPException, status

from netherbrain.api.deps import DbSession, ReachDep, WorkspaceDep
from netherbrain.db.models import Project
from netherbrain.db.repository import ProjectRepository
from netherbrain.projects.workspace import (
    Workspace,
    WorkspaceError,
    git_branch,
    instructions_file,
    is_sensitive,
    locate_project,
)
from netherbrain.schemas import CreateProjectRequest, LinkedFolder, LinkFolderRequest, ProjectOut

router = APIRouter(prefix="/api/projects", tags=["projects"])


def describe(project: Project, reach: Workspace, workspace: Workspace) -> ProjectOut:
    """La fiche d'un projet, complétée par ce qu'on lit dans son dossier à l'instant."""
    folder = locate_project(project.path, reach, workspace)
    instructions = instructions_file(folder) if folder else None
    return ProjectOut(
        id=project.id,
        name=project.name,
        path=str(folder) if folder else project.path,
        created_at=project.created_at,
        available=folder is not None,
        git_branch=git_branch(folder) if folder else None,
        instructions_file=instructions.name if instructions else None,
        linked_folders=[
            LinkedFolder(path=path, available=locate_project(path, reach, workspace) is not None)
            for path in project.linked_folders
        ],
    )


def linked_folders(project: Project, reach: Workspace, workspace: Workspace) -> list[Path]:
    """Les dossiers liés qui existent encore : ceux qu'on ouvre à l'agent."""
    found = (locate_project(path, reach, workspace) for path in project.linked_folders)
    return [folder for folder in found if folder is not None]


@router.get("")
async def list_projects(
    session: DbSession, reach: ReachDep, workspace: WorkspaceDep
) -> list[ProjectOut]:
    """Les projets, par ordre alphabétique."""
    projects = await ProjectRepository(session).list_all()
    return [describe(p, reach, workspace) for p in projects]


@router.post("", status_code=status.HTTP_201_CREATED)
async def create_project(
    request: CreateProjectRequest, session: DbSession, reach: ReachDep, workspace: WorkspaceDep
) -> ProjectOut:
    """Fait d'un dossier un projet. `request.path` est relatif au dossier atteignable.

    Créer le projet, c'est approuver ce dossier : l'agent pourra le lire sans demander (mais
    pas y écrire, ni y lancer de commande, sans votre accord). Le dossier personnel lui-même
    est permis : ses fichiers de secrets restent demandés à chaque fois.
    """
    try:
        folder = reach.directory(request.path)
    except WorkspaceError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    # Le chemin absolu et normalisé (sans « .. » ni lien) : c'est lui qui doit être unique.
    # Un ancien projet peut désigner le même dossier par un chemin relatif.
    paths = [str(folder)]
    if folder.is_relative_to(workspace.root):
        paths.append(workspace.relative(folder))
    repository = ProjectRepository(session)
    for path in paths:
        if await repository.get_by_path(path) is not None:
            raise HTTPException(status_code=409, detail="This folder already belongs to a project")

    name = (request.name or "").strip() or folder.name
    project = await repository.create(name=name, path=str(folder))
    await session.commit()
    return describe(project, reach, workspace)


@router.get("/{project_id}")
async def get_project(
    project_id: uuid.UUID, session: DbSession, reach: ReachDep, workspace: WorkspaceDep
) -> ProjectOut:
    project = await ProjectRepository(session).get(project_id)
    if project is None:
        raise HTTPException(status_code=404, detail="Project not found")
    return describe(project, reach, workspace)


async def project_or_404(session: DbSession, project_id: uuid.UUID) -> Project:
    project = await ProjectRepository(session).get(project_id)
    if project is None:
        raise HTTPException(status_code=404, detail="Project not found")
    return project


@router.post("/{project_id}/folders")
async def link_folder(
    project_id: uuid.UUID,
    request: LinkFolderRequest,
    session: DbSession,
    reach: ReachDep,
    workspace: WorkspaceDep,
) -> ProjectOut:
    """Lie un dossier au projet : l'agent le lira sans demander dans toutes ses conversations.

    Y écrire, y lancer une commande ou lire un secret demande toujours votre accord.
    """
    project = await project_or_404(session, project_id)
    try:
        folder = reach.directory(request.path)
    except WorkspaceError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    if folder == reach.root:
        raise HTTPException(status_code=400, detail="Pick a folder inside your home folder")
    if is_sensitive(folder, reach.root):
        # Un dossier de secrets se demande à chaque fois : le lier n'aurait aucun effet.
        raise HTTPException(status_code=400, detail="This folder holds secrets: it can't be linked")
    home = locate_project(project.path, reach, workspace)
    if home is not None and folder.is_relative_to(home):
        raise HTTPException(status_code=400, detail="This folder is already part of the project")

    if str(folder) not in project.linked_folders:
        # Une nouvelle liste : SQLAlchemy ne voit pas une liste JSON modifiée sur place.
        project.linked_folders = sorted([*project.linked_folders, str(folder)])
        await session.commit()
    return describe(project, reach, workspace)


@router.delete("/{project_id}/folders")
async def unlink_folder(
    project_id: uuid.UUID,
    path: str,
    session: DbSession,
    reach: ReachDep,
    workspace: WorkspaceDep,
) -> ProjectOut:
    """Délie un dossier (`path`, absolu, tel que listé) ; le dossier n'est jamais touché."""
    project = await project_or_404(session, project_id)
    if path not in project.linked_folders:
        raise HTTPException(status_code=404, detail="This folder is not linked to the project")
    project.linked_folders = [linked for linked in project.linked_folders if linked != path]
    await session.commit()
    return describe(project, reach, workspace)


@router.delete("/{project_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_project(project_id: uuid.UUID, session: DbSession) -> None:
    """Oublie le projet. Ses conversations restent, et son dossier n'est jamais touché."""
    if not await ProjectRepository(session).delete(project_id):
        raise HTTPException(status_code=404, detail="Project not found")
    await session.commit()
