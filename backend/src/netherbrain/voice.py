"""La dictée : transcrire au micro avec Whisper, sur la machine (faster-whisper).

Le modèle est chargé au premier usage puis gardé en mémoire : le charger prend quelques
secondes, transcrire une phrase bien moins. Rien ne quitte la machine, hormis le
téléchargement du modèle la première fois.
"""

import io
import threading
from dataclasses import dataclass
from typing import Any, Protocol

# La fréquence que Whisper attend.
SAMPLE_RATE = 16_000


# L'aperçu pendant qu'on parle ne retranscrit que la fin : assez pour se relire, sans que
# chaque aperçu coûte plus cher à mesure que l'enregistrement s'allonge.
DRAFT_WINDOW_S = 30


class Transcriber(Protocol):
    def transcribe(
        self, audio: bytes, language: str | None = None, draft: bool = False
    ) -> Transcript: ...


@dataclass(frozen=True)
class Transcript:
    text: str
    language: str | None
    duration_s: float


class VoiceUnavailableError(Exception):
    """La dépendance facultative « voice » n'est pas installée."""


class VoiceModelError(Exception):
    """Le modèle Whisper n'a pas pu être chargé (premier téléchargement impossible…)."""


class RecordingTooLongError(Exception):
    """L'enregistrement dépasse la durée autorisée."""


class UnreadableRecordingError(Exception):
    """L'audio ne se décode pas (format inconnu, enregistrement coupé)."""


class TranscriberBusyError(Exception):
    """Un aperçu demandé pendant une autre transcription : il est sauté, pas mis en file."""


def voice_installed() -> bool:
    try:
        import faster_whisper  # noqa: F401
    except ImportError:
        return False
    return True


class WhisperTranscriber:
    """faster-whisper, chargé au premier usage ; un seul appel à la fois (il occupe le CPU)."""

    def __init__(
        self,
        model: str,
        device: str,
        compute_type: str,
        max_seconds: float = 300,
        draft_model: str = "",
    ) -> None:
        self.model_name = model
        # Les aperçus passent par un modèle plus léger : plus vite à l'écran, moins précis.
        self.draft_model_name = draft_model or model
        self._max_seconds = max_seconds
        self._device = device
        self._compute_type = compute_type
        # Chaque modèle chargé, par nom : l'aperçu et le final peuvent en utiliser deux.
        self._models: dict[str, Any] = {}
        self._lock = threading.Lock()

    def transcribe(
        self, audio: bytes, language: str | None = None, draft: bool = False
    ) -> Transcript:
        # Un aperçu n'attend jamais : la transcription finale passe toujours avant lui.
        if not self._lock.acquire(blocking=not draft):
            raise TranscriberBusyError("Another transcription is running")
        try:
            return self._transcribe(audio, language, draft)
        finally:
            self._lock.release()

    def _transcribe(self, audio: bytes, language: str | None, draft: bool) -> Transcript:
        model = self._load(self.model_for(draft))
        from faster_whisper import decode_audio

        # Décoder d'abord, pour connaître la durée : quelques Mo d'audio très compressé
        # peuvent faire des heures, que Whisper mettrait des heures à transcrire.
        try:
            samples = decode_audio(io.BytesIO(audio), sampling_rate=SAMPLE_RATE)
        except Exception as exc:
            raise UnreadableRecordingError(str(exc) or type(exc).__name__) from exc
        if len(samples) / SAMPLE_RATE > self._max_seconds:
            raise RecordingTooLongError(f"Recordings are limited to {self._max_seconds:g} s")
        if draft:
            samples = samples[-DRAFT_WINDOW_S * SAMPLE_RATE :]
        # vad_filter : saute les silences (début et fin d'enregistrement, pauses). Un
        # aperçu prend le chemin rapide (beam_size=1) : il sera remplacé par le texte final.
        segments, info = model.transcribe(
            samples, language=language, vad_filter=True, beam_size=1 if draft else 5
        )
        text = " ".join(segment.text.strip() for segment in segments).strip()
        return Transcript(text=text, language=info.language, duration_s=info.duration)

    def model_for(self, draft: bool) -> str:
        """Le modèle qui transcrit : le plus léger pour un aperçu."""
        return self.draft_model_name if draft else self.model_name

    def _load(self, name: str) -> Any:
        if name not in self._models:
            try:
                from faster_whisper import WhisperModel
            except ImportError as exc:
                raise VoiceUnavailableError(
                    "Voice input is not installed: uv sync --extra voice"
                ) from exc
            try:
                self._models[name] = WhisperModel(
                    name, device=self._device, compute_type=self._compute_type
                )
            except Exception as exc:
                raise VoiceModelError(
                    f"The Whisper model {name} could not be loaded: {exc}"
                ) from exc
        return self._models[name]
