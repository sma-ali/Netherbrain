# syntax=docker/dockerfile:1

# --- Étape de build : installer les dépendances avec uv ---
FROM python:3.14-slim AS builder
COPY --from=ghcr.io/astral-sh/uv:0.12.13 /uv /bin/uv

# Précompiler les .pyc (démarrage plus rapide), copier les fichiers depuis le cache au lieu de
# créer des liens physiques, et utiliser le Python de l'image au lieu d'en télécharger un.
ENV UV_COMPILE_BYTECODE=1 UV_LINK_MODE=copy UV_PYTHON_DOWNLOADS=0

WORKDIR /app

# Les dépendances d'abord : cette couche reste en cache tant que pyproject.toml et uv.lock
# ne changent pas, donc modifier le code ne réinstalle pas tous les paquets.
RUN --mount=type=cache,target=/root/.cache/uv \
    --mount=type=bind,source=uv.lock,target=uv.lock \
    --mount=type=bind,source=pyproject.toml,target=pyproject.toml \
    uv sync --locked --no-install-project --no-dev --extra voice

# Puis l'application elle-même, installée comme un paquet classique (non éditable).
COPY pyproject.toml uv.lock ./
COPY src ./src
RUN --mount=type=cache,target=/root/.cache/uv \
    uv sync --locked --no-dev --no-editable --extra voice

# --- Étape d'exécution : juste Python et l'environnement virtuel, sans uv ni sources ---
FROM python:3.14-slim

# git : les outils Git de l'agent (état, diff, commits dans le dossier de travail).
RUN apt-get update \
    && apt-get install --yes --no-install-recommends git \
    && rm -rf /var/lib/apt/lists/*

# Ne jamais tourner en root dans le conteneur.
RUN useradd --create-home --uid 1000 netherbrain
# Le cache des modèles Whisper (dictée) : créé ici pour que le volume monté dessus appartienne
# à l'utilisateur de l'API, et non à root.
RUN install -d -o netherbrain -g netherbrain /home/netherbrain/.cache/huggingface
WORKDIR /app
COPY --from=builder --chown=netherbrain:netherbrain /app/.venv /app/.venv

ENV PATH="/app/.venv/bin:$PATH" PYTHONUNBUFFERED=1
USER netherbrain
EXPOSE 8000

HEALTHCHECK --interval=10s --timeout=3s --start-period=5s --retries=3 \
    CMD ["python", "-c", "import urllib.request; urllib.request.urlopen('http://localhost:8000/api/health')"]

# Au démarrage : appliquer les migrations, puis lancer l'API. « exec » remplace le shell par
# uvicorn, qui reçoit alors directement les signaux d'arrêt envoyés par `docker stop`.
CMD ["sh", "-c", "python -m netherbrain.db.migrate && exec uvicorn netherbrain.main:app --host 0.0.0.0 --port 8000"]
