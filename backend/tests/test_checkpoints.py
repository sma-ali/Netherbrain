"""Annuler ce qu'a écrit l'agent : chaque fichier revient comme avant sa réponse."""

import json
import time
import uuid
from concurrent.futures import ThreadPoolExecutor

from conftest import FakeProvider
from test_agent import ask, decide, make_project, tool_call

from netherbrain.schemas import TokenEvent


def write(path: str, content: str, call_id: str = "call_1"):
    return tool_call("write_file", json.dumps({"path": path, "content": content}), call_id)


def edit(path: str, old: str, new: str, call_id: str = "call_1"):
    arguments = json.dumps({"path": path, "old_string": old, "new_string": new})
    return tool_call("edit_file", arguments, call_id)


def ask_allowing_everything(client, approvals, conversation_id: str) -> None:
    """Pose la question et accepte chaque écriture demandée, jusqu'à la fin de la réponse."""
    with ThreadPoolExecutor(1) as pool:
        streaming = pool.submit(ask, client, conversation_id)
        while not streaming.done():
            for call_id in approvals.pending_calls(uuid.UUID(conversation_id)):
                decide(client, conversation_id, call_id, "once")
            time.sleep(0.02)
        streaming.result()


def answers(client, conversation_id: str) -> list[dict]:
    messages = client.get(f"/api/conversations/{conversation_id}").json()["messages"]
    return [m for m in messages if m["role"] == "assistant"]


def revert(client, conversation_id: str, message_id: str):
    return client.post(f"/api/conversations/{conversation_id}/messages/{message_id}/revert")


def test_an_edit_and_a_new_file_are_undone(client, workspace, use_providers, approvals):
    use_providers(
        FakeProvider(
            turns=[
                [edit("app.py", "x = 1", "x = 2"), write("notes.md", "salut", "call_2")],
                [TokenEvent(content="Fait.")],
            ]
        )
    )
    conversation_id, folder = make_project(client, workspace, {"app.py": "x = 1\n"})
    ask_allowing_everything(client, approvals, conversation_id)
    [answer] = answers(client, conversation_id)
    assert answer["changes"] == 2

    body = revert(client, conversation_id, answer["id"]).json()

    assert sorted(body["restored"]) == ["app.py", "notes.md"]
    assert body["conflicts"] == []
    assert (folder / "app.py").read_text() == "x = 1\n"
    assert not (folder / "notes.md").exists()
    assert answers(client, conversation_id)[0]["changes"] == 0
    assert revert(client, conversation_id, answer["id"]).status_code == 409


def test_a_file_changed_since_is_never_overwritten(client, workspace, use_providers, approvals):
    use_providers(
        FakeProvider(turns=[[edit("app.py", "x = 1", "x = 2")], [TokenEvent(content="Fait.")]])
    )
    conversation_id, folder = make_project(client, workspace, {"app.py": "x = 1\n"})
    ask_allowing_everything(client, approvals, conversation_id)
    (folder / "app.py").write_text("x = 3\n")  # vous l'avez retouché à la main

    [answer] = answers(client, conversation_id)
    body = revert(client, conversation_id, answer["id"]).json()

    assert body["restored"] == []
    assert body["conflicts"] == [{"path": "app.py", "reason": "changed since the agent wrote it"}]
    assert (folder / "app.py").read_text() == "x = 3\n"


def test_undoing_an_answer_also_undoes_the_later_ones(client, workspace, use_providers, approvals):
    use_providers(
        FakeProvider(
            turns=[
                [edit("app.py", "x = 1", "x = 2")],
                [TokenEvent(content="Un.")],
                [edit("app.py", "x = 2", "x = 3")],
                [TokenEvent(content="Deux.")],
            ]
        )
    )
    conversation_id, folder = make_project(client, workspace, {"app.py": "x = 1\n"})
    ask_allowing_everything(client, approvals, conversation_id)
    ask_allowing_everything(client, approvals, conversation_id)
    first, second = answers(client, conversation_id)
    assert (folder / "app.py").read_text() == "x = 3\n"

    body = revert(client, conversation_id, first["id"]).json()

    # La plus récente est défaite d'abord : chaque fichier retrouve l'état attendu.
    assert body["restored"] == ["app.py", "app.py"]
    assert (folder / "app.py").read_text() == "x = 1\n"
    assert [a["changes"] for a in answers(client, conversation_id)] == [0, 0]
