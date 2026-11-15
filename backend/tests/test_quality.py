"""La qualité mesurée : vos avis sur les réponses, la fiabilité de l'agent, les notes par tâche."""

from conftest import FakeProvider, parse_sse
from test_agent import ask, make_project, tool_call

from netherbrain.quality.stats import AnswerRow, agent_reliability, summarize
from netherbrain.schemas import AgentQuality, TokenEvent


def chat(client, content: str = "Corrige ce bug python") -> tuple[str, str]:
    """Une conversation avec une réponse ; renvoie (conversation, réponse)."""
    conversation_id = client.post("/api/conversations").json()["id"]
    response = client.post(
        f"/api/conversations/{conversation_id}/messages",
        json={"provider": "fake", "model": "fake-model", "content": content},
    )
    start = parse_sse(response.text, keep_start=True)[0]
    assert start[0] == "start"
    return conversation_id, start[1]["message_id"]


def rate(client, conversation_id: str, message_id: str, **body):
    return client.put(
        f"/api/conversations/{conversation_id}/messages/{message_id}/rating", json=body
    )


# --- Les avis ---


def test_the_stream_announces_the_id_the_answer_is_saved_with(client, use_providers):
    use_providers(FakeProvider(events=[TokenEvent(content="Voilà.")]))
    conversation_id, message_id = chat(client)

    messages = client.get(f"/api/conversations/{conversation_id}").json()["messages"]
    answer = messages[-1]
    assert answer["id"] == message_id
    # Le type de tâche est deviné par mots-clés, sans appeler de modèle.
    assert answer["task"] == "code"


def test_a_bad_answer_keeps_its_reason_and_a_good_one_drops_it(client, use_providers):
    use_providers(FakeProvider(events=[TokenEvent(content="Voilà.")]))
    conversation_id, message_id = chat(client)

    bad = rate(client, conversation_id, message_id, rating=-1, reason="made_up")
    assert (bad.json()["rating"], bad.json()["rating_reason"]) == (-1, "made_up")

    good = rate(client, conversation_id, message_id, rating=1, reason="made_up")
    assert (good.json()["rating"], good.json()["rating_reason"]) == (1, None)

    cleared = rate(client, conversation_id, message_id, rating=None)
    assert cleared.json()["rating"] is None


def test_only_an_answer_of_this_conversation_can_be_rated(client, use_providers):
    use_providers(FakeProvider(events=[TokenEvent(content="Voilà.")]))
    conversation_id, message_id = chat(client)
    other_id, _ = chat(client)
    question_id = client.get(f"/api/conversations/{conversation_id}").json()["messages"][0]["id"]

    assert rate(client, other_id, message_id, rating=1).status_code == 404
    assert rate(client, conversation_id, question_id, rating=1).status_code == 404
    assert rate(client, conversation_id, message_id, rating=2).status_code == 422


def test_ratings_add_up_per_model_and_task(client, use_providers):
    use_providers(FakeProvider(events=[TokenEvent(content="Voilà.")]))
    for rating in (1, 1, -1):
        conversation_id, message_id = chat(client)
        rate(client, conversation_id, message_id, rating=rating, reason="wrong")

    [model] = client.get("/api/quality/models").json()
    assert (model["model"], model["answers"]) == ("fake-model", 3)
    assert (model["rated_up"], model["rated_down"]) == (2, 1)
    assert model["reasons"] == {"wrong": 1}
    code = model["tasks"]["code"]
    assert (code["up"], code["down"]) == (2, 1)
    # Lissage de Laplace : (2 + 1) / (3 + 2).
    assert code["score"] == 0.6
    assert model["agent"] is None


# --- L'agent ---


def test_the_agent_tool_errors_are_counted(client, workspace, use_providers, approvals):
    provider = FakeProvider(
        turns=[
            [tool_call("read_file", '{"path": "absent.py"}')],
            [tool_call("read_file", '{"path": "app.py"}', call_id="call_2")],
            [TokenEvent(content="Lu.")],
        ]
    )
    use_providers(provider)
    conversation_id, _ = make_project(client, workspace, {"app.py": "print(1)\n"})

    ask(client, conversation_id, "Lis le fichier")

    answer = client.get(f"/api/conversations/{conversation_id}").json()["messages"][-1]
    assert answer["task"] == "agent"
    assert answer["metrics"]["tool_calls"] == 2
    assert answer["metrics"]["tool_errors"] == 1
    [model] = client.get("/api/quality/models").json()
    assert model["agent"] == {
        "runs": 1,
        "failed_runs": 0,
        "tool_calls": 2,
        "tool_errors": 1,
        "tool_denied": 0,
    }


def test_a_refusal_is_not_held_against_the_model():
    agent = AgentQuality(runs=2, tool_calls=12, tool_errors=1, tool_denied=6)
    # 6 appels tentés, 5 réussis.
    assert agent_reliability(agent) == 5 / 6


def test_too_few_tool_calls_say_nothing_yet():
    assert agent_reliability(AgentQuality(runs=1, tool_calls=3)) is None
    assert agent_reliability(None) is None


def test_judge_scores_count_like_ratings():
    rows = [
        AnswerRow("ollama", "m", "writing", judge=0.9),
        AnswerRow("ollama", "m", "writing", judge=0.7),
        AnswerRow("ollama", "m", "writing", rating=1),
    ]
    [model] = summarize(rows)
    writing = model.tasks["writing"]
    assert (writing.judged, writing.judge_avg) == (2, 0.8)
    assert writing.score == round((1 + 0.9 + 0.7 + 1) / 5, 3)


def test_a_task_needs_three_signals_to_get_a_score():
    [model] = summarize([AnswerRow("ollama", "m", "code", rating=1)] * 2)
    assert model.tasks["code"].score is None


def test_an_agent_task_that_fails_at_once_counts_as_given_up(client, workspace, use_providers):
    use_providers(FakeProvider(fail=True))
    conversation_id, _ = make_project(client, workspace, {"app.py": "print(1)\n"})

    ask(client, conversation_id, "Lis le fichier")

    [model] = client.get("/api/quality/models").json()
    assert model["agent"]["runs"] == 1
    assert model["agent"]["failed_runs"] == 1
