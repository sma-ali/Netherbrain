"""Compacter une conversation : un résumé remplace les anciens messages auprès du modèle."""

import asyncio

from conftest import FakeProvider

from netherbrain.compaction import MESSAGE_LIMIT, clip, summarize, transcript
from netherbrain.providers.ollama import OllamaProvider
from netherbrain.schemas import TokenEvent


def send(client, conversation_id: str, content: str, provider: str = "chat"):
    return client.post(
        f"/api/conversations/{conversation_id}/messages",
        json={"provider": provider, "model": f"{provider}-model", "content": content},
    )


def compact(client, conversation_id: str):
    return client.post(
        f"/api/conversations/{conversation_id}/compact",
        json={"provider": "writer", "model": "writer-model"},
    )


def conversation_with(client, *questions: str) -> str:
    conversation_id = client.post("/api/conversations").json()["id"]
    for question in questions:
        send(client, conversation_id, question)
    return conversation_id


def test_older_messages_are_replaced_by_a_summary(client, use_providers):
    chat = FakeProvider("chat", events=[TokenEvent(content="Ok")])
    writer = FakeProvider("writer", events=[TokenEvent(content="- On parle de Rust.")])
    use_providers(chat, writer)
    conversation_id = conversation_with(client, "Un", "Deux", "Trois")

    body = compact(client, conversation_id).json()

    # Le dernier échange (« Trois » et sa réponse) reste tel quel.
    assert body["summarized"] == 4
    assert body["summary"] == "- On parle de Rust."
    detail = client.get(f"/api/conversations/{conversation_id}").json()
    assert detail["summary"] == "- On parle de Rust."
    assert detail["summary_until"] == detail["messages"][3]["id"]
    assert len(detail["messages"]) == 6  # rien n'est effacé

    send(client, conversation_id, "Quatre")
    system, *rest = chat.received
    assert "On parle de Rust." in system.content
    assert [(m.role, m.content) for m in rest] == [
        ("user", "Trois"),
        ("assistant", "Ok"),
        ("user", "Quatre"),
    ]


def test_compacting_again_carries_the_previous_summary(client, use_providers):
    use_providers(
        FakeProvider("chat", events=[TokenEvent(content="Ok")]),
        writer := FakeProvider("writer", events=[TokenEvent(content="Résumé")]),
    )
    conversation_id = conversation_with(client, "Un", "Deux")
    compact(client, conversation_id)
    send(client, conversation_id, "Trois")

    body = compact(client, conversation_id).json()

    assert body["summarized"] == 2
    shown = writer.received[-1].content
    assert "even earlier conversation\nRésumé" in shown
    assert "User: Un" not in shown and "User: Deux" in shown


def test_nothing_to_compact_in_a_single_exchange(client, use_providers):
    use_providers(FakeProvider("chat", events=[TokenEvent(content="Ok")]), FakeProvider("writer"))
    conversation_id = conversation_with(client, "Un")

    assert compact(client, conversation_id).status_code == 409


def test_an_empty_summary_is_a_502(client, use_providers):
    use_providers(FakeProvider("chat", events=[TokenEvent(content="Ok")]), FakeProvider("writer"))
    conversation_id = conversation_with(client, "Un", "Deux")

    assert compact(client, conversation_id).status_code == 502


def test_long_messages_keep_their_start_and_end():
    text = "a" * 2 * MESSAGE_LIMIT + "FIN"
    clipped = clip(text)
    assert len(clipped) < len(text) and clipped.endswith("FIN") and "cut" in clipped


def test_tool_calls_appear_in_the_transcript():
    class Answer:
        role, content = "assistant", "Corrigé."
        steps = [{"summary": "edit_file(calc.py)", "status": "done"}]

    assert "[Assistant used edit_file(calc.py): done]" in transcript([Answer()])


def test_reasoning_is_left_out_of_the_summary():
    from netherbrain.schemas import ReasoningEvent

    writer = FakeProvider(
        "writer", events=[ReasoningEvent(content="hmm"), TokenEvent(content="Résumé")]
    )
    assert asyncio.run(summarize(writer, "m", [])) == "Résumé"


def test_ollama_reports_the_window_it_asks_for():
    ollama = OllamaProvider(
        "http://localhost:11434/v1", context_length=16384, context_overrides={"big": 32768}
    )
    assert ollama.context_window("qwen3:8b") == 16384
    assert ollama.context_window("big:latest") == 32768
