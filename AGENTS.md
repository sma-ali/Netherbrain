# Netherbrain

A self-hosted chat platform for several LLMs: local models (Ollama, llama.cpp) and remote ones
through any OpenAI-compatible API. FastAPI backend, Next.js frontend, PostgreSQL with pgvector.
docs/guide.md describes every feature and docs/developpement.md the API: read the section you
need before changing it.

## Where things are

- `backend/src/netherbrain/`, the Python API (3.14, FastAPI, SQLAlchemy 2 async, uv):
  - `main.py` creates the app; `config.py` holds the settings (`NETHERBRAIN_*` variables).
  - `api/`, the routes: `conversations.py` (chat with history, agent loop), `chat.py`,
    `comparisons.py`, `projects.py`, `attachments.py`, `catalog.py`, `advisor.py`.
  - `providers/`, the LLM backends behind the `LLMProvider` interface (`base.py`):
    `openai_compatible.py`, `ollama.py`, `llamacpp.py`, `registry.py`, `catalog.py`.
  - `agent/`, the coding agent: `tools.py` (tools and folder access), `approvals.py`,
    `diff.py`, `git.py`, `prompt.py` (instructions given to the model).
  - `projects/`, project folders (`workspace.py`) and the project's system prompt (`prompt.py`).
  - `rag/`, attachments: extraction, chunking, embeddings, retrieval.
  - `advisor/`, model recommendations for a described need.
  - `db/models.py`, the tables; `migrations/versions/`, the Alembic migrations.
- `backend/tests/`, pytest, with fake providers: no GPU or network needed.
- `frontend/src/`, Next.js 16, React 19, TypeScript, Tailwind 4, shadcn/ui:
  `app/` (pages), `components/`, `hooks/` (`use-chat.ts`…), `lib/` (`api.ts` and the logic,
  tested with Vitest in `*.test.ts`).

There is no `app.py`, `coder.py`, Redis or ChromaDB: do not look for them.

## Checks to run after a change

In `backend/`: `uv run pytest`, `uv run ruff check .`, `uv run ruff format --check .`
In `frontend/`: `npm test`, `npm run lint`, `npx tsc --noEmit`
After changing `db/models.py`: `uv run alembic revision --autogenerate -m "..."`, then read it.

## Conventions

- Code (names, identifiers) in English; comments, docs and commit messages in French.
- Prompts sent to the models are in English.
- Commits: Conventional Commits in lowercase, short (`feat(backend): ...`).
- Every new behaviour gets a test, and docs/ (README.md for a headline) is updated when a
  feature changes.
