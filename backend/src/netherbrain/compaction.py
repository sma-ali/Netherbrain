"""Compacter une conversation : un résumé remplace les anciens messages auprès du modèle.

Les modèles locaux ont des fenêtres de 8 à 16K tokens : une longue conversation finit par ne
plus y tenir, et Ollama tronque alors l'historique en silence, par le début. Le résumé garde
l'essentiel (le but, les décisions, les fichiers touchés, ce qui reste à faire) en bien moins
de place. Les messages restent affichés et enregistrés : seul l'envoi au modèle change.
"""

from collections.abc import Sequence
from typing import Protocol

from netherbrain.providers import LLMProvider
from netherbrain.schemas import ChatMessage, TokenEvent

INSTRUCTIONS = """\
You are compacting a conversation so it can continue without its full transcript, which no \
longer fits in the context window. Write a summary that will replace the older messages.

Keep everything needed to carry on as if nothing was lost:
- the user's goals, requests and stated preferences;
- decisions made and facts established (with exact names, numbers, commands);
- files and code touched: paths, what changed and why;
- errors met and how they were solved;
- open questions and the next steps.

Drop greetings, repetitions and anything already superseded. Use short bullet points under a \
few headings. Write in the language of the conversation. Output only the summary.
"""

# Un long bloc de code ou un fichier entier ne garde que son début et sa fin : le résumé doit
# tenir, lui aussi, dans la fenêtre du modèle qui l'écrit.
MESSAGE_LIMIT = 3000


class CompactError(Exception):
    """Le modèle n'a pas produit de résumé."""


class Summarizable(Protocol):
    role: str
    content: str
    steps: list[dict] | None


def clip(text: str, limit: int = MESSAGE_LIMIT) -> str:
    if len(text) <= limit:
        return text
    half = limit // 2
    return f"{text[:half]}\n[… {len(text) - limit} characters cut …]\n{text[-half:]}"


def transcript(messages: Sequence[Summarizable], previous: str | None = None) -> str:
    """La conversation à résumer, en texte, avec le résumé précédent s'il y en a un."""
    parts: list[str] = []
    if previous:
        parts.append(f"## Summary of the even earlier conversation\n{previous}")
    lines: list[str] = []
    for message in messages:
        speaker = "User" if message.role == "user" else "Assistant"
        for step in message.steps or []:
            lines.append(f"[{speaker} used {step.get('summary')}: {step.get('status')}]")
        if message.content:
            lines.append(f"{speaker}: {clip(message.content)}")
    parts.append("## Conversation\n" + "\n\n".join(lines))
    return "\n\n".join(parts)


async def summarize(
    provider: LLMProvider,
    model: str,
    messages: Sequence[Summarizable],
    previous: str | None = None,
) -> str:
    """Le résumé écrit par le modèle ; la réflexion des modèles qui raisonnent est ignorée."""
    request = [
        ChatMessage(role="system", content=INSTRUCTIONS),
        ChatMessage(role="user", content=transcript(messages, previous)),
    ]
    chunks: list[str] = []
    async for event in provider.stream_chat(model, request):
        if isinstance(event, TokenEvent):
            chunks.append(event.content)
    summary = "".join(chunks).strip()
    if not summary:
        raise CompactError(f"{model} wrote no summary")
    return summary
