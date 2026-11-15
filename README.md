# Netherbrain

[![CI](https://github.com/sma-ali/Netherbrain/actions/workflows/ci.yml/badge.svg)](https://github.com/sma-ali/Netherbrain/actions/workflows/ci.yml)
[![Licence MIT](https://img.shields.io/badge/licence-MIT-blue.svg)](LICENSE)
![Python 3.14](https://img.shields.io/badge/python-3.14-3776AB?logo=python&logoColor=white)
![Next.js 16](https://img.shields.io/badge/Next.js-16-000000?logo=nextdotjs)

**Une interface de chat auto-hébergée pour des LLM locaux et distants, avec un agent de code qui
modifie vos projets uniquement avec votre accord.**

![L'agent propose une modification avec son diff et attend l'accord](docs/capture.png)

## Ce qu'il fait

- **Tous vos modèles au même endroit** : locaux (Ollama, llama.cpp) et distants (OpenRouter, Groq).
- **Un agent de code sous contrôle** : il lit et modifie un projet, et chaque écriture ou commande
  attend votre accord, avec le diff exact sous les yeux.
- **Des fichiers joints au chat** : documents, dossiers et images ; les longs documents sont
  fouillés par RAG.
- **Comparer et choisir un modèle** : 2 à 4 modèles côte à côte, un catalogue avec mesures réelles,
  et un conseiller qui recommande le bon modèle pour votre besoin.
- **Une qualité qui se mesure** : vos 👍/👎, un juge qui note les réponses à l'aveugle, un banc
  d'essai qui rejoue vos questions, et un garde-fou qui signale un modèle mal choisi.
- **L'ergonomie de Claude Code** : réponse en chronologie (texte et outils intercalés), jauge
  de contexte et compactage, retour arrière des fichiers modifiés par l'agent, réponse à refaire
  avec un autre modèle, dictée au micro transcrite sur la machine.

## Architecture

```
Next.js ──SSE──> FastAPI ──> Ollama, llama.cpp (GPU local)
                    │    └──> OpenRouter, Groq (optionnels)
                    ├──> PostgreSQL + pgvector (historique, RAG)
                    └──> outils de l'agent ──> vos dossiers (sur accord)
```

| | Stack |
|---|---|
| Backend | Python 3.14, FastAPI, SQLAlchemy 2 async, Alembic, pytest, Ruff, uv |
| Base | PostgreSQL 18 + pgvector |
| Frontend | Next.js 16, React 19, TypeScript, Tailwind CSS 4, shadcn/ui, Vitest |
| Livraison | Docker Compose (images multi-étapes, non-root), GitHub Actions |

## Démarrage

Prérequis : Docker, et [Ollama](https://ollama.com) avec au moins un modèle (`ollama pull qwen3:8b`).

```bash
docker compose up --build
```

Puis ouvrir <http://localhost:3000>.

## Tests

```bash
cd backend && uv run pytest     # 352 tests, sans GPU ni réseau
cd frontend && npm test         # 66 tests
```

La CI relance lint, tests (sur un vrai PostgreSQL), build et images Docker à chaque push.

## Documentation

- [Guide d'utilisation](docs/guide.md) : projets, agent, fichiers joints, comparaison, qualité, catalogue
- [Développement](docs/developpement.md) : lancer sans Docker, clés d'API, tests, référence de l'API

## Licence

[MIT](LICENSE)
