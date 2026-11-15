"""Refaire la dernière réponse, avec le même modèle ou un autre."""

from conftest import FakeProvider, parse_sse

from netherbrain.schemas import TokenEvent


def send(client, conversation_id: str, provider: str, content: str = "Bonjour", **fields):
    return client.post(
        f"/api/conversations/{conversation_id}/messages",
        json={"provider": provider, "model": f"{provider}-model", "content": content, **fields},
    )


def test_regenerating_replaces_the_last_answer(client, use_providers):
    first = FakeProvider("first", events=[TokenEvent(content="Première réponse")])
    second = FakeProvider("second", events=[TokenEvent(content="Seconde réponse")])
    use_providers(first, second)
    conversation_id = client.post("/api/conversations").json()["id"]
    send(client, conversation_id, "first", "Raconte une blague")

    response = send(client, conversation_id, "second", "ignoré", regenerate=True)

    assert [e[0] for e in parse_sse(response.text)][-1] == "done"
    messages = client.get(f"/api/conversations/{conversation_id}").json()["messages"]
    assert [(m["role"], m["content"]) for m in messages] == [
        ("user", "Raconte une blague"),
        ("assistant", "Seconde réponse"),
    ]
    assert messages[-1]["model"] == "second-model"
    # Le second modèle a reçu la question enregistrée, sans l'ancienne réponse.
    sent = second.received
    assert [(m.role, m.content) for m in sent if m.role != "system"] == [
        ("user", "Raconte une blague")
    ]


def test_earlier_turns_stay_in_the_history(client, use_providers):
    provider = FakeProvider("first", events=[TokenEvent(content="Ok")])
    use_providers(provider)
    conversation_id = client.post("/api/conversations").json()["id"]
    send(client, conversation_id, "first", "Un")
    send(client, conversation_id, "first", "Deux")

    send(client, conversation_id, "first", "x", regenerate=True)

    sent = [(m.role, m.content) for m in provider.received if m.role != "system"]
    assert sent == [("user", "Un"), ("assistant", "Ok"), ("user", "Deux")]
    assert len(client.get(f"/api/conversations/{conversation_id}").json()["messages"]) == 4


def test_nothing_to_regenerate_in_an_empty_conversation(client, use_providers):
    use_providers(FakeProvider("first"))
    conversation_id = client.post("/api/conversations").json()["id"]

    assert send(client, conversation_id, "first", regenerate=True).status_code == 400
