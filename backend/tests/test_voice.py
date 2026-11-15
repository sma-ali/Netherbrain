"""La dictée au micro : l'audio transcrit sur la machine (le vrai Whisper n'est pas chargé ici)."""

import pytest

from netherbrain.api.voice import get_transcriber
from netherbrain.main import app
from netherbrain.voice import (
    RecordingTooLongError,
    TranscriberBusyError,
    Transcript,
    UnreadableRecordingError,
    VoiceModelError,
    VoiceUnavailableError,
    WhisperTranscriber,
)


class FakeTranscriber:
    def __init__(self, error: Exception | None = None) -> None:
        self.received: list[tuple[bytes, str | None]] = []
        self.drafts: list[bool] = []
        self.error = error

    def transcribe(
        self, audio: bytes, language: str | None = None, draft: bool = False
    ) -> Transcript:
        self.received.append((audio, language))
        self.drafts.append(draft)
        if self.error:
            raise self.error
        return Transcript(text="Ajoute un test.", language="fr", duration_s=1.5)


@pytest.fixture
def transcriber():
    def use(fake: FakeTranscriber) -> FakeTranscriber:
        app.dependency_overrides[get_transcriber] = lambda: fake
        return fake

    yield use
    app.dependency_overrides.pop(get_transcriber, None)


def send(client, audio: bytes = b"webm", **form):
    return client.post(
        "/api/voice/transcribe", files={"audio": ("dictee.webm", audio, "audio/webm")}, data=form
    )


def test_a_recording_becomes_text(client, transcriber):
    fake = transcriber(FakeTranscriber())

    response = send(client, language="fr")

    assert response.status_code == 200
    assert response.json() == {"text": "Ajoute un test.", "language": "fr", "duration_s": 1.5}
    assert fake.received == [(b"webm", "fr")]


def test_without_a_language_whisper_guesses_it(client, transcriber):
    fake = transcriber(FakeTranscriber())
    send(client)
    assert fake.received[0][1] is None


def test_an_empty_recording_is_refused(client, transcriber):
    transcriber(FakeTranscriber())
    assert send(client, audio=b"").status_code == 400


def test_a_missing_install_says_how_to_add_it(client, transcriber):
    transcriber(FakeTranscriber(VoiceUnavailableError("uv sync --extra voice")))
    response = send(client)
    assert response.status_code == 501
    assert "--extra voice" in response.json()["detail"]


@pytest.mark.parametrize(
    ("error", "code"),
    [
        (UnreadableRecordingError("invalid data"), 422),
        (RecordingTooLongError("Recordings are limited to 300 s"), 413),
        # Le premier téléchargement du modèle a échoué : ce n'est pas la faute de l'audio.
        (VoiceModelError("The Whisper model small could not be loaded"), 503),
    ],
)
def test_each_failure_says_what_went_wrong(client, transcriber, error, code):
    transcriber(FakeTranscriber(error))
    assert send(client).status_code == code


def test_the_status_names_the_model(client):
    body = client.get("/api/voice").json()
    assert body["model"] == "small"
    assert isinstance(body["available"], bool)


# --- L'aperçu pendant qu'on parle ---


def test_a_draft_is_asked_for_explicitly(client, transcriber):
    fake = transcriber(FakeTranscriber())

    client.post(
        "/api/voice/transcribe",
        files={"audio": ("dictee.webm", b"partial", "audio/webm")},
        data={"draft": "true"},
    )
    send(client)

    assert fake.drafts == [True, False]


def test_a_draft_during_another_transcription_is_skipped(client, transcriber):
    transcriber(FakeTranscriber(TranscriberBusyError("busy")))
    assert send(client).status_code == 409


def test_a_draft_never_waits_for_the_lock():
    whisper = WhisperTranscriber("small", "cpu", "int8")
    whisper._lock.acquire()
    try:
        # Sans attente : l'aperçu est refusé aussitôt, sans même charger le modèle.
        with pytest.raises(TranscriberBusyError):
            whisper.transcribe(b"audio", draft=True)
    finally:
        whisper._lock.release()


def test_drafts_use_the_lighter_model():
    whisper = WhisperTranscriber("small", "cpu", "int8", draft_model="base")
    assert whisper.model_for(draft=True) == "base"
    assert whisper.model_for(draft=False) == "small"
    # Sans modèle d'aperçu, le même que le final.
    assert WhisperTranscriber("small", "cpu", "int8").model_for(draft=True) == "small"
