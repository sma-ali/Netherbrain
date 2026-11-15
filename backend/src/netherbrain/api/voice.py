"""La dictée au micro : l'audio enregistré par le navigateur, transcrit sur la machine."""

from functools import cache
from typing import Annotated

import anyio
from fastapi import APIRouter, Depends, File, Form, HTTPException, UploadFile, status

from netherbrain.api.deps import SettingsDep
from netherbrain.config import Settings, get_settings
from netherbrain.schemas import TranscriptOut, VoiceStatus
from netherbrain.voice import (
    RecordingTooLongError,
    Transcriber,
    TranscriberBusyError,
    UnreadableRecordingError,
    VoiceModelError,
    VoiceUnavailableError,
    WhisperTranscriber,
    voice_installed,
)

router = APIRouter(prefix="/api/voice", tags=["voice"])


@cache
def _whisper(
    model: str, device: str, compute_type: str, max_seconds: float, draft_model: str
) -> WhisperTranscriber:
    # Un seul transcripteur pour toute l'API : ses modèles restent chargés entre les requêtes.
    return WhisperTranscriber(model, device, compute_type, max_seconds, draft_model)


def get_transcriber(settings: Annotated[Settings, Depends(get_settings)]) -> Transcriber:
    return _whisper(
        settings.whisper_model,
        settings.whisper_device,
        settings.whisper_compute_type,
        settings.whisper_max_seconds,
        settings.whisper_draft_model,
    )


TranscriberDep = Annotated[Transcriber, Depends(get_transcriber)]


@router.get("")
async def voice_status(settings: SettingsDep) -> VoiceStatus:
    """La dictée est-elle possible ici, et avec quel modèle."""
    return VoiceStatus(available=voice_installed(), model=settings.whisper_model)


@router.post("/transcribe")
async def transcribe(
    transcriber: TranscriberDep,
    settings: SettingsDep,
    audio: Annotated[UploadFile, File()],
    language: Annotated[str | None, Form(max_length=8)] = None,
    draft: Annotated[bool, Form()] = False,
) -> TranscriptOut:
    """Transcrit un enregistrement (webm, ogg, wav, mp3…) ; sans `language`, Whisper la devine.

    `draft` : aperçu pendant qu'on parle, plus rapide, sur les dernières secondes seulement ;
    refusé (409) plutôt que mis en file si une autre transcription tourne.
    """
    data = await audio.read(settings.whisper_max_bytes + 1)
    if len(data) > settings.whisper_max_bytes:
        raise HTTPException(status.HTTP_413_CONTENT_TOO_LARGE, detail="Recording too long")
    if not data:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, detail="Empty recording")
    try:
        # Le calcul occupe le processeur : hors de la boucle, pour ne pas bloquer les streams.
        transcript = await anyio.to_thread.run_sync(
            transcriber.transcribe, data, language or None, draft
        )
    except VoiceUnavailableError as exc:
        raise HTTPException(status.HTTP_501_NOT_IMPLEMENTED, detail=str(exc)) from exc
    except TranscriberBusyError as exc:
        raise HTTPException(status.HTTP_409_CONFLICT, detail=str(exc)) from exc
    except VoiceModelError as exc:
        raise HTTPException(status.HTTP_503_SERVICE_UNAVAILABLE, detail=str(exc)) from exc
    except RecordingTooLongError as exc:
        raise HTTPException(status.HTTP_413_CONTENT_TOO_LARGE, detail=str(exc)) from exc
    except UnreadableRecordingError as exc:
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT, detail=f"Cannot read this recording: {exc}"
        ) from exc
    return TranscriptOut(
        text=transcript.text, language=transcript.language, duration_s=transcript.duration_s
    )
