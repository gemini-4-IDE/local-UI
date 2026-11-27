# Gemini 4 — Argon IDE

A lightweight, self-hosted web IDE for the **Gemini 4** model family, built on the [Google Antigravity SDK](https://pypi.org/project/google-antigravity/).

Supports multi-turn agentic sessions with **Argon**, **Carbon**, and **Hydrogen** models, configurable thinking levels, context compaction, and a built-in KaTeX-rendered chat UI.

---

## Models

| Model | Label | Tagline |
|---|---|---|
| `gemini-4-argon` | Gemini 4 Argon | Frontier Coding |
| `gemini-4-carbon` | Gemini 4 Carbon | Deep Reasoning |
| `gemini-4-neon` | Gemini 4 Neon | Price-Performance Frontier |
| `gemini-4-hydrogen` | Gemini 4 Hydrogen | Fast Workhorse |

Thinking levels: `minimal` · `low` · `medium` · `high` · `extra_high` (model-dependent).

---

## Requirements

- Python 3.11+
- A Google Cloud project with Vertex AI enabled and access to the Gemini 4 model family
- [Application Default Credentials](https://cloud.google.com/docs/authentication/application-default-credentials) configured (`gcloud auth application-default login`)

```bash
pip install -r requirements.txt
```

**Dependencies** (`requirements.txt`):
```
google-antigravity==0.1.23
google-cloud-aiplatform==2.9.0
google-auth==2.62.2
google-genai==2.34.0
```

---

## Configuration

Edit `argon_config.json` before first run:

```json
{
  "project": "my-google-cloud-project",
  "location": "global",
  "vertex": true,
  "workspace_dir": null,
  "default_model": "gemini-4-argon",
  "default_thinking_level": "high"
}
```

| Key | Description |
|---|---|
| `project` | Your Google Cloud project ID |
| `location` | Vertex AI location (e.g. `global`, `us-central1`) |
| `workspace_dir` | Optional path the agent can read/write; `null` to disable |
| `default_model` | Model alias used when none is specified |
| `default_thinking_level` | `low` / `medium` / `high` / `extra_high` |
| `compaction_tokens` | Token threshold before context is compacted (default: `90000`) |
| `port` | Local server port (default: `8000`) |

---

## Running

```bash
python web_argon.py
```

The server starts at `http://127.0.0.1:8000` and opens a browser tab automatically (`open_browser: true`).

---

## Project Structure

```
├── web_argon.py          # FastAPI server + WebSocket handler
├── argon_core.py         # Agent session management, compaction, tool routing
├── argon_preview.py      # Artifact / preview rendering helpers
├── argon_ui.html         # Main chat UI (served directly)
├── argon_ui.js           # UI logic
├── argon_config.json     # Configuration (edit before running)
├── requirements.txt
└── frontend_dist/        # Pre-built assets (KaTeX fonts, CSS, JS bundles)
```

---

## Notes

- Sessions are stored locally as SQLite databases in `.ag_sessions/`. This directory is excluded from version control.
- The IDE supports **context compaction** — when the token count approaches `compaction_tokens`, the session history is summarized automatically to prevent hitting model limits.
- `workspace_dir: null` disables filesystem tool access for the agent. Set it to an absolute path to give the agent read/write access to that directory.

---

## Disclaimer
This is an independent experimental project created for educational and testing purposes. It is not affiliated with, endorsed by, or sponsored by Google. "Gemini", "Vertex AI", and "Google Cloud" are trademarks of Google LLC.
