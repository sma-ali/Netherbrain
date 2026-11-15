import asyncio
import json
import time
import uuid
from collections.abc import AsyncIterator, Iterator
from typing import Any

import httpx

from netherbrain.providers.base import ProviderError, parse_json_object
from netherbrain.providers.catalog import card_from_ollama
from netherbrain.providers.openai_compatible import OpenAICompatibleProvider
from netherbrain.schemas import (
    ChatMessage,
    ModelCard,
    ReasoningEvent,
    StreamEvent,
    TokenEvent,
    ToolCallEvent,
    UsageEvent,
)

# Les capacités lues dans la fiche détaillée des modèles, par (adresse d'Ollama, empreinte).
_SHOWN_CAPABILITIES: dict[tuple[str, str], list[str]] = {}
# Les fiches illisibles, et quand : redemandées au plus toutes les SHOW_RETRY_S secondes.
_SHOW_FAILED: dict[tuple[str, str], float] = {}
SHOW_RETRY_S = 300


class OllamaProvider(OpenAICompatibleProvider):
    """Ollama, à travers son API native plutôt que sa façade compatible OpenAI.

    La façade compatible OpenAI ignore les options du moteur : les modèles sont alors
    chargés avec le contexte par défaut d'Ollama (4096 tokens), bien trop court dès que
    l'agent lit des fichiers. L'API native accepte `num_ctx`, décrit les modèles en détail
    (taille, quantification, capacités) et sépare la réflexion de la réponse.
    """

    def __init__(
        self,
        base_url: str,
        name: str = "ollama",
        *,
        context_length: int = 0,
        context_overrides: dict[str, int] | None = None,
        chat_timeout: float = 600.0,
        transport: httpx.AsyncBaseTransport | None = None,
    ) -> None:
        super().__init__(name, base_url, local=True)
        # http://localhost:11434/v1 → http://localhost:11434
        self._native_url = base_url.rstrip("/").removesuffix("/v1")
        self._context_length = context_length
        self._context_overrides = context_overrides or {}
        self._chat_timeout = chat_timeout
        # Les tests remplacent le réseau par des réponses préparées à l'avance.
        self._transport = transport

    def _num_ctx(self, model: str) -> int:
        """Le contexte demandé pour ce modèle : son exception, sinon le réglage commun.

        Ollama nomme « gemma:latest » le modèle qu'on a créé sous le nom « gemma » : l'exception
        vaut pour les deux écritures.
        """
        for name in (model, model.removesuffix(":latest")):
            if name in self._context_overrides:
                return self._context_overrides[name]
        return self._context_length

    def context_window(self, model: str) -> int | None:
        """La fenêtre demandée à Ollama pour ce modèle : celle qu'il aura vraiment."""
        return self._num_ctx(model) or None

    async def describe_models(self) -> list[ModelCard]:
        try:
            async with httpx.AsyncClient(timeout=10, transport=self._transport) as client:
                response = await client.get(f"{self._native_url}/api/tags")
                response.raise_for_status()
        except httpx.ConnectError as exc:
            # Le cas le plus courant : Ollama n'est tout simplement pas lancé.
            raise ProviderError(
                f"{self.name}: not running (cannot reach {self._native_url})"
            ) from exc
        except httpx.HTTPError as exc:
            raise ProviderError(f"{self.name}: {str(exc) or type(exc).__name__}") from exc
        models = response.json().get("models", [])
        await self._complete_capabilities(models)
        cards = [card_from_ollama(self.name, raw) for raw in models]
        return sorted(cards, key=lambda card: card.id)

    async def _complete_capabilities(self, models: list[dict[str, Any]]) -> None:
        """Les capacités de la fiche détaillée (POST /api/show), plus complètes que la liste.

        Pour un modèle importé (un GGUF « heretic », par exemple), GET /api/tags n'annonce
        parfois que « completion » et « vision », alors que /api/show sait qu'il utilise des
        outils et réfléchit : sans elle, le mode agent lui serait refusé à tort. La fiche ne
        change qu'avec le modèle : elle est gardée en mémoire par empreinte (digest).
        """
        now = time.monotonic()

        def key(raw: dict[str, Any]) -> tuple[str, str]:
            # L'empreinte change avec le modèle ; à défaut, son nom.
            return self._native_url, raw.get("digest") or raw.get("name") or ""

        missing = [
            raw
            for raw in models
            if key(raw) not in _SHOWN_CAPABILITIES
            and now - _SHOW_FAILED.get(key(raw), -SHOW_RETRY_S) >= SHOW_RETRY_S
        ]
        if missing:
            async with httpx.AsyncClient(timeout=5, transport=self._transport) as client:
                shown = await asyncio.gather(
                    *(
                        self._show(client, raw.get("name") or raw.get("model") or "")
                        for raw in missing
                    )
                )
            for raw, show in zip(missing, shown, strict=True):
                capabilities = show.get("capabilities")
                if isinstance(capabilities, list):
                    _SHOWN_CAPABILITIES[key(raw)] = capabilities
                else:
                    # Fiche illisible : on s'en passe un moment, sans la redemander à chaque
                    # appel (le garde-fou du chat liste les modèles à chaque pause de frappe).
                    _SHOW_FAILED[key(raw)] = now
        for raw in models:
            extra = _SHOWN_CAPABILITIES.get(key(raw), [])
            raw["capabilities"] = list(dict.fromkeys([*(raw.get("capabilities") or []), *extra]))

    async def list_models(self) -> list[str]:
        # Les modèles d'embeddings ne savent pas discuter : on ne les propose pas au chat.
        cards = await self.describe_models()
        return [card.id for card in cards if "embedding" not in card.capabilities]

    async def stream_chat(
        self,
        model: str,
        messages: list[ChatMessage],
        tools: list[dict[str, Any]] | None = None,
    ) -> AsyncIterator[StreamEvent]:
        """Streame la réponse par `/api/chat`, une ligne de JSON par morceau généré."""
        payload: dict[str, Any] = {
            "model": model,
            "messages": [native_message(message) for message in messages],
            "stream": True,
        }
        if tools:
            payload["tools"] = tools
        if num_ctx := self._num_ctx(model):
            # La fenêtre de contexte demandée au moteur : tout ce qui dépasse serait oublié.
            payload["options"] = {"num_ctx": num_ctx}

        try:
            async with (
                httpx.AsyncClient(timeout=self._chat_timeout, transport=self._transport) as client,
                client.stream("POST", f"{self._native_url}/api/chat", json=payload) as response,
            ):
                if response.status_code >= 400:
                    detail = (await response.aread()).decode(errors="replace")[:200]
                    raise ProviderError(f"{self.name}: HTTP {response.status_code}: {detail}")
                async for line in response.aiter_lines():
                    if not line.strip():
                        continue
                    chunk = json.loads(line)
                    if error := chunk.get("error"):
                        raise ProviderError(f"{self.name}: {error}")
                    for event in stream_events(chunk):
                        yield event
        except httpx.ConnectError as exc:
            # Le cas le plus courant : Ollama n'est tout simplement pas lancé.
            raise ProviderError(
                f"{self.name}: not running (cannot reach {self._native_url})"
            ) from exc
        except httpx.HTTPError as exc:
            raise ProviderError(f"{self.name}: {str(exc) or type(exc).__name__}") from exc

    async def loaded_models(self) -> list[str]:
        """Les modèles chargés en VRAM en ce moment (GET /api/ps) ; vide en cas d'erreur."""
        try:
            async with httpx.AsyncClient(timeout=3, transport=self._transport) as client:
                response = await client.get(f"{self._native_url}/api/ps")
                response.raise_for_status()
                return [model["name"] for model in response.json().get("models", [])]
        except httpx.HTTPError, ValueError, KeyError, TypeError, AttributeError:
            return []

    async def mixture_of_experts(self, models: list[str]) -> dict[str, tuple[int, int]]:
        """Les modèles « Mixture of Experts » parmi ceux-ci : (experts, experts actifs par token).

        Ces nombres ne figurent que dans la fiche détaillée (POST /api/show) : un modèle dense,
        ou dont la fiche est illisible, est simplement absent du résultat.
        """
        async with httpx.AsyncClient(timeout=5, transport=self._transport) as client:
            infos = await asyncio.gather(*(self._model_info(client, model) for model in models))
        experts = {}
        for model, info in zip(models, infos, strict=True):
            total = _info_ending(info, ".expert_count")
            used = _info_ending(info, ".expert_used_count")
            if total and used:
                experts[model] = (total, used)
        return experts

    async def _model_info(self, client: httpx.AsyncClient, model: str) -> dict[str, Any]:
        info = (await self._show(client, model)).get("model_info")
        return info if isinstance(info, dict) else {}

    async def _show(self, client: httpx.AsyncClient, model: str) -> dict[str, Any]:
        """La fiche détaillée d'un modèle ; vide si elle est illisible."""
        try:
            response = await client.post(f"{self._native_url}/api/show", json={"model": model})
            response.raise_for_status()
            body = response.json()
        except httpx.HTTPError, ValueError:
            return {}
        return body if isinstance(body, dict) else {}

    async def complete_json(
        self,
        model: str,
        messages: list[ChatMessage],
        schema: dict[str, Any],
        *,
        think: bool | None = None,
    ) -> dict[str, Any]:
        """Sortie structurée d'Ollama : `format` reçoit le schéma JSON, qu'il fait respecter.

        Ollama contraint la génération token par token : la réponse est forcément du JSON
        conforme. `think=False` coupe la réflexion des modèles qui raisonnent (plus rapide).
        """
        # Le même contexte que pour discuter : un autre ferait recharger le modèle en VRAM.
        options: dict[str, Any] = {"temperature": 0}
        if num_ctx := self._num_ctx(model):
            options["num_ctx"] = num_ctx
        payload: dict[str, Any] = {
            "model": model,
            "messages": [native_message(message) for message in messages],
            "stream": False,
            "format": schema,
            "options": options,
        }
        if think is not None:
            payload["think"] = think

        try:
            async with httpx.AsyncClient(
                timeout=self._chat_timeout, transport=self._transport
            ) as client:
                response = await client.post(f"{self._native_url}/api/chat", json=payload)
        except httpx.ConnectError as exc:
            raise ProviderError(
                f"{self.name}: not running (cannot reach {self._native_url})"
            ) from exc
        except httpx.HTTPError as exc:
            raise ProviderError(f"{self.name}: {str(exc) or type(exc).__name__}") from exc
        if response.status_code >= 400:
            raise ProviderError(f"{self.name}: HTTP {response.status_code}: {response.text[:200]}")
        message = response.json().get("message") or {}
        return parse_json_object(self.name, message.get("content") or "")


def native_message(message: ChatMessage) -> dict[str, Any]:
    """Un message au format d'Ollama : les arguments d'outils y sont des objets, pas du texte,
    et les images une simple liste de base64."""
    payload: dict[str, Any] = {"role": message.role, "content": message.content}
    if message.images:
        payload["images"] = [image.data for image in message.images]
    if message.tool_calls:
        payload["tool_calls"] = [
            {
                "function": {
                    "name": call["function"]["name"],
                    "arguments": as_object(call["function"]["arguments"]),
                }
            }
            for call in message.tool_calls
        ]
    return payload


def as_object(arguments: Any) -> dict[str, Any]:
    """Les arguments d'un appel d'outil, quel que soit le format d'où ils viennent."""
    if isinstance(arguments, dict):
        return arguments
    try:
        parsed = json.loads(arguments or "{}")
    except json.JSONDecodeError:
        return {}
    return parsed if isinstance(parsed, dict) else {}


def _info_ending(info: dict[str, Any], suffix: str) -> int | None:
    """Une valeur de la fiche, préfixée par l'architecture : « gptoss.expert_count »."""
    return next(
        (value for key, value in info.items() if key.endswith(suffix) and isinstance(value, int)),
        None,
    )


def stream_events(chunk: dict[str, Any]) -> Iterator[StreamEvent]:
    """Traduit un morceau du stream d'Ollama en événements communs à tous les fournisseurs."""
    message = chunk.get("message") or {}
    if thinking := message.get("thinking"):
        yield ReasoningEvent(content=thinking)
    if content := message.get("content"):
        yield TokenEvent(content=content)
    for call in message.get("tool_calls") or []:
        function = call.get("function") or {}
        yield ToolCallEvent(
            # Ollama ne numérote pas toujours ses appels ; l'identifiant sert aux autorisations.
            id=call.get("id") or f"call_{uuid.uuid4().hex[:8]}",
            name=function.get("name", ""),
            arguments=json.dumps(function.get("arguments") or {}),
        )
    if chunk.get("done"):
        yield UsageEvent(
            prompt_tokens=chunk.get("prompt_eval_count") or 0,
            completion_tokens=chunk.get("eval_count") or 0,
        )
