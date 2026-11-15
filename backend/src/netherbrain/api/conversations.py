"""Routes des conversations enregistrées : lister, créer, lire, supprimer, discuter."""

import asyncio
import logging
import uuid
from collections.abc import AsyncIterator
from pathlib import Path
from typing import Annotated

import anyio
from fastapi import APIRouter, HTTPException, Query, status
from fastapi.responses import StreamingResponse
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.orm import selectinload

from netherbrain.advisor.needs import needs_from_keywords
from netherbrain.agent.approvals import Reply
from netherbrain.agent.checkpoints import MAX_CHECKPOINT_CHARS, restore
from netherbrain.agent.tools import Toolbox
from netherbrain.api.deps import (
    ApprovalsDep,
    DbSession,
    EmbedderDep,
    ReachDep,
    Registry,
    SessionFactory,
    SettingsDep,
    WorkspaceDep,
    get_provider_or_404,
)
from netherbrain.api.projects import linked_folders
from netherbrain.api.streaming import (
    StreamResult,
    sse,
    sse_response,
    stream_agent,
    stream_answer,
)
from netherbrain.compaction import CompactError, summarize
from netherbrain.db.models import Conversation, FileCheckpoint, Message
from netherbrain.db.repository import (
    ConversationRepository,
    DocumentRepository,
    ProjectRepository,
    make_title,
)
from netherbrain.projects.prompt import OUTSIDE_PROJECT, build_project_context
from netherbrain.projects.workspace import Workspace, locate_project
from netherbrain.providers import ProviderError
from netherbrain.rag.context import attachment_context
from netherbrain.rag.images import add_images, can_read_images
from netherbrain.schemas import (
    ApprovalRequest,
    ChatMessage,
    CompactRequest,
    CompactResult,
    ConversationDetail,
    ConversationMatch,
    ConversationSummary,
    CreateConversationRequest,
    RateMessageRequest,
    RenameConversationRequest,
    RevertConflict,
    RevertResult,
    SendMessageRequest,
    Source,
    StoredMessage,
)

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/api/conversations", tags=["conversations"])


async def get_or_404(
    repository: ConversationRepository, conversation_id: uuid.UUID
) -> Conversation:
    conversation = await repository.get(conversation_id)
    if conversation is None:
        raise HTTPException(status_code=404, detail="Conversation not found")
    return conversation


async def project_of(
    session: DbSession, conversation: Conversation, reach: Workspace, workspace: Workspace
) -> tuple[str, Path, list[Path]] | None:
    """Le nom, le dossier et les dossiers liés du projet de la conversation, si son dossier
    existe encore."""
    if conversation.project_id is None:
        return None
    project = await ProjectRepository(session).get(conversation.project_id)
    folder = locate_project(project.path, reach, workspace) if project else None
    if project is None or folder is None:
        return None
    return project.name, folder, linked_folders(project, reach, workspace)


async def check_attachments(
    documents: DocumentRepository, conversation_id: uuid.UUID, attachment_ids: list[uuid.UUID]
) -> None:
    """Les fichiers annoncés doivent appartenir à la conversation, et avoir été lus."""
    if not attachment_ids:
        return
    found = await documents.find(conversation_id, attachment_ids)
    if len(found) != len(set(attachment_ids)):
        raise HTTPException(status_code=404, detail="Attachment not found in this conversation")
    if not_ready := [document.name for document in found if document.status != "ready"]:
        raise HTTPException(status_code=409, detail=f"Not ready: {', '.join(not_ready)}")


@router.get("")
async def list_conversations(session: DbSession) -> list[ConversationSummary]:
    """Les conversations, de la plus récemment active à la plus ancienne."""
    conversations = await ConversationRepository(session).list_recent()
    return [ConversationSummary.model_validate(c) for c in conversations]


@router.post("", status_code=status.HTTP_201_CREATED)
async def create_conversation(
    session: DbSession, request: CreateConversationRequest | None = None
) -> ConversationSummary:
    """Crée une conversation, rattachée à un projet si on le demande. Le corps est facultatif."""
    project_id = request.project_id if request else None
    # Vérifié ici : sinon la clé étrangère refuserait l'insertion, avec une erreur moins claire.
    if project_id is not None and await ProjectRepository(session).get(project_id) is None:
        raise HTTPException(status_code=404, detail="Project not found")
    conversation = await ConversationRepository(session).create(project_id=project_id)
    await session.commit()
    return ConversationSummary.model_validate(conversation)


@router.get("/search")
async def search_conversations(
    session: DbSession, q: Annotated[str, Query(min_length=1, max_length=200)]
) -> list[ConversationMatch]:
    """Cherche dans les titres et les messages ; chaque résultat porte le passage trouvé."""
    query = q.strip()
    if not query:
        return []
    found = await ConversationRepository(session).search(query)
    return [
        ConversationMatch.model_validate(conversation).model_copy(update={"snippet": excerpt})
        for conversation, excerpt in found
    ]


@router.get("/{conversation_id}")
async def get_conversation(conversation_id: uuid.UUID, session: DbSession) -> ConversationDetail:
    repository = ConversationRepository(session)
    conversation = await get_or_404(repository, conversation_id)
    detail = ConversationDetail.model_validate(conversation)
    # Ce que l'agent a écrit et qu'on peut encore annuler, réponse par réponse.
    changes = await repository.pending_changes(conversation_id)
    for message in detail.messages:
        message.changes = changes.get(message.id, 0)
    return detail


@router.patch("/{conversation_id}")
async def rename_conversation(
    conversation_id: uuid.UUID, request: RenameConversationRequest, session: DbSession
) -> ConversationSummary:
    """Renomme la conversation ; le titre choisi n'est plus jamais remplacé automatiquement."""
    conversation = await session.get(Conversation, conversation_id)
    if conversation is None:
        raise HTTPException(status_code=404, detail="Conversation not found")
    conversation.title = request.title
    await session.commit()
    return ConversationSummary.model_validate(conversation)


@router.delete("/{conversation_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_conversation(
    conversation_id: uuid.UUID, session: DbSession, approvals: ApprovalsDep
) -> None:
    if not await ConversationRepository(session).delete(conversation_id):
        raise HTTPException(status_code=404, detail="Conversation not found")
    # Les outils autorisés « pour toute la conversation » disparaissent avec elle.
    approvals.forget(conversation_id)
    await session.commit()


@router.post("/{conversation_id}/messages")
async def send_message(
    conversation_id: uuid.UUID,
    request: SendMessageRequest,
    registry: Registry,
    session: DbSession,
    session_factory: SessionFactory,
    embedder: EmbedderDep,
    settings: SettingsDep,
    reach: ReachDep,
    workspace: WorkspaceDep,
    approvals: ApprovalsDep,
) -> StreamingResponse:
    """Enregistre le message de l'utilisateur, puis streame et enregistre la réponse du modèle.

    Le serveur reconstitue lui-même l'historique depuis la base : le client n'envoie que
    le nouveau message, et les identifiants des fichiers qu'il y joint. Le modèle reçoit en
    message système la présentation du projet (s'il y en a un) et les fichiers joints à la
    conversation. Avec `agent`, il peut aussi se servir des outils qui lisent et modifient
    le dossier du projet.
    """
    repository = ConversationRepository(session)
    conversation = await get_or_404(repository, conversation_id)
    provider = get_provider_or_404(registry, request.provider)
    documents = DocumentRepository(session)

    # Refaire la dernière réponse : on repart du dernier message de l'utilisateur, tel
    # qu'enregistré, avec ses fichiers joints.
    regenerated = None
    attachment_ids = request.attachment_ids
    content = request.content
    if request.regenerate:
        asked = [m for m in conversation.messages if m.role == "user"]
        if not asked:
            raise HTTPException(status_code=400, detail="Nothing to answer again")
        regenerated = asked[-1]
        content, attachment_ids = regenerated.content, []
    await check_attachments(documents, conversation_id, attachment_ids)

    # Une conversation compactée : les messages résumés ne repartent plus, le résumé les
    # remplace dans le message système.
    cut = conversation.summary_until
    past = [
        m
        for m in conversation.messages
        if m.content
        and (regenerated is None or m.id < regenerated.id)
        and (cut is None or m.id > cut)
    ]
    history = [ChatMessage(role=m.role, content=m.content) for m in past]
    history.append(ChatMessage(role="user", content=content))

    # Les images partent avec le message qui les a envoyées, si le modèle sait les lire.
    if images := await documents.images(conversation_id, attachment_ids):
        try:
            async with asyncio.timeout(settings.provider_list_timeout):
                vision = await can_read_images(provider, request.model)
        except TimeoutError:
            vision = None
        if vision is False and any(image.message_id is None for image in images):
            raise HTTPException(
                status_code=422,
                detail=f"{request.model} cannot read images: pick a model that can, or remove them",
            )
        add_images(
            history,
            [m.id for m in past] + [regenerated.id if regenerated else None],
            images,
            limit=settings.max_images_sent,
            # Sans réponse du fournisseur, on tente : il refusera lui-même s'il ne sait pas.
            vision=vision is not False,
        )

    project = await project_of(session, conversation, reach, workspace)
    if request.agent and project is None:
        raise HTTPException(status_code=400, detail="Agent mode needs a conversation in a project")

    # Les consignes passent en message « système », en tête de l'historique : elles guident
    # la réponse sans apparaître dans la conversation affichée. Un seul message système,
    # car certains modèles ignorent ceux qui suivent le premier.
    system: list[str] = []
    if project is not None:
        name, folder, linked = project
        system.append(build_project_context(name, folder, agent=request.agent, linked=linked))
    else:
        system.append(OUTSIDE_PROJECT)
    # Tous les fichiers joints à la conversation, pas seulement ceux de ce message :
    # en entier s'ils sont courts, sinon les passages les plus proches de la question.
    attachments = await attachment_context(
        conversation_id,
        content,
        attachment_ids,
        documents=documents,
        embedder=embedder,
        inline_limit=settings.attachment_inline_chars,
        top_k=settings.rag_top_k,
    )
    if conversation.summary:
        system.append(SUMMARY_INTRO + conversation.summary)
    if attachments.system:
        system.append(attachments.system)
    if system:
        history.insert(0, ChatMessage(role="system", content="\n\n".join(system)))

    toolbox = (
        Toolbox(
            project[1],
            reach=reach.root,
            linked=project[2],
            max_output_chars=settings.agent_max_output_chars,
            command_timeout=settings.agent_command_timeout,
            allow_commands=settings.agent_allow_commands,
        )
        if request.agent and project is not None
        else None
    )

    if regenerated is not None:
        await repository.delete_messages_after(conversation_id, regenerated.id)
    else:
        if conversation.title is None:
            conversation.title = make_title(content)
        message = await repository.add_message(conversation_id, role="user", content=content)
        if attachment_ids:
            await documents.attach(conversation_id, attachment_ids, message.id)
    await session.commit()

    # L'identifiant de la réponse, choisi d'avance : l'interface le reçoit dès le début du
    # stream, pour pouvoir donner son avis sans recharger la conversation.
    answer_id = uuid.uuid7()
    task = "agent" if toolbox is not None else needs_from_keywords(content).tasks[0]

    async def event_stream() -> AsyncIterator[str]:
        result = StreamResult()
        try:
            yield sse("start", {"message_id": str(answer_id)})
            if attachments.sources or attachments.warning:
                # Les sources partent en premier : l'interface les affiche avant la réponse.
                yield sse(
                    "sources",
                    {
                        "sources": [s.model_dump(mode="json") for s in attachments.sources],
                        "warning": attachments.warning,
                    },
                )
            if toolbox is not None:
                answer = stream_agent(
                    provider,
                    request.model,
                    history,
                    result,
                    toolbox=toolbox,
                    approvals=approvals,
                    conversation_id=conversation_id,
                    max_steps=settings.agent_max_steps,
                )
            else:
                answer = stream_answer(provider, request.model, history, result)
            async for chunk in answer:
                yield chunk
        finally:
            # Même si le client coupe la connexion en pleine réponse (bouton stop, onglet
            # fermé), on enregistre ce qui a déjà été généré. Le « shield » protège cette
            # écriture de l'annulation que déclenche la déconnexion.
            with anyio.CancelScope(shield=True):
                await save_answer(
                    session_factory,
                    conversation_id,
                    request,
                    result,
                    attachments.sources,
                    answer_id=answer_id,
                    task=task,
                )

    return sse_response(event_stream())


@router.post("/{conversation_id}/messages/{message_id}/revert")
async def revert_changes(
    conversation_id: uuid.UUID,
    message_id: uuid.UUID,
    session: DbSession,
    reach: ReachDep,
    workspace: WorkspaceDep,
) -> RevertResult:
    """Remet les fichiers écrits par l'agent dans cette réponse, et dans les suivantes, comme
    ils étaient avant. Un fichier modifié depuis n'est pas touché : il est signalé."""
    repository = ConversationRepository(session)
    conversation = await get_or_404(repository, conversation_id)
    checkpoints = await repository.checkpoints_since(conversation_id, message_id)
    if not checkpoints:
        raise HTTPException(status.HTTP_409_CONFLICT, detail="Nothing to undo")
    restored = await anyio.to_thread.run_sync(restore, checkpoints, reach.root)
    for checkpoint in restored.done:
        checkpoint.reverted = True
    await session.commit()

    project = await project_of(session, conversation, reach, workspace)
    folder = project[1] if project else None

    def shown(path: str) -> str:
        file = Path(path)
        return str(file.relative_to(folder)) if folder and file.is_relative_to(folder) else path

    return RevertResult(
        restored=[shown(c.path) for c in restored.done],
        conflicts=[RevertConflict(path=shown(c.path), reason=r) for c, r in restored.conflicts],
    )


SUMMARY_INTRO = (
    "The beginning of this conversation was compacted to fit your context window. "
    "Summary of the earlier messages, which you no longer see:\n"
)


@router.post("/{conversation_id}/compact")
async def compact_conversation(
    conversation_id: uuid.UUID,
    request: CompactRequest,
    registry: Registry,
    session: DbSession,
    settings: SettingsDep,
) -> CompactResult:
    """Fait résumer les anciens messages par le modèle ; le dernier échange reste tel quel.

    Les messages restent enregistrés et affichés. Le modèle reçoit ensuite le résumé à leur
    place : la conversation tient de nouveau dans sa fenêtre de contexte. Compacter encore
    reprend l'ancien résumé dans le nouveau.
    """
    conversation = await get_or_404(ConversationRepository(session), conversation_id)
    provider = get_provider_or_404(registry, request.provider)
    cut = conversation.summary_until
    pending = [m for m in conversation.messages if cut is None or m.id > cut]
    asked = [index for index, m in enumerate(pending) if m.role == "user"]
    # Le dernier échange reste en entier : c'est celui dont on est en train de parler.
    older = pending[: asked[-1]] if asked else pending
    if not older:
        raise HTTPException(status.HTTP_409_CONFLICT, detail="Nothing to compact yet")
    try:
        async with asyncio.timeout(settings.judge_timeout):
            summary = await summarize(provider, request.model, older, conversation.summary)
    except TimeoutError as exc:
        raise HTTPException(
            status.HTTP_504_GATEWAY_TIMEOUT, detail=f"{request.model} took too long"
        ) from exc
    except (ProviderError, CompactError) as exc:
        raise HTTPException(status.HTTP_502_BAD_GATEWAY, detail=str(exc)) from exc
    conversation.summary = summary
    conversation.summary_until = older[-1].id
    await session.commit()
    return CompactResult(summary=summary, summary_until=older[-1].id, summarized=len(older))


@router.post("/{conversation_id}/approvals/{call_id}", status_code=status.HTTP_204_NO_CONTENT)
async def answer_agent(
    conversation_id: uuid.UUID, call_id: str, request: ApprovalRequest, approvals: ApprovalsDep
) -> None:
    """La réponse de l'utilisateur à l'agent (autorisation ou question), attendue par le stream."""
    reply = Reply(request.decision, request.answer)
    if not approvals.answer(conversation_id, call_id, reply):
        raise HTTPException(status_code=404, detail="No pending approval for this call")


async def save_answer(
    session_factory: SessionFactory,
    conversation_id: uuid.UUID,
    request: SendMessageRequest,
    result: StreamResult,
    sources: list[Source],
    *,
    answer_id: uuid.UUID | None = None,
    task: str | None = None,
) -> None:
    metrics = result.metrics
    if request.agent:
        # Les traces de l'agent, comptées une fois pour toutes : elles notent sa fiabilité.
        statuses = [step.get("status") for step in result.steps]
        metrics = {
            **(metrics or {}),
            "tool_calls": len(statuses),
            "tool_errors": statuses.count("error"),
            "tool_denied": statuses.count("denied"),
        }
    # Une session neuve : celle de la requête a pu être fermée pendant le stream.
    try:
        async with session_factory() as session:
            await ConversationRepository(session).add_message(
                conversation_id,
                **({"id": answer_id} if answer_id else {}),
                role="assistant",
                task=task,
                content=result.content,
                reasoning=result.reasoning or None,
                provider=request.provider,
                model=request.model,
                metrics=metrics,
                error=result.error,
                stopped=not result.finished and result.error is None,
                sources=[s.model_dump(mode="json") for s in sources] or None,
                steps=result.steps or None,
            )
            if answer_id is not None:
                for change in result.changes:
                    if len(change.before or "") + len(change.after) > MAX_CHECKPOINT_CHARS:
                        continue
                    session.add(
                        FileCheckpoint(
                            conversation_id=conversation_id,
                            message_id=answer_id,
                            path=str(change.path),
                            before=change.before,
                            after=change.after,
                        )
                    )
            await session.commit()
    except SQLAlchemyError, OSError:
        # La réponse est déjà partie : impossible de prévenir le client, on journalise.
        logger.exception("Could not save the answer of conversation %s", conversation_id)


@router.put("/{conversation_id}/messages/{message_id}/rating")
async def rate_message(
    conversation_id: uuid.UUID,
    message_id: uuid.UUID,
    request: RateMessageRequest,
    session: DbSession,
) -> StoredMessage:
    """Votre avis sur une réponse : il compte dans les notes du modèle pour ce type de tâche."""
    message = await session.get(Message, message_id, options=[selectinload(Message.attachments)])
    if message is None or message.conversation_id != conversation_id or message.role != "assistant":
        raise HTTPException(status_code=404, detail="Answer not found")
    message.rating = request.rating
    # Une raison n'a de sens que pour une mauvaise réponse.
    message.rating_reason = request.reason if request.rating == -1 else None
    await session.commit()
    return StoredMessage.model_validate(message)
