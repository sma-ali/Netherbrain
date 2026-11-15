"""Accès aux données en base : toutes les requêtes SQL passent par ici."""

import uuid
from collections.abc import Sequence
from datetime import datetime
from typing import Any

from sqlalchemy import Select, and_, delete, func, or_, select, union_all, update
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload, undefer

from netherbrain.advisor.needs import needs_from_keywords
from netherbrain.advisor.sources import BenchmarkEntry
from netherbrain.db.models import (
    BenchCase,
    BenchResult,
    BenchRun,
    Comparison,
    ComparisonResult,
    Conversation,
    Document,
    DocumentChunk,
    FileCheckpoint,
    Message,
    ModelBenchmark,
    Project,
    utcnow,
)
from netherbrain.quality.stats import AnswerRow
from netherbrain.rag.chunking import Chunk
from netherbrain.rag.embeddings import cosine_similarity
from netherbrain.schemas import ModelStats, Source


class ConversationRepository:
    """Les opérations sur les conversations, sans jamais valider la transaction.

    C'est l'appelant (la route) qui décide quand faire `commit()` : plusieurs opérations
    peuvent ainsi former une seule transaction, appliquée entièrement ou pas du tout.
    """

    def __init__(self, session: AsyncSession) -> None:
        self._session = session

    async def list_recent(self, limit: int = 100) -> Sequence[Conversation]:
        # Seulement celles qui ont au moins un message : joindre un fichier crée la
        # conversation, qui n'apparaît qu'une fois la première question envoyée.
        has_messages = select(Message.id).where(Message.conversation_id == Conversation.id).exists()
        result = await self._session.scalars(
            select(Conversation)
            .where(has_messages)
            .order_by(Conversation.updated_at.desc())
            .limit(limit)
        )
        return result.all()

    async def search(self, query: str, limit: int = 30) -> list[tuple[Conversation, str | None]]:
        """Les conversations dont le titre ou un message contient `query` (sans tenir compte de
        la casse), des plus récentes aux plus anciennes, avec le premier message qui correspond.
        """
        # Les jokers de LIKE (% et _) tapés par l'utilisateur sont cherchés tels quels.
        escaped = query.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")
        pattern = f"%{escaped}%"
        in_messages = select(Message.conversation_id).where(
            Message.content.ilike(pattern, escape="\\"), Message.role.in_(("user", "assistant"))
        )
        has_messages = select(Message.id).where(Message.conversation_id == Conversation.id).exists()
        conversations = (
            await self._session.scalars(
                select(Conversation)
                .where(
                    has_messages,
                    Conversation.title.ilike(pattern, escape="\\")
                    | Conversation.id.in_(in_messages),
                )
                .order_by(Conversation.updated_at.desc())
                .limit(limit)
            )
        ).all()
        if not conversations:
            return []
        # Le premier message qui correspond, conversation par conversation.
        rows = await self._session.execute(
            select(Message.conversation_id, Message.content)
            .where(
                Message.conversation_id.in_([c.id for c in conversations]),
                Message.content.ilike(pattern, escape="\\"),
                Message.role.in_(("user", "assistant")),
            )
            .order_by(Message.id)
        )
        first: dict[uuid.UUID, str] = {}
        for conversation_id, content in rows:
            first.setdefault(conversation_id, content)
        return [(c, snippet(first[c.id], query) if c.id in first else None) for c in conversations]

    async def get(self, conversation_id: uuid.UUID) -> Conversation | None:
        # selectinload charge tous les messages en une seule requête supplémentaire (puis leurs
        # fichiers joints en une autre), au lieu d'une requête par message : le problème « N+1 ».
        return await self._session.scalar(
            select(Conversation)
            .where(Conversation.id == conversation_id)
            .options(selectinload(Conversation.messages).selectinload(Message.attachments))
        )

    async def exists(self, conversation_id: uuid.UUID) -> bool:
        return await self._session.get(Conversation, conversation_id) is not None

    async def create(
        self, title: str | None = None, project_id: uuid.UUID | None = None
    ) -> Conversation:
        conversation = Conversation(title=title, project_id=project_id)
        self._session.add(conversation)
        await self._session.flush()
        return conversation

    async def delete(self, conversation_id: uuid.UUID) -> bool:
        """Supprime une conversation ; la base supprime ses messages et fichiers (CASCADE)."""
        result = await self._session.execute(
            delete(Conversation).where(Conversation.id == conversation_id)
        )
        return result.rowcount > 0

    async def add_message(self, conversation_id: uuid.UUID, **fields: Any) -> Message:
        message = Message(conversation_id=conversation_id, **fields)
        self._session.add(message)
        # La conversation remonte en tête de la liste.
        await self._session.execute(
            update(Conversation)
            .where(Conversation.id == conversation_id)
            .values(updated_at=utcnow())
        )
        await self._session.flush()
        return message

    async def pending_changes(self, conversation_id: uuid.UUID) -> dict[uuid.UUID, int]:
        """Le nombre d'écritures de l'agent pas encore annulées, par réponse."""
        rows = await self._session.execute(
            select(FileCheckpoint.message_id, func.count())
            .where(
                FileCheckpoint.conversation_id == conversation_id,
                FileCheckpoint.reverted.is_(False),
            )
            .group_by(FileCheckpoint.message_id)
        )
        return {message_id: count for message_id, count in rows.all()}

    async def checkpoints_since(
        self, conversation_id: uuid.UUID, message_id: uuid.UUID
    ) -> Sequence[FileCheckpoint]:
        """Les écritures de cette réponse et des suivantes, des plus récentes aux plus anciennes."""
        result = await self._session.scalars(
            select(FileCheckpoint)
            .where(
                FileCheckpoint.conversation_id == conversation_id,
                FileCheckpoint.message_id >= message_id,
                FileCheckpoint.reverted.is_(False),
            )
            .order_by(FileCheckpoint.id.desc())
        )
        return result.all()

    async def delete_messages_after(
        self, conversation_id: uuid.UUID, message_id: uuid.UUID
    ) -> None:
        """Efface les messages venus après celui-ci (les identifiants uuid7 suivent l'ordre)."""
        await self._session.execute(
            delete(Message).where(
                Message.conversation_id == conversation_id, Message.id > message_id
            )
        )


class ProjectRepository:
    """Les projets ; comme ailleurs, sans commit()."""

    def __init__(self, session: AsyncSession) -> None:
        self._session = session

    async def list_all(self) -> Sequence[Project]:
        # lower() : un tri alphabétique qui ignore les majuscules.
        result = await self._session.scalars(select(Project).order_by(func.lower(Project.name)))
        return result.all()

    async def get(self, project_id: uuid.UUID) -> Project | None:
        return await self._session.get(Project, project_id)

    async def get_by_path(self, path: str) -> Project | None:
        return await self._session.scalar(select(Project).where(Project.path == path))

    async def create(self, name: str, path: str) -> Project:
        project = Project(name=name, path=path)
        self._session.add(project)
        await self._session.flush()
        return project

    async def delete(self, project_id: uuid.UUID) -> bool:
        """Supprime le projet ; la base détache ses conversations (ON DELETE SET NULL)."""
        result = await self._session.execute(delete(Project).where(Project.id == project_id))
        return result.rowcount > 0


def make_title(content: str, max_length: int = 60) -> str:
    """Titre d'une conversation : le début du premier message, coupé proprement sur un mot."""
    text = " ".join(content.split())
    if len(text) <= max_length:
        return text
    return text[:max_length].rsplit(" ", 1)[0] + "…"


class ComparisonRepository:
    """Les opérations sur les comparaisons ; comme pour les conversations, sans commit()."""

    def __init__(self, session: AsyncSession) -> None:
        self._session = session

    async def list_recent(self, limit: int = 100) -> Sequence[Comparison]:
        result = await self._session.scalars(
            select(Comparison)
            .order_by(Comparison.created_at.desc())
            .limit(limit)
            .options(selectinload(Comparison.results))
        )
        return result.all()

    async def get(self, comparison_id: uuid.UUID) -> Comparison | None:
        return await self._session.scalar(
            select(Comparison)
            .where(Comparison.id == comparison_id)
            .options(selectinload(Comparison.results))
        )

    async def create(self, prompt: str, contenders: list[tuple[str, str]]) -> Comparison:
        """Crée la comparaison et, pour chaque (fournisseur, modèle), une réponse en attente."""
        comparison = Comparison(
            prompt=prompt,
            task=needs_from_keywords(prompt).tasks[0],
            results=[
                ComparisonResult(position=position, provider=provider, model=model)
                for position, (provider, model) in enumerate(contenders)
            ],
        )
        self._session.add(comparison)
        await self._session.flush()
        return comparison

    async def delete(self, comparison_id: uuid.UUID) -> bool:
        result = await self._session.execute(
            delete(Comparison).where(Comparison.id == comparison_id)
        )
        return result.rowcount > 0

    async def get_result(
        self, comparison_id: uuid.UUID, result_id: uuid.UUID
    ) -> tuple[ComparisonResult, str] | None:
        """Une réponse de la comparaison, avec la question posée."""
        row = (
            await self._session.execute(
                select(ComparisonResult, Comparison.prompt)
                .join(Comparison)
                .where(
                    ComparisonResult.id == result_id,
                    ComparisonResult.comparison_id == comparison_id,
                )
            )
        ).first()
        return (row[0], row[1]) if row else None

    async def save_result(self, result_id: uuid.UUID, **fields: Any) -> None:
        await self._session.execute(
            update(ComparisonResult).where(ComparisonResult.id == result_id).values(**fields)
        )


class DocumentRepository:
    """Les fichiers joints aux conversations et leurs morceaux ; comme ailleurs, sans commit()."""

    def __init__(self, session: AsyncSession) -> None:
        self._session = session

    async def list_for(self, conversation_id: uuid.UUID) -> Sequence[Document]:
        result = await self._session.scalars(
            select(Document)
            .where(Document.conversation_id == conversation_id)
            .order_by(Document.id)
        )
        return result.all()

    async def find(
        self, conversation_id: uuid.UUID, document_ids: list[uuid.UUID]
    ) -> Sequence[Document]:
        """Ceux de ces fichiers qui appartiennent bien à la conversation."""
        result = await self._session.scalars(
            select(Document).where(
                Document.conversation_id == conversation_id, Document.id.in_(document_ids)
            )
        )
        return result.all()

    async def create(
        self,
        conversation_id: uuid.UUID,
        name: str,
        content_type: str,
        size_bytes: int,
        path: str | None = None,
        data: bytes | None = None,
    ) -> Document:
        """Un fichier à lire en tâche de fond ; une image (`data`) est prête tout de suite."""
        document = Document(
            conversation_id=conversation_id,
            name=name,
            content_type=content_type,
            size_bytes=size_bytes,
            path=path,
            data=data,
            status="processing" if data is None else "ready",
        )
        self._session.add(document)
        await self._session.flush()
        return document

    async def delete(self, conversation_id: uuid.UUID, document_id: uuid.UUID) -> bool:
        """Retire un fichier ; la base supprime ses morceaux (ON DELETE CASCADE)."""
        result = await self._session.execute(
            delete(Document).where(
                Document.id == document_id, Document.conversation_id == conversation_id
            )
        )
        return result.rowcount > 0

    async def mark(self, document_id: uuid.UUID, **fields: Any) -> None:
        await self._session.execute(
            update(Document).where(Document.id == document_id).values(**fields)
        )

    async def attach(
        self, conversation_id: uuid.UUID, document_ids: list[uuid.UUID], message_id: uuid.UUID
    ) -> None:
        """Rattache les fichiers au message de l'utilisateur qui les envoie."""
        await self._session.execute(
            update(Document)
            .where(Document.conversation_id == conversation_id, Document.id.in_(document_ids))
            .values(message_id=message_id)
        )

    async def add_chunks(
        self, document_id: uuid.UUID, chunks: list[Chunk], embeddings: list[list[float]]
    ) -> None:
        self._session.add_all(
            DocumentChunk(
                document_id=document_id,
                position=position,
                page=chunk.page,
                content=chunk.content,
                embedding=embedding,
            )
            for position, (chunk, embedding) in enumerate(zip(chunks, embeddings, strict=True))
        )
        await self._session.flush()

    async def readable(
        self, conversation_id: uuid.UUID, attachment_ids: list[uuid.UUID]
    ) -> list[tuple[str, str]]:
        """(nom affiché, texte) des fichiers utilisables, dans l'ordre où ils ont été joints."""
        rows = await self._session.execute(
            select(Document.path, Document.name, Document.content)
            .where(_usable(conversation_id, attachment_ids), Document.content.is_not(None))
            .order_by(Document.id)
        )
        return [(path or name, content) for path, name, content in rows]

    async def images(
        self, conversation_id: uuid.UUID, attachment_ids: list[uuid.UUID]
    ) -> Sequence[Document]:
        """Les images envoyées dans la conversation (ou avec ce message), octets compris."""
        result = await self._session.scalars(
            select(Document)
            .options(undefer(Document.data))
            .where(_usable(conversation_id, attachment_ids), Document.data.is_not(None))
            .order_by(Document.id)
        )
        return result.all()

    async def image(self, conversation_id: uuid.UUID, document_id: uuid.UUID) -> Document | None:
        return await self._session.scalar(
            select(Document)
            .options(undefer(Document.data))
            .where(
                Document.id == document_id,
                Document.conversation_id == conversation_id,
                Document.data.is_not(None),
            )
        )

    async def search(
        self,
        embedding: list[float],
        limit: int,
        conversation_id: uuid.UUID,
        attachment_ids: list[uuid.UUID],
    ) -> list[Source]:
        """Les morceaux dont le sens est le plus proche de la question, dans cette conversation."""
        ready_chunks = (
            select(
                DocumentChunk.document_id,
                func.coalesce(Document.path, Document.name),
                DocumentChunk.page,
                DocumentChunk.content,
            )
            .join(Document, Document.id == DocumentChunk.document_id)
            .where(_usable(conversation_id, attachment_ids))
        )
        connection = await self._session.connection()

        if connection.dialect.name == "postgresql":
            # pgvector : distance cosinus (opérateur <=>), accélérée par l'index HNSW.
            distance = DocumentChunk.embedding.cosine_distance(embedding)
            rows = await self._session.execute(
                ready_chunks.add_columns(1 - distance).order_by(distance).limit(limit)
            )
            return [_source(*row) for row in rows]

        # Sans pgvector (SQLite des tests), on compare en Python. Le résultat est le même,
        # mais on lit tous les morceaux, là où l'index de PostgreSQL n'en visite qu'une partie.
        rows = await self._session.execute(ready_chunks.add_columns(DocumentChunk.embedding))
        scored = [(*row[:4], cosine_similarity(embedding, row[4])) for row in rows]
        scored.sort(key=lambda row: row[4], reverse=True)
        return [_source(*row) for row in scored[:limit]]


def _usable(conversation_id: uuid.UUID, attachment_ids: list[uuid.UUID]):
    """Les fichiers lus de la conversation, déjà envoyés ou partant avec ce message.

    Un fichier qui attend encore dans la zone de saisie (d'un autre onglet, par exemple)
    n'a pas été envoyé : le modèle ne doit pas le voir.
    """
    sent_or_sending = Document.message_id.is_not(None)
    if attachment_ids:
        sent_or_sending = or_(sent_or_sending, Document.id.in_(attachment_ids))
    return and_(
        Document.conversation_id == conversation_id, Document.status == "ready", sent_or_sending
    )


def _source(
    document_id: uuid.UUID, document_name: str, page: int | None, content: str, score: float
) -> Source:
    return Source(
        document_id=document_id,
        document_name=document_name,
        page=page,
        content=content,
        score=round(float(score), 3),
    )


def _measures(table: type[Message] | type[ComparisonResult]) -> Select:
    """Fournisseur, modèle et métriques de chaque réponse enregistrée dans `table`."""
    return select(
        table.provider.label("provider"),
        table.model.label("model"),
        # as_float() lit un champ du JSON : `->>` sous PostgreSQL, json_extract sous SQLite.
        table.metrics["total_ms"].as_float().label("total_ms"),
        table.metrics["ttft_ms"].as_float().label("ttft_ms"),
        table.metrics["tokens_per_second"].as_float().label("tokens_per_second"),
    )


async def model_stats(session: AsyncSession) -> dict[tuple[str, str], ModelStats]:
    """Moyennes mesurées par modèle, sur toutes les réponses : chat et comparaisons."""
    answers = union_all(
        _measures(Message).where(Message.role == "assistant"),
        _measures(ComparisonResult),
    ).subquery()
    # Une réponse « terminée » a une durée totale ; les réponses en erreur n'en ont pas.
    completed = func.count(answers.c.total_ms)
    rows = await session.execute(
        select(
            answers.c.provider,
            answers.c.model,
            completed,
            func.avg(answers.c.ttft_ms),
            func.avg(answers.c.tokens_per_second),
        )
        .where(answers.c.provider.is_not(None))
        .group_by(answers.c.provider, answers.c.model)
        .having(completed > 0)
    )
    return {
        (provider, model): ModelStats(
            answers=count,
            avg_ttft_ms=round(ttft) if ttft is not None else None,
            avg_tokens_per_second=round(tps, 1) if tps is not None else None,
        )
        for provider, model, count, ttft, tps in rows
    }


class BenchmarkRepository:
    """Les benchmarks publics gardés en base, remplacés d'un bloc à chaque mise à jour."""

    def __init__(self, session: AsyncSession) -> None:
        self._session = session

    async def replace(self, source: str, entries: list[BenchmarkEntry]) -> None:
        await self._session.execute(delete(ModelBenchmark).where(ModelBenchmark.source == source))
        now = utcnow()
        # Un même identifiant deux fois violerait la contrainte d'unicité : on dédoublonne.
        unique = {entry.source_id: entry for entry in entries}
        self._session.add_all(
            ModelBenchmark(
                source=source,
                source_id=entry.source_id[:128],
                name=entry.name[:255],
                slug=entry.slug[:255],
                creator=entry.creator[:255] if entry.creator else None,
                scores=entry.scores(),
                fetched_at=now,
            )
            for entry in unique.values()
        )
        await self._session.flush()

    async def entries(self, source: str) -> list[BenchmarkEntry]:
        rows = await self._session.scalars(
            select(ModelBenchmark).where(ModelBenchmark.source == source)
        )
        return [
            BenchmarkEntry(
                source_id=row.source_id,
                name=row.name,
                slug=row.slug,
                creator=row.creator,
                intelligence=row.scores.get("intelligence"),
                coding=row.scores.get("coding"),
                math=row.scores.get("math"),
                output_speed=row.scores.get("output_speed"),
            )
            for row in rows
        ]

    async def fetched_at(self, source: str) -> datetime | None:
        return await self._session.scalar(
            select(func.max(ModelBenchmark.fetched_at)).where(ModelBenchmark.source == source)
        )


async def answer_rows(session: AsyncSession) -> list[AnswerRow]:
    """Les réponses du chat, réduites à ce qui sert à noter les modèles (sans leur texte)."""
    rows = await session.execute(
        select(
            Message.provider,
            Message.model,
            Message.task,
            Message.rating,
            Message.rating_reason,
            Message.error,
            Message.metrics["tool_calls"].as_integer(),
            Message.metrics["tool_errors"].as_integer(),
            Message.metrics["tool_denied"].as_integer(),
            Message.metrics["tokens_per_second"].as_float(),
        ).where(Message.role == "assistant", Message.provider.is_not(None))
    )
    return (
        [
            AnswerRow(
                provider=provider,
                model=model,
                task=task,
                rating=rating,
                reason=reason,
                agent=calls is not None,
                tool_calls=calls or 0,
                tool_errors=errors or 0,
                tool_denied=denied or 0,
                failed=calls is not None and error is not None,
                tokens_per_second=tps,
            )
            for provider, model, task, rating, reason, error, calls, errors, denied, tps in rows
        ]
        + await _judged_rows(session)
        + await _bench_rows(session)
    )


async def _judged_rows(session: AsyncSession) -> list[AnswerRow]:
    """Les réponses notées par le juge dans les comparaisons, sauf la sienne (il se favorise)."""
    rows = await session.execute(
        select(
            ComparisonResult.provider,
            ComparisonResult.model,
            ComparisonResult.judge_score,
            Comparison.task,
            Comparison.judgement,
        )
        .join(Comparison, Comparison.id == ComparisonResult.comparison_id)
        .where(ComparisonResult.judge_score.is_not(None))
    )
    judged = []
    for provider, model, score, task, judgement in rows:
        judge = judgement or {}
        if (judge.get("provider"), judge.get("model")) == (provider, model):
            continue
        # Une note de 1 à 10 ramenée entre 0 et 1.
        judged.append(AnswerRow(provider, model, task, judge=(score - 1) / 9))
    return judged


async def _bench_rows(session: AsyncSession) -> list[AnswerRow]:
    """Les réponses du banc : la note du juge, sinon la vérification automatique (1 ou 0)."""
    rows = await session.execute(
        select(
            BenchRun.provider,
            BenchRun.model,
            BenchRun.judge_provider,
            BenchRun.judge_model,
            BenchCase.id,
            BenchCase.task,
            BenchResult.judge_score,
            BenchResult.passed,
        )
        .join(BenchRun, BenchRun.id == BenchResult.run_id)
        .join(BenchCase, BenchCase.id == BenchResult.case_id)
        # Le plus récent d'abord : seul le dernier résultat d'une question par modèle compte.
        .order_by(BenchRun.created_at.desc())
    )
    signals = []
    seen: set[tuple[str, str, uuid.UUID]] = set()
    for provider, model, judge_provider, judge_model, case_id, task, score, passed in rows:
        # Rejouer dix fois le banc ne doit pas peser dix fois face à vos avis.
        if (provider, model, case_id) in seen:
            continue
        seen.add((provider, model, case_id))
        self_judged = (judge_provider, judge_model) == (provider, model)
        # La vérification par du code fait foi : une réponse qui la rate vaut 0, même bien notée.
        if passed is False:
            signal = 0.0
        elif score is not None and not self_judged:
            signal = (score - 1) / 9
        elif passed is True:
            signal = 1.0
        else:
            continue
        signals.append(AnswerRow(provider, model, task, judge=signal))
    return signals


def snippet(text: str, query: str, radius: int = 60) -> str:
    """Le passage de `text` autour de la première occurrence de `query`, sur une ligne."""
    flat = " ".join(text.split())
    query = " ".join(query.split())
    at = flat.lower().find(query.lower())
    if at < 0:
        return flat[: radius * 2] + ("…" if len(flat) > radius * 2 else "")
    start = max(0, at - radius)
    end = min(len(flat), at + len(query) + radius)
    return ("…" if start > 0 else "") + flat[start:end] + ("…" if end < len(flat) else "")
