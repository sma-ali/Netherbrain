"""Le banc d'essai : des questions rejouées sur un modèle, vérifiées par du code, notées."""

import pytest
from conftest import FakeProvider

from netherbrain.quality.bench import ACTIVE, check_answer
from netherbrain.schemas import TokenEvent

GRADE = {
    "grades": [{"label": "A", "score": 7, "strengths": "Clair.", "weaknesses": "Court."}],
    "best": "A",
    "summary": "Correct.",
}


def add_case(client, prompt: str = "Capitale de la France ?", **fields):
    return client.post("/api/bench/cases", json={"prompt": prompt, **fields})


def start(client, model: str = "fake-model", **fields):
    return client.post("/api/bench/runs", json={"provider": "fake", "model": model, **fields})


@pytest.fixture(autouse=True)
def no_leftover_run():
    yield
    ACTIVE.clear()


# --- La vérification par du code ---


@pytest.mark.parametrize(
    ("kind", "value", "answer", "expected"),
    [
        ("contains", "paris", "La capitale est Paris.", True),
        ("contains", "Paris\nSeine", "Paris, sur la Seine.", True),
        ("contains", "Paris\nLoire", "Paris, sur la Seine.", False),
        ("regex", r"\b4\b", "2 + 2 = 4", True),
        ("regex", r"^def \w+", "Voici :\ndef f(): pass", False),
        ("none", None, "n'importe quoi", None),
    ],
)
def test_answers_are_checked_without_a_model(kind, value, answer, expected):
    assert check_answer(kind, value, answer) is expected


# --- Les questions ---


def test_a_question_is_added_with_its_task(client):
    response = add_case(client, "Écris un script python", check_kind="contains", check_value="def")

    assert response.status_code == 201
    assert (response.json()["task"], response.json()["check_kind"]) == ("code", "contains")
    assert [c["prompt"] for c in client.get("/api/bench").json()["cases"]] == [
        "Écris un script python"
    ]


@pytest.mark.parametrize(
    "fields",
    [{"check_kind": "contains"}, {"check_kind": "regex", "check_value": "(non fermée"}],
)
def test_a_check_needs_a_valid_value(client, fields):
    assert add_case(client, **fields).status_code == 422


def test_a_question_can_be_edited_and_deleted(client):
    case_id = add_case(client).json()["id"]

    edited = client.put(f"/api/bench/cases/{case_id}", json={"prompt": "Résume ce document"})
    assert edited.json()["task"] == "summary"
    assert client.delete(f"/api/bench/cases/{case_id}").status_code == 204
    assert client.get("/api/bench").json()["cases"] == []


# --- Les passages ---


def test_a_run_answers_checks_and_judges_every_question(client, use_providers):
    use_providers(
        FakeProvider(events=[TokenEvent(content="La capitale est Paris.")]),
        FakeProvider("referee", json_reply=GRADE),
    )
    add_case(client, check_kind="contains", check_value="Paris")
    add_case(client, "Et celle de l'Italie ?", check_kind="contains", check_value="Rome")

    response = start(client, judge_provider="referee", judge_model="referee-model", label="essai")

    assert response.status_code == 201
    [run] = client.get("/api/bench").json()["runs"]
    assert (run["state"], run["label"]) == ("done", "essai")
    assert [r["passed"] for r in run["results"]] == [True, False]
    assert [r["judge_score"] for r in run["results"]] == [7, 7]


def test_bench_results_feed_the_quality_page(client, use_providers):
    use_providers(FakeProvider(events=[TokenEvent(content="Paris")]))
    for _ in range(3):
        add_case(client, check_kind="contains", check_value="Paris")

    start(client)

    [model] = client.get("/api/quality/models").json()
    # Trois vérifications réussies : (3 + 1) / (3 + 2).
    assert model["tasks"]["chat"]["score"] == 0.8


def test_a_run_needs_questions_and_runs_alone(client, use_providers):
    use_providers(FakeProvider(events=[TokenEvent(content="ok")]))
    assert start(client).status_code == 400

    add_case(client)
    ACTIVE.add(object())  # un passage déjà en cours
    assert start(client).status_code == 409


def test_a_failed_answer_does_not_pass(client, use_providers):
    use_providers(FakeProvider(fail=True))
    add_case(client)

    start(client)

    [run] = client.get("/api/bench").json()["runs"]
    [result] = run["results"]
    assert result["passed"] is False
    assert result["error"]


def test_a_run_can_be_deleted(client, use_providers):
    use_providers(FakeProvider(events=[TokenEvent(content="ok")]))
    add_case(client)
    run_id = start(client).json()["id"]

    assert client.delete(f"/api/bench/runs/{run_id}").status_code == 204
    assert client.get("/api/bench").json()["runs"] == []


def test_an_exploding_regex_fails_instead_of_freezing_the_api():
    # Retours arrière en cascade : sans délai, ce test ne finirait pas.
    assert check_answer("regex", r"(x+x+)+y", "x" * 30_000) is False


def test_running_the_bench_again_does_not_count_twice(client, use_providers):
    use_providers(FakeProvider(events=[TokenEvent(content="Paris")]))
    for _ in range(3):
        add_case(client, check_kind="contains", check_value="Paris")

    start(client)
    ACTIVE.clear()
    start(client)

    [model] = client.get("/api/quality/models").json()
    assert model["tasks"]["chat"]["judged"] == 3


def test_a_failed_check_outweighs_a_kind_judge(client, use_providers):
    use_providers(
        FakeProvider(events=[TokenEvent(content="Lyon")]),
        FakeProvider("referee", json_reply=GRADE),
    )
    add_case(client, check_kind="contains", check_value="Paris")

    start(client, judge_provider="referee", judge_model="referee-model")

    [model] = client.get("/api/quality/models").json()
    assert model["tasks"]["chat"]["judge_avg"] == 0.0
