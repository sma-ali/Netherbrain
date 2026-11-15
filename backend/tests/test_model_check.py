"""Le garde-fou du chat : prévenir quand le modèle choisi ne convient pas à la demande."""

from conftest import FakeProvider
from test_advisor import candidate, use_settings

from netherbrain.advisor.check import check_model
from netherbrain.schemas import Needs

CODE = Needs(tasks=["code"])


def test_a_model_that_fits_raises_nothing():
    chosen = candidate("qwen3.5:9b", tps=60)
    other = candidate("gemma4:12b", tps=55)

    check = check_model("ollama", "qwen3.5:9b", CODE, [chosen, other], 16)

    assert (check.verdict, check.message, check.suggestion) == ("ok", None, None)


def test_a_much_better_model_is_suggested_with_its_reasons():
    slow = candidate("gemma4:31b", size_gb=13, tps=6)
    fast = candidate("qwen3.5:9b", tps=60)

    check = check_model("ollama", "gemma4:31b", CODE, [slow, fast], 16)

    assert check.verdict == "better"
    assert check.suggestion.model == "qwen3.5:9b"
    assert "10.0× faster here (60 vs 6 tok/s)" in check.message


def test_leaving_a_loaded_model_needs_a_bigger_gain():
    # Le gain suffit d'ordinaire, mais pas pour décharger un modèle déjà prêt en VRAM.
    chosen = candidate("gemma4:12b", tps=30)
    other = candidate("qwen3.5:9b", tps=35)
    plain = check_model("ollama", "gemma4:12b", CODE, [chosen, other], 16)
    loaded = check_model(
        "ollama", "gemma4:12b", CODE, [chosen, other], 16, loaded=frozenset({"gemma4:12b"})
    )

    assert plain.verdict == "better"
    assert loaded.verdict == "ok"


def test_a_model_without_tools_blocks_the_agent():
    chosen = candidate("ornith:9b")
    able = candidate("qwen3.5:9b", capabilities=["tools"])

    check = check_model("ollama", "ornith:9b", Needs(tasks=["agent"]), [chosen, able], 16)

    assert check.verdict == "blocking"
    assert "cannot use tools" in check.message
    assert check.suggestion.model == "qwen3.5:9b"


def test_a_local_choice_is_never_sent_to_the_cloud():
    chosen = candidate("gemma4:31b", size_gb=13, tps=6)
    cloud = candidate("qwen3-coder", local=False, size_gb=None)

    check = check_model("ollama", "gemma4:31b", CODE, [chosen, cloud], 16)

    assert check.verdict == "ok"


def test_your_ratings_weigh_in_the_choice():
    # Même famille et même vitesse : seuls vos avis les départagent.
    chosen = candidate("qwen3.5:9b", tps=60)
    rated = candidate("qwen3.5:9b-q8", tps=60)
    chosen.quality = {"code": 0.2}
    rated.quality = {"code": 0.95}

    check = check_model("ollama", "qwen3.5:9b", CODE, [chosen, rated], 16)

    assert check.verdict == "better"
    assert check.suggestion.model == "qwen3.5:9b-q8"
    assert any("on your own requests" in reason for reason in check.suggestion.reasons)


def test_an_unknown_model_is_not_judged():
    check = check_model("ollama", "absent", CODE, [candidate("qwen3.5:9b")], 16)
    assert check.verdict == "ok"


# --- La route ---


def check(client, model: str, content: str, **fields):
    return client.post(
        "/api/advisor/check",
        json={"provider": "ollama", "model": model, "content": content, **fields},
    )


def test_the_route_reads_the_request_with_keywords(client, use_providers):
    use_settings()
    use_providers(FakeProvider("ollama", models=["ornith:9b", "gemma4:12b"], local=True))

    response = check(client, "ornith:9b", "Corrige ce bug", agent=True)

    assert response.status_code == 200
    body = response.json()
    assert body["task"] == "agent"
    assert body["verdict"] == "blocking"


def test_images_need_a_model_that_can_see(client, use_providers):
    use_settings()
    use_providers(
        FakeProvider("ollama", models=["ornith:9b"], local=True),
    )

    body = check(client, "ornith:9b", "Que montre cette photo ?", images=True).json()

    assert (body["task"], body["verdict"]) == ("vision", "blocking")
    assert "cannot read images" in body["message"]
