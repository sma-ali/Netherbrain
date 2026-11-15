"""La dictée : transcrire au micro avec Whisper, sur la machine (faster-whisper).

Le modèle est chargé au premier usage puis gardé en mémoire : le charger prend quelques
secondes, transcrire une phrase bien moins. Rien ne quitte la machine, hormis le
téléchargement du modèle la première fois.
"""

import io
import threading
from dataclasses import dataclass
from typing import Any, Protocol


class Transcriber(Protocol):
    def transcribe(self, audio: bytes, language: str | None = None) -> Transcript: ...


@dataclass(frozen=True)
class Transcript:
    text: str
    language: str | None
    duration_s: float


class VoiceUnavailableError(Exception):
    """La dépendance facultative « voice » n'est pas installée."""


def voice_installed() -> bool:
    try:
        import faster_whisper  # noqa: F401
    except ImportError:
        return False
    return True


class WhisperTranscriber:
    """faster-whisper, chargé au premier usage ; un seul appel à la fois (il occupe le CPU)."""

    def __init__(self, model: str, device: str, compute_type: str) -> None:
        self.model_name = model
        self._device = device
        self._compute_type = compute_type
        self._model: Any = None
        self._lock = threading.Lock()

    def transcribe(self, audio: bytes, language: str | None = None) -> Transcript:
        with self._lock:
            model = self._load()
            # vad_filter : saute les silences (début et fin d'enregistrement, pauses).
            segments, info = model.transcribe(
                io.BytesIO(audio), language=language, vad_filter=True, beam_size=5
            )
            text = " ".join(segment.text.strip() for segment in segments).strip()
            return Transcript(text=text, language=info.language, duration_s=info.duration)

    def _load(self) -> Any:
        if self._model is None:
            try:
                from faster_whisper import WhisperModel
            except ImportError as exc:
                raise VoiceUnavailableError(
                    "Voice input is not installed: uv sync --extra voice"
                ) from exc
            self._model = WhisperModel(
                self.model_name, device=self._device, compute_type=self._compute_type
            )
        return self._model
