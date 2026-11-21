import os
import re
import gc
import sys
import time
import json
import shutil
import base64
import socket
import inspect
import asyncio
import math
import mimetypes
import webbrowser
from tempfile import NamedTemporaryFile
from threading import RLock
from uuid import uuid4
from datetime import datetime
from urllib.parse import unquote, urlencode
import google.antigravity as ag
from google.antigravity import Agent, LocalAgentConfig, CapabilitiesConfig
from google.antigravity import types as ag_types
from google.antigravity.hooks import policy


# Automatically locks workspace to the parent project folder (PK_MAIN) when living inside ./argon
ARGON_DIR = os.path.dirname(os.path.abspath(__file__))


def load_argon_config() -> dict:
    try:
        with open(os.path.join(ARGON_DIR, "argon_config.json"), encoding="utf-8") as config_file:
            config = json.load(config_file)
        return config if isinstance(config, dict) else {}
    except (OSError, ValueError):
        return {}


_BOOT_CFG = load_argon_config()


def _resolve_workspace_dir(cfg: dict) -> str:
    env_ws = os.environ.get("ARGON_WORKSPACE")
    if env_ws:
        return os.path.realpath(env_ws)
    cfg_ws = cfg.get("workspace_dir")
    if cfg_ws and isinstance(cfg_ws, str) and cfg_ws.strip():
        raw_ws = cfg_ws.strip()
        if os.path.isabs(raw_ws):
            return os.path.realpath(raw_ws)
        return os.path.realpath(os.path.join(ARGON_DIR, raw_ws))
    return os.path.realpath(
        os.path.dirname(ARGON_DIR) if os.path.basename(ARGON_DIR).lower() == "argon" else ARGON_DIR
    )


WORKSPACE_DIR = _resolve_workspace_dir(_BOOT_CFG)


def get_cloud_settings() -> tuple[str, str]:
    config = load_argon_config()
    return (
        os.environ.get("GOOGLE_CLOUD_PROJECT") or config.get("project") or PROJECT or "",
        os.environ.get("GOOGLE_CLOUD_LOCATION") or config.get("location") or LOCATION or "global",
    )


def write_json_atomic(path: str, value) -> None:
    with NamedTemporaryFile(mode="w", encoding="utf-8", dir=os.path.dirname(path),
                            suffix=".tmp", delete=False) as temp:
        temp_path = temp.name
        try:
            json.dump(value, temp, indent=2, ensure_ascii=False)
            temp.close()
            os.replace(temp_path, path)
        finally:
            temp.close()
            if os.path.exists(temp_path):
                os.unlink(temp_path)


SESSIONS_DIR = os.path.join(WORKSPACE_DIR, ".ag_sessions")
UI_HISTORY_DIR = os.path.join(SESSIONS_DIR, "ui_history")
UPLOADS_DIR = os.path.join(SESSIONS_DIR, "uploads")
SESSION_META_FILE = os.path.join(SESSIONS_DIR, "session_labels.json")

os.makedirs(SESSIONS_DIR, exist_ok=True)
os.makedirs(UI_HISTORY_DIR, exist_ok=True)
os.makedirs(UPLOADS_DIR, exist_ok=True)
os.chdir(WORKSPACE_DIR)

HOST = str(os.environ.get("ARGON_HOST") or _BOOT_CFG.get("host") or "127.0.0.1").strip() or "127.0.0.1"
PORT = int(os.environ.get("ARGON_PORT") or _BOOT_CFG.get("port") or 8000)
UI_MODE = str(os.environ.get("ARGON_UI_MODE") or _BOOT_CFG.get("ui_mode") or "auto").strip().lower() or "auto"
OPEN_BROWSER = bool(_BOOT_CFG.get("open_browser", True))
VERTEX = bool(_BOOT_CFG.get("vertex", True))
PROJECT = str(os.environ.get("GOOGLE_CLOUD_PROJECT") or _BOOT_CFG.get("project") or "").strip()
LOCATION = str(os.environ.get("GOOGLE_CLOUD_LOCATION") or _BOOT_CFG.get("location") or "global").strip() or "global"
API_KEY = os.environ.get("GEMINI_API_KEY") or _BOOT_CFG.get("api_key")

COMPACTION_TOKENS = int(_BOOT_CFG.get("compaction_tokens") or 90000)
MAX_TOOL_OUTPUT_TOKENS = int(_BOOT_CFG.get("max_tool_output_tokens") or 12000)
MAX_GOAL_AUDITS = int(_BOOT_CFG.get("max_goal_audits") or 3)
MAX_API_RETRIES = int(_BOOT_CFG.get("max_api_retries") or 6)
MAX_OUTPUT_RETRIES = int(_BOOT_CFG.get("max_output_retries") or 4)
MAX_SUBAGENT_DEPTH = int(_BOOT_CFG.get("max_subagent_depth") or 2)

_NEON_MODEL = {"id": "gemini-4-neon", "short": "neon", "label": "Gemini 4 Neon"}
_FALLBACK_MODELS = [
    {"id": "gemini-4-argon", "short": "argon", "label": "Gemini 4 Argon"},
    {"id": "gemini-4-carbon", "short": "carbon", "label": "Gemini 4 Carbon"},
    {"id": "gemini-4-hydrogen", "short": "hydrogen", "label": "Gemini 4 Hydrogen"},
    _NEON_MODEL,
]


def _load_models_from_config(cfg: dict) -> list[dict]:
    raw_models = cfg.get("models")
    if not isinstance(raw_models, list) or not raw_models:
        return [dict(m) for m in _FALLBACK_MODELS]
    parsed = []
    seen = set()
    for item in raw_models:
        if not isinstance(item, dict):
            continue
        mid = str(item.get("id") or "").strip().lower()
        if not mid or mid in seen:
            continue
        seen.add(mid)
        short = str(item.get("short") or mid.replace("gemini-4-", "").replace("gemini-", "")).strip()
        label = str(item.get("label") or mid).strip()
        entry = {"id": mid, "short": short, "label": label}
        if isinstance(item.get("thinking_levels"), list):
            entry["thinking_levels"] = list(item["thinking_levels"])
        parsed.append(entry)
    if parsed and "gemini-4-neon" not in seen:
        parsed.append(dict(_NEON_MODEL))
    return parsed if parsed else [dict(m) for m in _FALLBACK_MODELS]


AVAILABLE_MODELS = _load_models_from_config(_BOOT_CFG)
MODEL_ALIASES = {}
for _m in AVAILABLE_MODELS:
    MODEL_ALIASES[_m["id"].lower()] = _m["id"]
    if _m.get("short"):
        MODEL_ALIASES[_m["short"].lower()] = _m["id"]
for _fb in _FALLBACK_MODELS:
    MODEL_ALIASES.setdefault(_fb["id"], _fb["id"])
    MODEL_ALIASES.setdefault(_fb["short"], _fb["id"])

MODEL_DISPLAY_NAMES = {m["id"]: m["label"] for m in AVAILABLE_MODELS}
_RAW_DEFAULT_MODEL = str(_BOOT_CFG.get("default_model") or "gemini-4-argon").strip().lower()
DEFAULT_MODEL = MODEL_ALIASES.get(_RAW_DEFAULT_MODEL, AVAILABLE_MODELS[0]["id"])


def normalize_model_name(model: str | None) -> str:
    if not model:
        return DEFAULT_MODEL
    clean = str(model).strip().lower()
    return MODEL_ALIASES.get(clean, clean if clean.startswith("gemini-") else DEFAULT_MODEL)


def get_model_display_name(model: str | None) -> str:
    norm = normalize_model_name(model)
    return MODEL_DISPLAY_NAMES.get(norm, norm)


_FALLBACK_THINKING_LEVELS = [
    {"id": "minimal", "short": "Min", "label": "Minimal"},
    {"id": "low", "short": "Low", "label": "Low"},
    {"id": "medium", "short": "Medium", "label": "Medium"},
    {"id": "high", "short": "High", "label": "High"},
    {"id": "extra_high", "short": "XHigh", "label": "Extra High"},
]


def _load_thinking_levels_from_config(cfg: dict) -> list[dict]:
    raw_lvls = cfg.get("thinking_levels")
    if not isinstance(raw_lvls, list) or not raw_lvls:
        return [dict(x) for x in _FALLBACK_THINKING_LEVELS]
    parsed = []
    seen = set()
    for item in raw_lvls:
        if not isinstance(item, dict):
            continue
        lid = str(item.get("id") or "").strip().lower()
        if not lid or lid in seen:
            continue
        seen.add(lid)
        short = str(item.get("short") or lid.title()).strip()
        label = str(item.get("label") or short).strip()
        parsed.append({"id": lid, "short": short, "label": label})
    return parsed if parsed else [dict(x) for x in _FALLBACK_THINKING_LEVELS]


AVAILABLE_THINKING_LEVELS = _load_thinking_levels_from_config(_BOOT_CFG)
THINKING_LEVEL_ALIASES = {
    "min": "minimal",
    "minimal": "minimal",
    "low": "low",
    "med": "medium",
    "medium": "medium",
    "high": "high",
    "xhigh": "extra_high",
    "x-high": "extra_high",
    "x_high": "extra_high",
    "extrahigh": "extra_high",
    "extra-high": "extra_high",
    "extra_high": "extra_high",
    "extra high": "extra_high",
}
for _lvl in AVAILABLE_THINKING_LEVELS:
    THINKING_LEVEL_ALIASES[_lvl["id"].lower()] = _lvl["id"]
    THINKING_LEVEL_ALIASES[_lvl["short"].lower()] = _lvl["id"]
    THINKING_LEVEL_ALIASES[_lvl["label"].lower()] = _lvl["id"]

_RAW_DEFAULT_THINKING = str(_BOOT_CFG.get("default_thinking_level") or "high").strip().lower()
DEFAULT_THINKING_LEVEL = THINKING_LEVEL_ALIASES.get(_RAW_DEFAULT_THINKING, "high")


def normalize_thinking_level(thinking: str | None) -> str:
    if not thinking:
        return DEFAULT_THINKING_LEVEL
    clean = str(thinking).strip().lower()
    return THINKING_LEVEL_ALIASES.get(clean, DEFAULT_THINKING_LEVEL)


_ALL_THINKING_IDS = [lvl["id"] for lvl in AVAILABLE_THINKING_LEVELS]
_DEFAULT_MODEL_THINKING_LEVELS = {
    "gemini-4-argon": ["low", "medium", "high"],
    "gemini-4-carbon": ["low", "medium", "high"],
    "gemini-4-hydrogen": ["low", "medium", "high", "extra_high"],
    "gemini-4-neon": ["low", "medium", "high", "extra_high"],
}


def _load_model_thinking_levels() -> dict[str, list[str]]:
    mapping = {k: list(v) for k, v in _DEFAULT_MODEL_THINKING_LEVELS.items()}
    cfg = load_argon_config()
    for item in cfg.get("models") or []:
        if not isinstance(item, dict):
            continue
        mid = normalize_model_name(item.get("id"))
        raw_levels = item.get("thinking_levels")
        if isinstance(raw_levels, list) and raw_levels:
            cleaned = []
            for lv in raw_levels:
                norm_lv = normalize_thinking_level(lv)
                if norm_lv in _ALL_THINKING_IDS and norm_lv not in cleaned:
                    cleaned.append(norm_lv)
            if cleaned:
                mapping[mid] = cleaned
    return mapping


MODEL_THINKING_LEVELS = _load_model_thinking_levels()
for _m in AVAILABLE_MODELS:
    _m["thinking_levels"] = list(
        MODEL_THINKING_LEVELS.get(_m["id"], ["low", "medium", "high"])
    )


def get_allowed_thinking_levels(model: str | None) -> list[str]:
    norm_model = normalize_model_name(model)
    allowed = MODEL_THINKING_LEVELS.get(norm_model)
    if allowed:
        return list(allowed)
    return ["low", "medium", "high"]


def normalize_thinking_for_model(thinking: str | None, model: str | None) -> str:
    norm = normalize_thinking_level(thinking)
    allowed = get_allowed_thinking_levels(model)
    if norm in allowed:
        return norm
    if not allowed:
        return DEFAULT_THINKING_LEVEL
    order = {lvl: idx for idx, lvl in enumerate(_ALL_THINKING_IDS)}
    target_idx = order.get(norm)
    if target_idx is not None:
        allowed_idxs = [(order.get(lvl, 0), lvl) for lvl in allowed]
        if target_idx < min(i for i, _ in allowed_idxs):
            return min(allowed_idxs)[1]
        if target_idx > max(i for i, _ in allowed_idxs):
            return max(allowed_idxs)[1]
    if DEFAULT_THINKING_LEVEL in allowed:
        return DEFAULT_THINKING_LEVEL
    return allowed[-1]


def is_port_in_use(port: int, host: str = "127.0.0.1") -> bool:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.settimeout(0.3)
        return s.connect_ex((host, port)) == 0


def ensure_port_available(preferred_port: int = PORT, host: str = HOST) -> int:
    """Choose a free local port without terminating another process."""
    for port in range(preferred_port, preferred_port + 20):
        if not is_port_in_use(port, host):
            return port
    return 0


# --- Session Labels & UI Chat History Persistence ---

def load_session_labels() -> dict:
    if os.path.isfile(SESSION_META_FILE):
        try:
            with open(SESSION_META_FILE, "r", encoding="utf-8") as f:
                return json.load(f)
        except Exception:
            pass
    return {}


def save_session_label(session_id: str, label: str):
    if not session_id:
        return
    labels = load_session_labels()
    labels[session_id] = label.strip()
    write_json_atomic(SESSION_META_FILE, labels)


def get_ui_history_path(session_id: str) -> str:
    safe_id = "".join(c for c in session_id if c.isalnum() or c in ("-", "_"))
    return os.path.join(UI_HISTORY_DIR, f"{safe_id}.json")


def load_ui_history(session_id: str) -> list:
    if not session_id:
        return []
    path = get_ui_history_path(session_id)
    if os.path.isfile(path):
        try:
            with open(path, "r", encoding="utf-8") as f:
                return json.load(f)
        except Exception:
            pass
    return []


def append_ui_turn(
    session_id: str,
    user_msg: str,
    thought: str,
    tools: list,
    answer: str,
    handoff_attached: bool = False,
    attachments_meta: list | None = None,
    elapsed_s: float | None = None,
    timeline: list | None = None,
    slash_command: str | None = None,
    model: str | None = None,
    usage: dict = None,
):
    if not session_id:
        return
    history = load_ui_history(session_id)
    turn_entry = {
        "ts": datetime.now().strftime("%Y-%m-%d %H:%M:%S"),
        "model": normalize_model_name(model),
        "user": user_msg,
        "thought": thought,
        "tools": tools,
        "timeline": timeline or [],
        "slash_command": slash_command or "",
        "answer": answer,
        "handoff_attached": handoff_attached,
        "attachments": attachments_meta or [],
        "elapsed_s": round(elapsed_s, 1) if elapsed_s is not None else None,
    }
    if usage and isinstance(usage, dict):
        turn_entry["usage"] = usage
    history.append(turn_entry)
    path = get_ui_history_path(session_id)
    write_json_atomic(path, history)

    labels = load_session_labels()
    title_src = user_msg.strip()
    if not title_src and attachments_meta:
        title_src = f"[Attachment: {attachments_meta[0].get('name', 'file')}]"
    if session_id not in labels and title_src:
        clean_title = title_src.splitlines()[0][:38]
        if len(title_src) > 38:
            clean_title += "..."
        save_session_label(session_id, clean_title)


# --- Handoff & System Instructions ---

def supports_templated_instructions() -> bool:
    sig = inspect.signature(LocalAgentConfig).parameters
    return (
        "system_instructions" in sig
        and hasattr(ag_types, "TemplatedSystemInstructions")
        and hasattr(ag_types, "SystemInstructionSection")
    )


def find_handoff_path():
    for name in ("handoff.md", "HANDOFF.md", "Handoff.md"):
        candidate = os.path.join(WORKSPACE_DIR, name)
        if os.path.isfile(candidate):
            return candidate
    return os.path.join(WORKSPACE_DIR, "handoff.md")


def read_handoff():
    path = find_handoff_path()
    if not os.path.isfile(path):
        return {
            "exists": False,
            "filename": "handoff.md",
            "content": "",
            "mtime": None,
            "size_kb": 0,
            "mode": "missing",
        }
    try:
        with open(path, "r", encoding="utf-8", errors="replace") as f:
            content = f.read()
        stat = os.stat(path)
        mtime = datetime.fromtimestamp(stat.st_mtime).strftime("%Y-%m-%d %H:%M:%S")
        size_kb = round(stat.st_size / 1024, 1)
        has_text = len(content.strip()) > 0
        mode = "on_demand" if has_text else "missing"
        return {
            "exists": has_text,
            "filename": os.path.basename(path),
            "content": content,
            "mtime": mtime,
            "size_kb": size_kb,
            "mode": mode,
        }
    except Exception as e:
        return {"exists": False, "filename": "handoff.md", "content": "", "error": str(e), "mode": "error"}


def get_path_size(path):
    if os.path.isfile(path):
        return os.path.getsize(path)
    total = 0
    for root, _, files in os.walk(path):
        for f in files:
            fp = os.path.join(root, f)
            if os.path.exists(fp):
                total += os.path.getsize(fp)
    return total


def _normalize_session_filename(name: str):
    """Extract base session ID from .ag_sessions entries.

    Real session IDs are 32-character hex UUIDs. Any file whose stem is shorter
    than 32 characters is not a session file and must be excluded to prevent
    pydantic validation errors (conversation_id must be >= 32 chars).
    """
    _NON_SESSION_NAMES = {
        "ui_history", "uploads",
        "session_labels.json", "credits_state.json",
        "credits_monitoring.json", "ui_prefs.json",
    }
    if name.startswith(".") or name in _NON_SESSION_NAMES:
        return None
    sid = name[5:] if name.startswith("traj-") else name
    for ext in (".db-wal", ".db-shm", ".db-journal", ".db", ".json", ".jsonl", ".sqlite"):
        if sid.endswith(ext):
            sid = sid[: -len(ext)]
            break
    else:
        sid = os.path.splitext(sid)[0]
    # Pydantic requires conversation_id >= 32 chars; real session IDs are 32-char hex UUIDs
    return sid if len(sid) >= 32 else None


def list_sessions():
    """Return all saved sessions in .ag_sessions sorted newest first."""
    if not os.path.exists(SESSIONS_DIR):
        return []

    labels = load_session_labels()
    candidates = {}

    for name in os.listdir(SESSIONS_DIR):
        sid = _normalize_session_filename(name)
        if not sid:
            continue
        full_path = os.path.join(SESSIONS_DIR, name)
        try:
            raw_mtime = os.path.getmtime(full_path)
            fsize = get_path_size(full_path)
        except OSError:
            continue

        if sid not in candidates:
            candidates[sid] = {
                "id": sid,
                "label": labels.get(sid, sid[:16] + "..."),
                "raw_mtime": raw_mtime,
                "total_bytes": fsize,
            }
        else:
            candidates[sid]["total_bytes"] += fsize
            if raw_mtime > candidates[sid]["raw_mtime"]:
                candidates[sid]["raw_mtime"] = raw_mtime

    sorted_list = sorted(candidates.values(), key=lambda x: x["raw_mtime"], reverse=True)
    results = []
    for item in sorted_list:
        results.append({
            "id": item["id"],
            "label": item["label"],
            "mtime": datetime.fromtimestamp(item["raw_mtime"]).strftime("%Y-%m-%d %H:%M:%S"),
            "size_kb": round(item["total_bytes"] / 1024, 1),
        })
    return results


def _remove_path_with_retry(path: str, retries: int = 5, delay: float = 0.06):
    """Delete a file or directory, retrying briefly for transient Windows SQLite file locks."""
    last_err = None
    for attempt in range(retries):
        try:
            if os.path.isdir(path) and not os.path.islink(path):
                shutil.rmtree(path)
            elif os.path.exists(path) or os.path.islink(path):
                os.remove(path)
            return True, None
        except FileNotFoundError:
            return True, None
        except OSError as exc:
            last_err = exc
            if attempt < retries - 1:
                gc.collect()
                time.sleep(delay * (attempt + 1))
    return False, str(last_err)


def delete_session(session_id: str) -> dict:
    """Permanently delete a saved session's database files, UI history JSON, and custom label."""
    if (
        not isinstance(session_id, str)
        or len(session_id) < 32
        or any(ch in session_id for ch in ("/", "\\", "\x00", ".."))
    ):
        return {"ok": False, "error": "Invalid session ID."}

    removed_files = []
    errors = []

    if os.path.isdir(SESSIONS_DIR):
        for name in os.listdir(SESSIONS_DIR):
            if _normalize_session_filename(name) != session_id:
                continue
            full_path = os.path.join(SESSIONS_DIR, name)
            ok, err = _remove_path_with_retry(full_path)
            if ok:
                removed_files.append(name)
            else:
                errors.append(f"{name}: {err}")

    history_path = get_ui_history_path(session_id)
    if os.path.exists(history_path):
        ok, err = _remove_path_with_retry(history_path)
        if ok:
            removed_files.append(os.path.relpath(history_path, SESSIONS_DIR))
        else:
            errors.append(f"ui_history: {err}")

    labels = load_session_labels()
    if session_id in labels:
        labels.pop(session_id, None)
        try:
            write_json_atomic(SESSION_META_FILE, labels)
        except Exception as exc:
            errors.append(f"session_labels: {exc}")

    if errors:
        return {
            "ok": False,
            "session_id": session_id,
            "removed_files": removed_files,
            "error": "; ".join(errors),
        }

    return {
        "ok": True,
        "session_id": session_id,
        "removed_files": removed_files,
    }


def get_latest_session(min_mtime: float = 0.0):
    """Find the newest session in .ag_sessions, optionally filtering for ones modified after min_mtime."""
    if not os.path.exists(SESSIONS_DIR):
        return None
    newest_id = None
    newest_ts = min_mtime
    for name in os.listdir(SESSIONS_DIR):
        sid = _normalize_session_filename(name)
        if not sid:
            continue
        full_path = os.path.join(SESSIONS_DIR, name)
        try:
            ts = os.path.getmtime(full_path)
        except OSError:
            continue
        if ts > newest_ts:
            newest_ts = ts
            newest_id = sid
    return newest_id


def format_tool_badge(tool_call) -> dict:
    """Extract a concise display label, IDs, narrative metadata, and tooltip details from a ToolCall object."""
    t_name = getattr(tool_call, "name", None)
    if hasattr(t_name, "value"):
        t_name = t_name.value
    t_name = str(t_name or tool_call)
    call_id = str(getattr(tool_call, "id", None) or getattr(tool_call, "step_id", None) or "")
    step_id = str(getattr(tool_call, "step_id", None) or call_id)
    args = getattr(tool_call, "args", None) or {}
    if not isinstance(args, dict):
        return {
            "id": call_id,
            "step_id": step_id,
            "name": t_name,
            "label": t_name,
            "detail": "",
            "tool_action": "",
            "tool_summary": "",
            "description": "",
            "tooltip": "",
        }

    tool_action = str(args.get("toolAction") or "").strip()
    tool_summary = str(args.get("toolSummary") or "").strip()
    description = str(args.get("Description") or args.get("Instruction") or args.get("description") or "").strip()

    detail = ""
    subagents_list = args.get("Subagents")
    if isinstance(subagents_list, list) and subagents_list:
        roles = []
        prompts = []
        for sub in subagents_list:
            if isinstance(sub, dict):
                t_type = str(sub.get("TypeName") or sub.get("name") or "subagent").strip()
                t_role = str(sub.get("Role") or "").strip()
                roles.append(f"{t_type} ({t_role})" if t_role else t_type)
                p_txt = str(sub.get("Prompt") or "").strip()
                if p_txt:
                    prompts.append(f"[{t_type}] {p_txt.splitlines()[0][:140]}")
        if roles:
            detail = ", ".join(roles)[:72]
        if prompts and not description:
            description = " | ".join(prompts)

    if not detail and t_name in ("define_subagent", "start_subagent"):
        sub_name = str(args.get("name") or args.get("TypeName") or args.get("Role") or "").strip()
        if sub_name:
            detail = sub_name

    if not detail:
        for key in ("CommandLine", "AbsolutePath", "TargetFile", "query", "Url", "ScriptPath", "toolSummary", "toolAction"):
            val = args.get(key)
            if val and isinstance(val, str):
                if key in ("AbsolutePath", "TargetFile", "ScriptPath"):
                    detail = os.path.basename(val.rstrip("/\\")) or val
                else:
                    max_len = 60 if key == "CommandLine" else 48
                    detail = val.strip().splitlines()[0][:max_len]
                    if len(val.strip()) > max_len:
                        detail += "…"
                break

    label = f"{t_name}: {detail}" if detail else t_name
    try:
        tooltip = json.dumps(args, indent=2, ensure_ascii=False)
    except Exception:
        tooltip = str(args)
    return {
        "id": call_id,
        "step_id": step_id,
        "name": t_name,
        "label": label,
        "detail": detail,
        "tool_action": tool_action,
        "tool_summary": tool_summary,
        "description": description,
        "tooltip": tooltip[:1200],
    }


def _parse_skill_frontmatter(md_text: str) -> dict:
    """Extract YAML frontmatter `name` and `description` from a SKILL.md string."""
    text = (md_text or "").lstrip("\ufeff")
    m = re.match(r"^---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)", text)
    if not m:
        return {}
    lines = m.group(1).splitlines()
    data = {}
    i = 0
    while i < len(lines):
        line = lines[i]
        stripped = line.strip()
        if not stripped or stripped.startswith("#") or line[0] in (" ", "\t"):
            i += 1
            continue
        kv = re.match(r"^([A-Za-z0-9_-]+)[ \t]*:[ \t]*(.*)$", line)
        if not kv:
            i += 1
            continue
        key, raw_val = kv.group(1), kv.group(2).strip()
        i += 1
        if raw_val in (">", ">-", ">+", "|", "|-", "|+") or raw_val == "":
            fold = not raw_val.startswith("|")
            block = []
            while i < len(lines) and (lines[i].startswith((" ", "\t")) or not lines[i].strip()):
                block.append(lines[i].strip() if fold else lines[i].lstrip())
                i += 1
            while block and not block[-1]:
                block.pop()
            val = (" ".join(p for p in block if p) if fold else "\n".join(block)).strip()
        else:
            if len(raw_val) >= 2 and raw_val[0] == raw_val[-1] and raw_val[0] in ('"', "'"):
                q = raw_val[0]
                val = raw_val[1:-1].replace(f"\\{q}", q)
                if q == "'":
                    val = val.replace("''", "'")
            else:
                cont = [raw_val]
                while i < len(lines) and lines[i].startswith((" ", "\t")) and lines[i].strip():
                    cont.append(lines[i].strip())
                    i += 1
                val = " ".join(cont).strip()
        data[key] = val
    return data


def discover_skills() -> list[dict]:
    """Scan <WORKSPACE_DIR>/.agents/skills/*/SKILL.md and ~/.gemini/config/skills/*/SKILL.md."""
    roots = [
        os.path.join(WORKSPACE_DIR, ".agents", "skills"),
        os.path.expanduser(os.path.join("~", ".gemini", "config", "skills")),
    ]
    seen = set()
    skills = []
    for root in roots:
        if not os.path.isdir(root):
            continue
        try:
            entries = sorted(os.listdir(root))
        except OSError:
            continue
        for entry in entries:
            skill_md = os.path.join(root, entry, "SKILL.md")
            if not os.path.isfile(skill_md):
                continue
            try:
                with open(skill_md, encoding="utf-8") as f:
                    meta = _parse_skill_frontmatter(f.read())
            except OSError:
                continue
            name = (meta.get("name") or entry).strip()
            if not name or name.lower() in seen:
                continue
            seen.add(name.lower())
            skills.append({
                "name": name,
                "description": (meta.get("description") or "").strip(),
            })
    return skills


def _make_slash_command(skill_name: str):
    """Construct ag_types.SlashCommand(name=skill_name), falling back to model_construct when SDK enum is strict."""
    try:
        return ag_types.SlashCommand(name=skill_name)
    except Exception:
        return ag_types.SlashCommand.model_construct(name=skill_name)


def parse_slash_command(raw_msg: str) -> tuple:
    """Parse leading built-in or installed-skill slash commands and return (slash_cmd, clean_body, transformed_prompt)."""
    stripped = (raw_msg or "").strip()
    m = re.match(
        r"^(/grill-me|/plan|/goal|/boost|/teamwork-preview|/teamwork)(?:\s+([\s\S]*))?$",
        stripped,
        flags=re.IGNORECASE,
    )
    if not m:
        sm = re.match(r"^/([A-Za-z0-9._-]+)(?:\s+([\s\S]*))?$", stripped)
        if sm:
            cand = sm.group(1).lower()
            skill_map = {s["name"].lower(): s["name"] for s in discover_skills() if s.get("name")}
            if cand in skill_map:
                skill_name = skill_map[cand]
                user_body = (sm.group(2) or "").strip()
                items = [_make_slash_command(skill_name)]
                if user_body:
                    items.append(user_body)
                return f"/{skill_name}", user_body, items
        return "", stripped, raw_msg

    slash_cmd = m.group(1).lower()
    if slash_cmd == "/teamwork":
        slash_cmd = "/teamwork-preview"
    user_body = (m.group(2) or "").strip()

    if slash_cmd == "/grill-me":
        if not user_body:
            user_body = (
                "Review our active PK_MAIN codebase and current objective, and grill me on any unstated assumptions, "
                "parameters, edge cases, and quantitative invariants before writing code."
            )
        transformed = (
            '<slash_command mode="/grill-me" policy="READ_ONLY_INTERVIEW">\n'
            "CRITICAL MODE DIRECTIVE (/grill-me — Pre-Code Stress-Test & Quantitative Interview):\n"
            "1. READ-ONLY ON THIS TURN: You may inspect relevant files in PK_MAIN using read/search tools "
            "(`view_file`, `grep_search`, `find_by_name`, etc.), but you MUST make ZERO file edits and run no mutating commands on this turn.\n"
            "2. STRESS-TEST & INTERVIEW: Act as a Principal Quantitative Researcher and Systems Architect. "
            "Identify ambiguities, unstated parameters, regime/session boundary behavior, NaN/missing-data handling, "
            "execution/slippage assumptions, and any potential look-ahead or same-candle calculation leakage risks.\n"
            "3. OUTPUT FORMAT: Ask a concise, high-leverage numbered list of clarifying questions (with brief context on why each matters "
            "and your recommended default) so we can lock in the exact specification before writing code.\n"
            "</slash_command>\n\n"
            f"User Request:\n{user_body}"
        )
        return slash_cmd, user_body, transformed

    if slash_cmd == "/plan":
        if not user_body:
            user_body = (
                "Inspect the relevant files in PK_MAIN and draft a structured, reviewable implementation and verification plan "
                "for our current objective without editing files yet."
            )
        transformed = (
            '<slash_command mode="/plan" policy="READ_ONLY_ARCHITECT">\n'
            "CRITICAL MODE DIRECTIVE (/plan — Read-Only Implementation & Verification Plan):\n"
            "1. READ-ONLY ON THIS TURN: Inspect the relevant files and code symbols in PK_MAIN using read-only tools, "
            "but make ZERO file edits (`replace_file_content`, `write_to_file`, etc.) on this turn.\n"
            "2. OUTPUT A REVIEWABLE PLAN: Produce a structured step-by-step engineering & quantitative implementation plan covering:\n"
            "   - **Objective & Architectural Scope**\n"
            "   - **Exact Files, Symbols & Line Ranges to Modify** (with clickable `file://` links)\n"
            "   - **Quantitative Invariants Audit** (strict $T-1$ chronological lag, session isolation, edge cases)\n"
            "   - **Verification & Test Plan** (exact commands/tests to run once approved)\n"
            "3. Conclude by awaiting user approval or adjustments before applying edits.\n"
            "</slash_command>\n\n"
            f"User Request:\n{user_body}"
        )
        return slash_cmd, user_body, transformed

    if slash_cmd == "/goal":
        if not user_body:
            user_body = (
                "Execute our active objective in PK_MAIN end-to-end and verify all deliverables with concrete code and test evidence."
            )
        transformed = (
            '<slash_command mode="/goal" policy="AUTONOMOUS_VERIFIED_EXECUTION">\n'
            "CRITICAL MODE DIRECTIVE (/goal — Autonomous Execution with Self-Auditing):\n"
            "1. Execute the objective below end-to-end: inspect the relevant files, apply surgical code changes, and run concrete verification checks (syntax/tests/scripts).\n"
            "2. Strictly uphold all quantitative invariants (no look-ahead bias, strict chronological/session isolation, surgical edits).\n"
            "3. VERIFICATION SIGNAL: When—and ONLY when—every deliverable in the goal is implemented and verified with real tool/test output, "
            "append the exact token `<GOAL_COMPLETE>` at the very end of your response. If any requirement is still unverified or failing, fix it first.\n"
            "</slash_command>\n\n"
            f"Goal Objective:\n{user_body}"
        )
        return slash_cmd, user_body, transformed

    if slash_cmd == "/boost":
        if not user_body:
            user_body = (
                "Perform a 3-Phase Boost deep investigation, surgical implementation, and verification audit on our current PK_MAIN task."
            )
        transformed = (
            '<slash_command mode="/boost" policy="THREE_PHASE_DEEP_REASONING">\n'
            "CRITICAL MODE DIRECTIVE (/boost — 3-Phase Subagent Deep Reasoning & Verification Pipeline):\n"
            "Execute this task using the 3-Phase Boost architecture:\n"
            "1. **Phase 1 (Orchestrator Decomposition)**: Break the problem down into explicit hypotheses, quantitative invariants to preserve, and concrete verifiable subtasks.\n"
            "2. **Phase 2 (Isolated Subagents — Max 2 Concurrent)**: Use `invoke_subagent` (always with `Model='inherit'`, capped at **at most 2 concurrent subagents per batch** to respect Vertex AI rate limits):\n"
            "   - Dispatch `deep_investigator` (or `research`) for read-only root-cause debugging, call-graph tracing, and look-ahead bias auditing.\n"
            "   - Dispatch `deep_coder` (or `self`) for surgical file patching and targeted verification test creation.\n"
            "3. **Phase 3 (Verification & Synthesis)**: Run concrete verification checks (or dispatch `quant_auditor` to verify diffs and test outputs), iterate if any check fails, and present a clear synthesis of root causes, changes applied, and verification evidence.\n"
            "</slash_command>\n\n"
            f"Boost Task:\n{user_body}"
        )
        return slash_cmd, user_body, transformed

    if slash_cmd == "/teamwork-preview":
        if not user_body:
            user_body = (
                "Coordinate a multi-agent Teamwork workflow (Lead -> Parallel Workers -> Quant Auditor Critic) on our active PK_MAIN objective."
            )
        transformed = (
            '<slash_command mode="/teamwork-preview" policy="LEAD_WORKERS_CRITIC_SWARM">\n'
            "CRITICAL MODE DIRECTIVE (/teamwork-preview — Lead → Parallel Workers → Quant Critic Workflow):\n"
            "Act as the Engineering & Quantitative Team Lead and orchestrate the following multi-agent workflow:\n"
            "1. **Stage 1 (Lead Scoping)**: Scope the module workstreams, non-overlapping file boundaries, and quantitative invariants (if the specification has critical ambiguities, ask brief clarifying questions first).\n"
            "2. **Stage 2 (Parallel Worker Delegation — Max 2–3 Concurrent)**: Use `invoke_subagent` to launch isolated specialist subagents:\n"
            "   - Available pre-configured subagents: `deep_investigator` (read-only root-cause & look-ahead auditor), `deep_coder` (surgical file implementation & test runner), `swarm_synthesizer` (cross-check & synthesis), `quant_auditor` (independent verification critic), plus built-in `research` and `self`.\n"
            "   - Every `invoke_subagent` entry MUST specify `TypeName`, `Role`, `Prompt`, and `Model='inherit'` (never switch model tiers on your own).\n"
            "   - Launch at most **2–3 concurrent subagents per batch** to prevent Vertex AI 429 burst throttling, and assign strictly disjoint files when multiple `deep_coder` workers run concurrently.\n"
            "   - After calling `invoke_subagent`, do NOT poll in a loop — simply stop calling tools and wait for the system's reactive wakeup when the subagents finish and report back.\n"
            "3. **Stage 3 (Mandatory Independent Critic — `quant_auditor`)**: Before final sign-off, invoke `quant_auditor` via `invoke_subagent` (`Model='inherit'`) to audit all diffs, run verification tests (`python -m py_compile` / test scripts), and verify strict chronological ($T-1$) and session isolation invariants.\n"
            "4. **Stage 4 (Lead Sign-Off)**: Synthesize the worker deliverables and the `quant_auditor` verification report into a concise final report with clickable `file://` links.\n"
            "</slash_command>\n\n"
            f"Teamwork Objective:\n{user_body}"
        )
        return slash_cmd, user_body, transformed

    return "", stripped, raw_msg


def extract_step_tool_preview(step) -> str:
    """Extract a concise output/error preview from a completed tool Step."""
    parts = []
    err = (getattr(step, "error", None) or "").strip()
    if err:
        parts.append(f"Error: {err}")

    wf = getattr(step, "workflow_progress", None)
    if wf and getattr(wf, "output", None):
        parts.append(str(wf.output).strip())

    for tc in getattr(step, "tool_calls", None) or []:
        args = getattr(tc, "args", None) or {}
        if isinstance(args, dict):
            if "exit_code" in args and args["exit_code"] is not None:
                parts.append(f"exit_code: {args['exit_code']}")
            for out_key in ("output", "combined_output", "stdout", "stderr", "summary", "result"):
                val = args.get(out_key)
                if val and isinstance(val, str) and val.strip():
                    parts.append(val.strip())
                    break

    content = (getattr(step, "content", None) or "").strip()
    if content and not parts:
        parts.append(content)

    combined = "\n".join(parts).strip()
    if len(combined) > 900:
        combined = combined[:450] + "\n...\n" + combined[-420:]
    return combined


TEXT_EXTENSIONS = {
    ".txt", ".md", ".py", ".json", ".csv", ".tsv", ".log", ".yaml", ".yml",
    ".toml", ".ini", ".cfg", ".html", ".css", ".js", ".ts", ".sql", ".sh",
    ".bat", ".ps1", ".xml", ".r",
}


def _safe_call_from_bytes(raw_bytes: bytes, mime_type: str, name: str):
    """Call ag.from_bytes safely regardless of SDK keyword signature."""
    if not hasattr(ag, "from_bytes"):
        return None
    fn = ag.from_bytes
    try:
        sig = inspect.signature(fn).parameters
        kwargs = {}
        if "mime_type" in sig:
            kwargs["mime_type"] = mime_type
        if "description" in sig:
            kwargs["description"] = name
        return fn(raw_bytes, **kwargs) if kwargs else fn(raw_bytes, mime_type)
    except Exception:
        try:
            return fn(raw_bytes, mime_type)
        except Exception:
            return None


def build_chat_prompt(outbound_msg: str, raw_attachments: list) -> tuple:
    """Save dropped/pasted files to .ag_sessions/uploads and build prompt + UI metadata."""
    if not raw_attachments or not isinstance(raw_attachments, list):
        return outbound_msg, []

    media_items = []
    ui_meta = []
    inlined_blocks = []

    for idx, item in enumerate(raw_attachments):
        if not isinstance(item, dict):
            continue
        raw_name = str(item.get("name") or f"attachment_{idx + 1}").strip()
        safe_name = re.sub(r"[^A-Za-z0-9._-]", "_", os.path.basename(raw_name)) or f"file_{idx + 1}"
        mime = str(item.get("mime_type") or "").strip().lower()
        b64_str = str(item.get("data") or "").strip()
        if not b64_str:
            continue

        if "," in b64_str and b64_str.startswith("data:"):
            header, b64_str = b64_str.split(",", 1)
            if not mime and ";" in header:
                mime = header[5:].split(";", 1)[0].strip().lower()

        if mime == "image/jpg":
            mime = "image/jpeg"
        ext = os.path.splitext(safe_name)[1].lower()
        if not mime or mime == "application/octet-stream":
            guessed, _ = mimetypes.guess_type(safe_name)
            if guessed:
                mime = guessed.lower()

        try:
            raw_bytes = base64.b64decode(b64_str)
        except Exception:
            continue

        # Save a copy to .ag_sessions/uploads so Argon can also inspect it via file/python tools
        stamp = datetime.now().strftime("%Y%m%d_%H%M%S")
        saved_path = os.path.join(UPLOADS_DIR, f"{stamp}_{uuid4().hex[:8]}_{safe_name}")
        try:
            with open(saved_path, "wb") as f:
                f.write(raw_bytes)
        except Exception:
            saved_path = None

        size_kb = round(len(raw_bytes) / 1024, 1)
        preview_data_url = None
        if mime.startswith("image/") and len(raw_bytes) <= 350 * 1024:
            preview_data_url = f"data:{mime};base64,{b64_str}"

        ui_meta.append({
            "name": raw_name,
            "mime_type": mime or "application/octet-stream",
            "size_kb": size_kb,
            "preview": preview_data_url,
            "saved_path": saved_path,
        })

        is_media = mime.startswith(("image/", "audio/", "video/")) or mime == "application/pdf"
        is_text = (ext in TEXT_EXTENSIONS) or mime.startswith("text/") or mime in (
            "application/json", "application/xml", "application/javascript", "application/x-yaml"
        )

        if is_media:
            converted = _safe_call_from_bytes(raw_bytes, mime, raw_name)
            if converted is not None:
                media_items.append(converted)
                if saved_path:
                    inlined_blocks.append(
                        f"[Attached media file '{raw_name}' ({mime}, {size_kb} KB) also saved on disk at: {saved_path}]"
                    )
            elif saved_path:
                inlined_blocks.append(
                    f"[Attached file '{raw_name}' ({mime}, {size_kb} KB) saved on disk at: {saved_path}]"
                )
        elif is_text:
            decoded_txt = raw_bytes.decode("utf-8", errors="replace")
            if len(decoded_txt) > 60000:
                decoded_txt = (
                    decoded_txt[:45000]
                    + f"\n\n... [Truncated inline preview; full file saved at {saved_path}] ...\n\n"
                    + decoded_txt[-10000:]
                )
            path_attr = f' saved_path="{saved_path}"' if saved_path else ""
            inlined_blocks.append(
                f'<attached_file name="{raw_name}" mime="{mime}"{path_attr}>\n{decoded_txt}\n</attached_file>'
            )
        else:
            # Binary data file (.parquet, .xlsx, .zip, etc.) — never UTF-8 decode binary into prompt
            inlined_blocks.append(
                f"[Attached binary file '{raw_name}' ({mime or 'binary'}, {size_kb} KB) saved on disk at: {saved_path}. Use Python or file tools to inspect it.]"
            )

    if isinstance(outbound_msg, list):
        prefix_items = [x for x in outbound_msg if not isinstance(x, str)]
        final_text = "\n\n".join(x.strip() for x in outbound_msg if isinstance(x, str) and x.strip())
    else:
        prefix_items = []
        final_text = outbound_msg.strip()

    if inlined_blocks:
        final_text = "\n\n".join(inlined_blocks) + ("\n\n" + final_text if final_text else "")
    if not final_text and media_items and not prefix_items:
        final_text = "Please inspect the attached image/file(s)."

    if prefix_items or media_items:
        items = [*prefix_items, *media_items]
        if final_text:
            items.append(final_text)
        return items, ui_meta
    return final_text, ui_meta


def reconstruct_history_from_agent(session_id: str, agent_instance=None) -> list:
    """Fallback: reconstruct UI turns from agent_instance.conversation.history when ui_history JSON is missing."""
    if not session_id or agent_instance is None or not getattr(agent_instance, "is_started", False):
        return []
    try:
        conv = agent_instance.conversation
        if conv.conversation_id != session_id:
            return []
        steps = conv.history
    except Exception:
        return []

    turns = []
    cur = None
    cur_tool_map = {}
    for step in steps:
        if getattr(step, "depth", 0) != 0 or getattr(step, "parent_trajectory_id", None):
            continue
        src = getattr(step, "source", None)
        src_val = getattr(src, "value", str(src))
        if src_val == "USER":
            content = (getattr(step, "content", None) or "").strip()
            if not content:
                continue
            if content.startswith("[AUTONOMOUS /goal AUDIT PASS") and cur is not None:
                first_line = content.splitlines()[0].strip("[]")
                cur["timeline"].append({"kind": "commentary", "text": f"🎯 {first_line}"})
                continue
            if cur is not None and (cur["answer"] or cur["thought"] or cur["tools"] or cur["timeline"]):
                turns.append(cur)
            handoff_attached = content.startswith("<handoff_context")
            if handoff_attached and "</handoff_context>" in content:
                content = content.split("</handoff_context>", 1)[1].strip()
            slash_cmd = ""
            if content.startswith("<slash_command"):
                sc_m = re.search(r'mode="([^"]+)"', content)
                if sc_m:
                    slash_cmd = sc_m.group(1)
                if "</slash_command>" in content:
                    after_sc = content.split("</slash_command>", 1)[1].strip()
                    after_sc = re.sub(
                        r"^(User Request|Goal Objective|Boost Deep-Reasoning Task|Teamwork Multi-Agent Task):\s*",
                        "",
                        after_sc,
                        flags=re.IGNORECASE,
                    ).strip()
                    content = f"{slash_cmd} {after_sc}".strip() if slash_cmd else after_sc
            cur = {
                "ts": "",
                "user": content,
                "slash_command": slash_cmd,
                "thought": "",
                "tools": [],
                "timeline": [],
                "answer": "",
                "handoff_attached": handoff_attached,
            }
            cur_tool_map = {}
        elif cur is not None:
            st_val = getattr(step, "status", None)
            st_str = str(getattr(st_val, "value", st_val or "")).lower()
            ui_status = "error" if ("error" in st_str or "cancel" in st_str) else "done"
            step_preview = extract_step_tool_preview(step) if st_str in ("done", "error", "canceled", "cancelled") else ""

            step_tcs = getattr(step, "tool_calls", None) or []

            if src_val == "MODEL":
                thinking = getattr(step, "thinking", None) or ""
                if thinking:
                    cur["thought"] = (cur["thought"] + "\n\n" + thinking).strip() if cur["thought"] else thinking
                    cur["timeline"].append({"kind": "thought", "text": thinking, "elapsed_s": None})

                content = (getattr(step, "content", None) or "").strip()
                if content and step_tcs and not getattr(step, "is_complete_response", False):
                    cur["timeline"].append({"kind": "commentary", "text": content})

            for tc in step_tcs:
                badge = format_tool_badge(tc)
                key = badge.get("id") or badge.get("step_id") or badge.get("label")
                if key in cur_tool_map:
                    existing = cur_tool_map[key]
                    existing["status"] = ui_status
                    if step_preview:
                        existing["output_preview"] = step_preview
                    if badge.get("tooltip") and not existing.get("tooltip"):
                        existing["tooltip"] = badge["tooltip"]
                else:
                    badge["status"] = ui_status
                    if step_preview:
                        badge["output_preview"] = step_preview
                    cur["tools"].append(badge)
                    cur["timeline"].append({"kind": "tool", "tool": badge})
                    if key:
                        cur_tool_map[key] = badge
                    if badge.get("step_id"):
                        cur_tool_map[badge["step_id"]] = badge

            if not step_tcs and getattr(step, "id", None) and str(step.id) in cur_tool_map and step_preview:
                cur_tool_map[str(step.id)]["output_preview"] = step_preview
                cur_tool_map[str(step.id)]["status"] = ui_status

            if src_val == "MODEL":
                content = getattr(step, "content", None) or ""
                if content and (getattr(step, "is_complete_response", False) or not step_tcs):
                    clean_ans = content.replace("<GOAL_COMPLETE>", "").strip()
                    if getattr(step, "is_complete_response", False):
                        cur["answer"] = clean_ans
                    elif clean_ans and not cur["answer"]:
                        cur["answer"] += clean_ans

    if cur is not None and (cur["answer"] or cur["thought"] or cur["tools"] or cur["timeline"]):
        turns.append(cur)
    return turns


def read_workspace_file_safe(raw_path: str) -> dict:
    """Resolve raw_path strictly inside WORKSPACE_DIR and return file text and line metadata."""
    if not raw_path or not isinstance(raw_path, str):
        return {"ok": False, "error": "Missing file path."}

    cleaned = unquote(raw_path.strip())
    if cleaned.lower().startswith("file://"):
        cleaned = re.sub(r"^file:/+", "", cleaned, flags=re.IGNORECASE)
        if sys.platform != "win32" or not re.match(r"^[A-Za-z]:", cleaned):
            cleaned = "/" + cleaned.lstrip("/")

    cleaned = cleaned.split("#", 1)[0].split("?", 1)[0].strip()
    line_suffix_match = re.match(r"^(.+?):(\d+)(?::\d+)?$", cleaned)
    if line_suffix_match and not re.match(r"^[A-Za-z]:\\?$", line_suffix_match.group(1)):
        cleaned = line_suffix_match.group(1)

    norm_slashes = cleaned.replace("\\", "/")
    if norm_slashes.startswith("/workspace/PK_MAIN/"):
        cleaned = os.path.join(WORKSPACE_DIR, norm_slashes[len("/workspace/PK_MAIN/"):])
    elif norm_slashes == "/workspace/PK_MAIN":
        cleaned = WORKSPACE_DIR

    workspace_real = os.path.realpath(WORKSPACE_DIR)
    if os.path.isabs(cleaned):
        candidate = os.path.realpath(cleaned)
    else:
        candidate = os.path.realpath(os.path.join(workspace_real, cleaned))

    def _is_inside_workspace(p: str) -> bool:
        try:
            return os.path.commonpath([workspace_real, p]) == workspace_real
        except ValueError:
            return False

    if not _is_inside_workspace(candidate):
        return {"ok": False, "error": "Access denied: path is outside WORKSPACE_DIR."}

    if not os.path.isfile(candidate):
        target_base = os.path.basename(cleaned.rstrip("/\\"))
        found_match = None
        if target_base:
            skip_dirs = {".git", "__pycache__", ".venv", "venv", "node_modules", ".ag_sessions", ".mypy_cache", ".pytest_cache"}
            for root, dirs, files in os.walk(workspace_real):
                dirs[:] = [d for d in dirs if d not in skip_dirs]
                if target_base in files:
                    possible = os.path.realpath(os.path.join(root, target_base))
                    if _is_inside_workspace(possible):
                        found_match = possible
                        break
        if found_match:
            candidate = found_match
        else:
            return {"ok": False, "error": f"File not found in workspace: {raw_path}"}

    try:
        size_bytes = os.path.getsize(candidate)
        max_bytes = 512 * 1024
        with open(candidate, "rb") as f:
            raw_bytes = f.read(max_bytes + 1)
        truncated = len(raw_bytes) > max_bytes
        if truncated:
            raw_bytes = raw_bytes[:max_bytes]
        content = raw_bytes.decode("utf-8", errors="replace")
        if truncated:
            content += "\n\n... [File truncated at 512 KB in preview] ..."
        total_lines = content.count("\n") + 1 if content else 0
        rel_path = os.path.relpath(candidate, workspace_real).replace("\\", "/")
        return {
            "ok": True,
            "path": rel_path,
            "abs_path": candidate.replace("\\", "/"),
            "filename": os.path.basename(candidate),
            "size_kb": round(size_bytes / 1024, 1),
            "content": content,
            "total_lines": total_lines,
        }
    except Exception as exc:
        return {"ok": False, "error": str(exc)}


# Standard Google Cloud / Vertex AI billed rates in USD per 1M tokens:
# (uncached_input_usd, cached_input_usd, thinking_and_output_usd)
MODEL_BILLING_RATES_USD_PER_M = {
    "gemini-4-argon": (4.00, 0.40, 20.00),
    "gemini-4-carbon": (4.00, 0.40, 20.00),
    "gemini-4-hydrogen": (1.50, 0.15, 7.50),
    "gemini-4-neon": (3.00, 0.15, 15.00),
    "gemini-3-flash-preview": (0.50, 0.05, 3.00),
}
EUR_PER_USD = 0.92


def _extract_usage_counts(usage_obj) -> dict:
    """Extract normalized token counts from a GenerateContentResponseUsageMetadata object or dict."""
    if usage_obj is None:
        return {
            "total_tokens": 0,
            "prompt_tokens": 0,
            "input_tokens": 0,
            "cached_tokens": 0,
            "thoughts_tokens": 0,
            "output_tokens": 0,
        }
    if isinstance(usage_obj, dict):
        prompt_t = int(usage_obj.get("prompt_tokens", usage_obj.get("prompt_token_count", 0)) or 0)
        cached_t = int(usage_obj.get("cached_tokens", usage_obj.get("cached_content_token_count", 0)) or 0)
        thoughts_t = int(usage_obj.get("thoughts_tokens", usage_obj.get("thoughts_token_count", 0)) or 0)
        cand_t = int(usage_obj.get("output_tokens", usage_obj.get("candidates_token_count", 0)) or 0)
        total_t = int(usage_obj.get("total_tokens", usage_obj.get("total_token_count", 0)) or 0)
    else:
        prompt_t = int(getattr(usage_obj, "prompt_token_count", 0) or 0)
        cached_t = int(getattr(usage_obj, "cached_content_token_count", 0) or 0)
        thoughts_t = int(getattr(usage_obj, "thoughts_token_count", 0) or 0)
        cand_t = int(getattr(usage_obj, "candidates_token_count", 0) or 0)
        total_t = int(getattr(usage_obj, "total_token_count", 0) or 0)

    input_t = max(0, prompt_t - cached_t)
    if cand_t <= 0 and total_t > prompt_t:
        cand_t = max(0, total_t - prompt_t - thoughts_t)
    if total_t <= 0:
        total_t = prompt_t + thoughts_t + cand_t
    return {
        "total_tokens": total_t,
        "prompt_tokens": prompt_t,
        "input_tokens": input_t,
        "cached_tokens": cached_t,
        "thoughts_tokens": thoughts_t,
        "output_tokens": cand_t,
    }


def compute_google_cloud_cost(
    model_id: str,
    input_tokens: int = 0,
    cached_tokens: int = 0,
    thoughts_tokens: int = 0,
    output_tokens: int = 0,
) -> dict:
    """Compute Google Cloud / Vertex AI billed cost breakdown in USD and EUR for token counts."""
    clean_model = normalize_model_name(model_id or DEFAULT_MODEL)
    in_rate, cache_rate, out_rate = MODEL_BILLING_RATES_USD_PER_M.get(
        clean_model, (4.00, 0.40, 20.00)
    )
    in_usd = (max(0, int(input_tokens or 0)) / 1_000_000.0) * in_rate
    cache_usd = (max(0, int(cached_tokens or 0)) / 1_000_000.0) * cache_rate
    thoughts_usd = (max(0, int(thoughts_tokens or 0)) / 1_000_000.0) * out_rate
    out_usd = (max(0, int(output_tokens or 0)) / 1_000_000.0) * out_rate
    total_usd = in_usd + cache_usd + thoughts_usd + out_usd
    total_eur = total_usd * EUR_PER_USD
    return {
        "input_cost_usd": round(in_usd, 6),
        "cached_cost_usd": round(cache_usd, 6),
        "thoughts_cost_usd": round(thoughts_usd, 6),
        "output_cost_usd": round(out_usd, 6),
        "cost_usd": round(total_usd, 6),
        "cost_eur": round(total_eur, 6),
        "rates_usd_per_1m": {
            "input": in_rate,
            "cached": cache_rate,
            "thoughts": out_rate,
            "output": out_rate,
        },
    }


def _summarize_historical_turns_billing(session_id: str | None) -> dict:
    """Sum immutable per-turn billed costs from saved UI history using each turn's actual model."""
    empty_hist = {
        "has_history": False,
        "turns_counted": 0,
        "input_cost_usd": 0.0,
        "cached_cost_usd": 0.0,
        "thoughts_cost_usd": 0.0,
        "output_cost_usd": 0.0,
        "cost_usd": 0.0,
        "cost_eur": 0.0,
        "session_tokens": {
            "total_tokens": 0,
            "prompt_tokens": 0,
            "input_tokens": 0,
            "cached_tokens": 0,
            "thoughts_tokens": 0,
            "output_tokens": 0,
            "turn_count": 0,
        },
        "last_turn": None,
    }
    if not session_id:
        return empty_hist
    history = load_ui_history(session_id)
    if not isinstance(history, list) or not history:
        return empty_hist

    in_usd = 0.0
    cache_usd = 0.0
    th_usd = 0.0
    out_usd = 0.0
    tot_usd = 0.0
    tot_eur = 0.0
    sum_total_tok = 0
    sum_prompt_tok = 0
    sum_in_tok = 0
    sum_cache_tok = 0
    sum_th_tok = 0
    sum_out_tok = 0
    sum_steps = 0
    turns_counted = 0
    last_turn_info = None

    for turn in history:
        if not isinstance(turn, dict):
            continue
        u = turn.get("usage")
        if not isinstance(u, dict) or not u:
            continue
        turn_model = normalize_model_name(
            u.get("reply_model") or u.get("model") or turn.get("model") or DEFAULT_MODEL
        )
        turn_model_label = get_model_display_name(turn_model)

        has_reply = int(u.get("reply_total_tokens", 0) or 0) > 0
        if has_reply:
            rep_in = max(0, int(u.get("reply_input_tokens", 0) or 0))
            rep_cache = max(0, int(u.get("reply_cached_tokens", 0) or 0))
            rep_th = max(0, int(u.get("reply_thoughts_tokens", 0) or 0))
            rep_out = max(0, int(u.get("reply_output_tokens", 0) or 0))
            rep_prompt = max(0, int(u.get("reply_prompt_tokens", rep_in + rep_cache) or 0))
            rep_total = max(0, int(u.get("reply_total_tokens", rep_in + rep_cache + rep_th + rep_out) or 0))
            rep_steps = max(1, int(u.get("reply_steps", 1) or 1))
        else:
            # Fallback for very old saved turns that only stored cumulative fields
            rep_in = max(0, int(u.get("turn_uncached_input_tokens", u.get("input_tokens", 0)) or 0))
            rep_cache = max(0, int(u.get("turn_cached_tokens", u.get("cached_tokens", 0)) or 0))
            rep_th = max(0, int(u.get("turn_thoughts_tokens", u.get("thoughts_tokens", 0)) or 0))
            rep_out = max(0, int(u.get("turn_output_tokens", u.get("output_tokens", 0)) or 0))
            rep_prompt = max(0, int(u.get("last_prompt_tokens", rep_in + rep_cache) or 0))
            rep_total = max(0, int(u.get("turn_total_tokens", u.get("last_turn_tokens", rep_in + rep_cache + rep_th + rep_out)) or 0))
            rep_steps = max(1, int(u.get("reply_steps", 1) or 1)) if rep_total > 0 else 0

        if rep_total <= 0 and (rep_in + rep_cache + rep_th + rep_out) <= 0:
            continue

        t_cost = compute_google_cloud_cost(
            turn_model,
            input_tokens=rep_in,
            cached_tokens=rep_cache,
            thoughts_tokens=rep_th,
            output_tokens=rep_out,
        )
        in_usd += t_cost["input_cost_usd"]
        cache_usd += t_cost["cached_cost_usd"]
        th_usd += t_cost["thoughts_cost_usd"]
        out_usd += t_cost["output_cost_usd"]
        tot_usd += t_cost["cost_usd"]
        tot_eur += t_cost["cost_eur"]

        sum_total_tok += rep_total
        sum_prompt_tok += rep_prompt
        sum_in_tok += rep_in
        sum_cache_tok += rep_cache
        sum_th_tok += rep_th
        sum_out_tok += rep_out
        sum_steps += rep_steps
        turns_counted += 1

        step_in = max(0, int(u.get("step_input_tokens", 0) or 0))
        step_cache = max(0, int(u.get("step_cached_tokens", 0) or 0))
        step_th = max(0, int(u.get("step_thoughts_tokens", 0) or 0))
        step_out = max(0, int(u.get("step_output_tokens", 0) or 0))
        step_tot = max(0, int(u.get("step_total_tokens", step_in + step_cache + step_th + step_out) or 0))
        s_cost = compute_google_cloud_cost(
            turn_model,
            input_tokens=step_in,
            cached_tokens=step_cache,
            thoughts_tokens=step_th,
            output_tokens=step_out,
        )

        last_turn_info = {
            "reply_model": turn_model,
            "reply_model_label": turn_model_label,
            "reply_steps": rep_steps,
            "reply_total_tokens": rep_total,
            "reply_prompt_tokens": rep_prompt,
            "reply_input_tokens": rep_in,
            "reply_cached_tokens": rep_cache,
            "reply_thoughts_tokens": rep_th,
            "reply_output_tokens": rep_out,
            "reply_cost": t_cost,
            "step_total_tokens": step_tot,
            "step_input_tokens": step_in,
            "step_cached_tokens": step_cache,
            "step_thoughts_tokens": step_th,
            "step_output_tokens": step_out,
            "step_cost": s_cost,
        }

    return {
        "has_history": turns_counted > 0,
        "turns_counted": turns_counted,
        "input_cost_usd": round(in_usd, 6),
        "cached_cost_usd": round(cache_usd, 6),
        "thoughts_cost_usd": round(th_usd, 6),
        "output_cost_usd": round(out_usd, 6),
        "cost_usd": round(tot_usd, 6),
        "cost_eur": round(tot_eur, 6),
        "session_tokens": {
            "total_tokens": sum_total_tok,
            "prompt_tokens": sum_prompt_tok,
            "input_tokens": sum_in_tok,
            "cached_tokens": sum_cache_tok,
            "thoughts_tokens": sum_th_tok,
            "output_tokens": sum_out_tok,
            "turn_count": sum_steps,
        },
        "last_turn": last_turn_info,
    }


def snapshot_agent_turn_start(
    agent_instance,
    model: str | None = None,
    session_id: str | None = None,
) -> None:
    """Record cumulative token counts & immutable prior billing before a user prompt starts."""
    if agent_instance is None:
        return
    turn_model = normalize_model_name(model or _resolve_agent_model(agent_instance))
    try:
        setattr(agent_instance, "_argon_model", turn_model)
        setattr(agent_instance, "_argon_turn_model", turn_model)
        setattr(agent_instance, "_argon_turn_active", True)
        setattr(agent_instance, "_argon_turn_session_id", session_id)
        setattr(agent_instance, "_argon_turn_base_billing", _summarize_historical_turns_billing(session_id))
    except Exception:
        pass
    try:
        if getattr(agent_instance, "is_started", False):
            conv = agent_instance.conversation
            counts = _extract_usage_counts(getattr(conv, "total_usage", None))
            counts["turn_count"] = int(getattr(conv, "turn_count", 0) or 0)
            setattr(agent_instance, "_argon_turn_start_usage", counts)
        else:
            setattr(
                agent_instance,
                "_argon_turn_start_usage",
                {
                    "total_tokens": 0,
                    "prompt_tokens": 0,
                    "input_tokens": 0,
                    "cached_tokens": 0,
                    "thoughts_tokens": 0,
                    "output_tokens": 0,
                    "turn_count": 0,
                },
            )
    except Exception:
        pass


def _resolve_agent_model(agent_instance, explicit_model: str | None = None) -> str:
    if explicit_model:
        return normalize_model_name(explicit_model)
    if agent_instance is not None:
        tagged = getattr(agent_instance, "_argon_model", None)
        if tagged:
            return normalize_model_name(tagged)
        cfg = getattr(agent_instance, "config", None)
        if cfg is not None:
            cfg_model = getattr(cfg, "model", None)
            if cfg_model is not None:
                m_name = getattr(cfg_model, "name", cfg_model)
                if isinstance(m_name, str) and m_name:
                    return normalize_model_name(m_name)
            cfg_models = getattr(cfg, "models", None)
            if isinstance(cfg_models, (list, tuple)) and cfg_models:
                first_m = getattr(cfg_models[0], "name", cfg_models[0])
                if isinstance(first_m, str) and first_m:
                    return normalize_model_name(first_m)
    return DEFAULT_MODEL


def get_agent_usage_summary(
    agent_instance=None,
    model: str | None = None,
    live_step: bool = False,
    session_id: str | None = None,
    finalize_turn: bool = False,
) -> dict:
    """Return live token usage, per-reply/per-action breakdown, and immutable per-turn Google Cloud billed cost."""
    active_model = _resolve_agent_model(agent_instance, model)
    model_label = next(
        (m.get("label", active_model) for m in AVAILABLE_MODELS if m.get("id") == active_model),
        active_model,
    )
    active_rates = compute_google_cloud_cost(active_model, 0, 0, 0, 0)["rates_usd_per_1m"]
    zero_cost_obj = {
        "uncached_input_tokens": 0,
        "cached_tokens": 0,
        "thoughts_tokens": 0,
        "output_tokens": 0,
        "input_cost_usd": 0.0,
        "cached_cost_usd": 0.0,
        "thoughts_cost_usd": 0.0,
        "output_cost_usd": 0.0,
        "total_cost_usd": 0.0,
        "total_cost_eur": 0.0,
        "rates_per_1m_usd": active_rates,
    }
    empty = {
        "model": active_model,
        "model_label": model_label,
        "reply_model": active_model,
        "reply_model_label": model_label,
        "live_step": bool(live_step),
        "rates_usd_per_1m": active_rates,
        "turn_count": 0,
        "compactions": 0,
        "compaction_threshold": COMPACTION_TOKENS,
        "total_tokens": 0,
        "prompt_tokens": 0,
        "input_tokens": 0,
        "cached_tokens": 0,
        "thoughts_tokens": 0,
        "output_tokens": 0,
        "last_turn_tokens": 0,
        "last_prompt_tokens": 0,
        "turn_total_tokens": 0,
        "turn_uncached_input_tokens": 0,
        "turn_cached_tokens": 0,
        "turn_thoughts_tokens": 0,
        "turn_output_tokens": 0,
        "turn_cost": dict(zero_cost_obj),
        "session_cost": dict(zero_cost_obj),
        "reply_steps": 0,
        "reply_total_tokens": 0,
        "reply_prompt_tokens": 0,
        "reply_input_tokens": 0,
        "reply_cached_tokens": 0,
        "reply_thoughts_tokens": 0,
        "reply_output_tokens": 0,
        "reply_cost_usd": 0.0,
        "reply_cost_eur": 0.0,
        "reply_input_cost_usd": 0.0,
        "reply_cached_cost_usd": 0.0,
        "reply_thoughts_cost_usd": 0.0,
        "reply_output_cost_usd": 0.0,
        "step_total_tokens": 0,
        "step_input_tokens": 0,
        "step_cached_tokens": 0,
        "step_thoughts_tokens": 0,
        "step_output_tokens": 0,
        "step_cost_usd": 0.0,
        "step_cost_eur": 0.0,
        "session_cost_usd": 0.0,
        "session_cost_eur": 0.0,
        "session_input_cost_usd": 0.0,
        "session_cached_cost_usd": 0.0,
        "session_thoughts_cost_usd": 0.0,
        "session_output_cost_usd": 0.0,
    }

    effective_session_id = session_id or (
        getattr(agent_instance, "_argon_turn_session_id", None) if agent_instance is not None else None
    )
    turn_active = bool(
        agent_instance is not None and getattr(agent_instance, "_argon_turn_active", False)
    )
    is_live_or_finalizing = bool(live_step or finalize_turn or turn_active)

    try:
        agent_started = bool(agent_instance is not None and getattr(agent_instance, "is_started", False))
        conv = agent_instance.conversation if agent_started else None
        tot = _extract_usage_counts(getattr(conv, "total_usage", None)) if conv is not None else _extract_usage_counts(None)
        last = _extract_usage_counts(getattr(conv, "last_turn_usage", None)) if conv is not None else _extract_usage_counts(None)
        turn_count = int(getattr(conv, "turn_count", 0) or 0) if conv is not None else 0
        compactions = len(getattr(conv, "compaction_indices", []) or []) if conv is not None else 0

        if is_live_or_finalizing and agent_started:
            reply_model = normalize_model_name(
                getattr(agent_instance, "_argon_turn_model", None) or active_model
            )
            reply_model_label = get_model_display_name(reply_model)

            start_snap = getattr(agent_instance, "_argon_turn_start_usage", None)
            if isinstance(start_snap, dict):
                reply_total = max(0, tot["total_tokens"] - int(start_snap.get("total_tokens", 0) or 0))
                reply_prompt = max(0, tot["prompt_tokens"] - int(start_snap.get("prompt_tokens", 0) or 0))
                reply_input = max(0, tot["input_tokens"] - int(start_snap.get("input_tokens", 0) or 0))
                reply_cached = max(0, tot["cached_tokens"] - int(start_snap.get("cached_tokens", 0) or 0))
                reply_thoughts = max(0, tot["thoughts_tokens"] - int(start_snap.get("thoughts_tokens", 0) or 0))
                reply_output = max(0, tot["output_tokens"] - int(start_snap.get("output_tokens", 0) or 0))
                reply_steps = max(0, turn_count - int(start_snap.get("turn_count", 0) or 0))
                if reply_total == 0 and last["total_tokens"] > 0 and turn_count > int(start_snap.get("turn_count", 0) or 0):
                    reply_total = last["total_tokens"]
                    reply_prompt = last["prompt_tokens"]
                    reply_input = last["input_tokens"]
                    reply_cached = last["cached_tokens"]
                    reply_thoughts = last["thoughts_tokens"]
                    reply_output = last["output_tokens"]
                    reply_steps = max(1, reply_steps)
            else:
                reply_total = last["total_tokens"]
                reply_prompt = last["prompt_tokens"]
                reply_input = last["input_tokens"]
                reply_cached = last["cached_tokens"]
                reply_thoughts = last["thoughts_tokens"]
                reply_output = last["output_tokens"]
                reply_steps = 1 if reply_total > 0 else 0

            reply_cost = compute_google_cloud_cost(
                reply_model,
                input_tokens=reply_input,
                cached_tokens=reply_cached,
                thoughts_tokens=reply_thoughts,
                output_tokens=reply_output,
            )
            step_cost = compute_google_cloud_cost(
                reply_model,
                input_tokens=last["input_tokens"],
                cached_tokens=last["cached_tokens"],
                thoughts_tokens=last["thoughts_tokens"],
                output_tokens=last["output_tokens"],
            )
            step_tot = last["total_tokens"]
            step_in = last["input_tokens"]
            step_cache = last["cached_tokens"]
            step_th = last["thoughts_tokens"]
            step_out = last["output_tokens"]

            base_billing = getattr(agent_instance, "_argon_turn_base_billing", None)
            if not isinstance(base_billing, dict):
                base_billing = _summarize_historical_turns_billing(effective_session_id)

            if base_billing.get("has_history"):
                session_cost = {
                    "input_cost_usd": round(base_billing["input_cost_usd"] + reply_cost["input_cost_usd"], 6),
                    "cached_cost_usd": round(base_billing["cached_cost_usd"] + reply_cost["cached_cost_usd"], 6),
                    "thoughts_cost_usd": round(base_billing["thoughts_cost_usd"] + reply_cost["thoughts_cost_usd"], 6),
                    "output_cost_usd": round(base_billing["output_cost_usd"] + reply_cost["output_cost_usd"], 6),
                    "cost_usd": round(base_billing["cost_usd"] + reply_cost["cost_usd"], 6),
                    "cost_eur": round(base_billing["cost_eur"] + reply_cost["cost_eur"], 6),
                    "rates_usd_per_1m": active_rates,
                }
            elif reply_total >= tot["total_tokens"]:
                session_cost = {
                    "input_cost_usd": reply_cost["input_cost_usd"],
                    "cached_cost_usd": reply_cost["cached_cost_usd"],
                    "thoughts_cost_usd": reply_cost["thoughts_cost_usd"],
                    "output_cost_usd": reply_cost["output_cost_usd"],
                    "cost_usd": reply_cost["cost_usd"],
                    "cost_eur": reply_cost["cost_eur"],
                    "rates_usd_per_1m": active_rates,
                }
            else:
                prior_model = normalize_model_name(
                    getattr(agent_instance, "_argon_last_billed_model", None) or reply_model
                )
                prior_in = max(0, tot["input_tokens"] - reply_input)
                prior_cache = max(0, tot["cached_tokens"] - reply_cached)
                prior_th = max(0, tot["thoughts_tokens"] - reply_thoughts)
                prior_out = max(0, tot["output_tokens"] - reply_output)
                prior_cost = compute_google_cloud_cost(
                    prior_model,
                    input_tokens=prior_in,
                    cached_tokens=prior_cache,
                    thoughts_tokens=prior_th,
                    output_tokens=prior_out,
                )
                session_cost = {
                    "input_cost_usd": round(prior_cost["input_cost_usd"] + reply_cost["input_cost_usd"], 6),
                    "cached_cost_usd": round(prior_cost["cached_cost_usd"] + reply_cost["cached_cost_usd"], 6),
                    "thoughts_cost_usd": round(prior_cost["thoughts_cost_usd"] + reply_cost["thoughts_cost_usd"], 6),
                    "output_cost_usd": round(prior_cost["output_cost_usd"] + reply_cost["output_cost_usd"], 6),
                    "cost_usd": round(prior_cost["cost_usd"] + reply_cost["cost_usd"], 6),
                    "cost_eur": round(prior_cost["cost_eur"] + reply_cost["cost_eur"], 6),
                    "rates_usd_per_1m": active_rates,
                }

            try:
                setattr(agent_instance, "_argon_last_billed_model", reply_model)
                if finalize_turn:
                    setattr(agent_instance, "_argon_turn_active", False)
            except Exception:
                pass
        else:
            if finalize_turn and agent_instance is not None:
                try:
                    setattr(agent_instance, "_argon_turn_active", False)
                except Exception:
                    pass

            hist = _summarize_historical_turns_billing(effective_session_id)
            if hist["has_history"] and hist["last_turn"]:
                lt = hist["last_turn"]
                reply_model = lt["reply_model"]
                reply_model_label = lt["reply_model_label"]
                reply_steps = lt["reply_steps"]
                reply_total = lt["reply_total_tokens"]
                reply_prompt = lt["reply_prompt_tokens"]
                reply_input = lt["reply_input_tokens"]
                reply_cached = lt["reply_cached_tokens"]
                reply_thoughts = lt["reply_thoughts_tokens"]
                reply_output = lt["reply_output_tokens"]
                reply_cost = lt["reply_cost"]
                step_tot = lt["step_total_tokens"]
                step_in = lt["step_input_tokens"]
                step_cache = lt["step_cached_tokens"]
                step_th = lt["step_thoughts_tokens"]
                step_out = lt["step_output_tokens"]
                step_cost = lt["step_cost"]
                session_cost = {
                    "input_cost_usd": hist["input_cost_usd"],
                    "cached_cost_usd": hist["cached_cost_usd"],
                    "thoughts_cost_usd": hist["thoughts_cost_usd"],
                    "output_cost_usd": hist["output_cost_usd"],
                    "cost_usd": hist["cost_usd"],
                    "cost_eur": hist["cost_eur"],
                    "rates_usd_per_1m": active_rates,
                }
                if tot["total_tokens"] <= 0:
                    st = hist["session_tokens"]
                    tot = {
                        "total_tokens": st["total_tokens"],
                        "prompt_tokens": st["prompt_tokens"],
                        "input_tokens": st["input_tokens"],
                        "cached_tokens": st["cached_tokens"],
                        "thoughts_tokens": st["thoughts_tokens"],
                        "output_tokens": st["output_tokens"],
                    }
                    if turn_count <= 0:
                        turn_count = st["turn_count"]
            elif agent_started and tot["total_tokens"] > 0:
                billed_model = normalize_model_name(
                    getattr(agent_instance, "_argon_last_billed_model", None) or _resolve_agent_model(agent_instance)
                )
                reply_model = billed_model
                reply_model_label = get_model_display_name(billed_model)
                reply_total = last["total_tokens"]
                reply_prompt = last["prompt_tokens"]
                reply_input = last["input_tokens"]
                reply_cached = last["cached_tokens"]
                reply_thoughts = last["thoughts_tokens"]
                reply_output = last["output_tokens"]
                reply_steps = 1 if reply_total > 0 else 0
                reply_cost = compute_google_cloud_cost(
                    billed_model,
                    input_tokens=reply_input,
                    cached_tokens=reply_cached,
                    thoughts_tokens=reply_thoughts,
                    output_tokens=reply_output,
                )
                step_tot = last["total_tokens"]
                step_in = last["input_tokens"]
                step_cache = last["cached_tokens"]
                step_th = last["thoughts_tokens"]
                step_out = last["output_tokens"]
                step_cost = reply_cost
                raw_sess = compute_google_cloud_cost(
                    billed_model,
                    input_tokens=tot["input_tokens"],
                    cached_tokens=tot["cached_tokens"],
                    thoughts_tokens=tot["thoughts_tokens"],
                    output_tokens=tot["output_tokens"],
                )
                session_cost = {
                    **raw_sess,
                    "rates_usd_per_1m": active_rates,
                }
            else:
                return empty

        turn_cost_obj = {
            "uncached_input_tokens": reply_input,
            "cached_tokens": reply_cached,
            "thoughts_tokens": reply_thoughts,
            "output_tokens": reply_output,
            "input_cost_usd": reply_cost["input_cost_usd"],
            "cached_cost_usd": reply_cost["cached_cost_usd"],
            "thoughts_cost_usd": reply_cost["thoughts_cost_usd"],
            "output_cost_usd": reply_cost["output_cost_usd"],
            "total_cost_usd": reply_cost["cost_usd"],
            "total_cost_eur": reply_cost["cost_eur"],
            "rates_per_1m_usd": reply_cost["rates_usd_per_1m"],
        }
        session_cost_obj = {
            "uncached_input_tokens": tot["input_tokens"],
            "cached_tokens": tot["cached_tokens"],
            "thoughts_tokens": tot["thoughts_tokens"],
            "output_tokens": tot["output_tokens"],
            "input_cost_usd": session_cost["input_cost_usd"],
            "cached_cost_usd": session_cost["cached_cost_usd"],
            "thoughts_cost_usd": session_cost["thoughts_cost_usd"],
            "output_cost_usd": session_cost["output_cost_usd"],
            "total_cost_usd": session_cost["cost_usd"],
            "total_cost_eur": session_cost["cost_eur"],
            "rates_per_1m_usd": active_rates,
        }

        return {
            "model": active_model,
            "model_label": model_label,
            "reply_model": reply_model,
            "reply_model_label": reply_model_label,
            "live_step": bool(live_step),
            "rates_usd_per_1m": active_rates,
            "turn_count": turn_count,
            "compactions": compactions,
            "compaction_threshold": COMPACTION_TOKENS,
            "total_tokens": tot["total_tokens"],
            "prompt_tokens": tot["prompt_tokens"],
            "input_tokens": tot["input_tokens"],
            "cached_tokens": tot["cached_tokens"],
            "thoughts_tokens": tot["thoughts_tokens"],
            "output_tokens": tot["output_tokens"],
            "last_turn_tokens": reply_total or last["total_tokens"],
            "last_prompt_tokens": reply_prompt or last["prompt_tokens"],
            "turn_total_tokens": reply_total,
            "turn_uncached_input_tokens": reply_input,
            "turn_cached_tokens": reply_cached,
            "turn_thoughts_tokens": reply_thoughts,
            "turn_output_tokens": reply_output,
            "turn_cost": turn_cost_obj,
            "session_cost": session_cost_obj,
            "reply_steps": reply_steps,
            "reply_total_tokens": reply_total,
            "reply_prompt_tokens": reply_prompt,
            "reply_input_tokens": reply_input,
            "reply_cached_tokens": reply_cached,
            "reply_thoughts_tokens": reply_thoughts,
            "reply_output_tokens": reply_output,
            "reply_cost_usd": reply_cost["cost_usd"],
            "reply_cost_eur": reply_cost["cost_eur"],
            "reply_input_cost_usd": reply_cost["input_cost_usd"],
            "reply_cached_cost_usd": reply_cost["cached_cost_usd"],
            "reply_thoughts_cost_usd": reply_cost["thoughts_cost_usd"],
            "reply_output_cost_usd": reply_cost["output_cost_usd"],
            "step_total_tokens": step_tot,
            "step_input_tokens": step_in,
            "step_cached_tokens": step_cache,
            "step_thoughts_tokens": step_th,
            "step_output_tokens": step_out,
            "step_cost_usd": step_cost["cost_usd"],
            "step_cost_eur": step_cost["cost_eur"],
            "session_cost_usd": session_cost["cost_usd"],
            "session_cost_eur": session_cost["cost_eur"],
            "session_input_cost_usd": session_cost["input_cost_usd"],
            "session_cached_cost_usd": session_cost["cached_cost_usd"],
            "session_thoughts_cost_usd": session_cost["thoughts_cost_usd"],
            "session_output_cost_usd": session_cost["output_cost_usd"],
        }
    except Exception:
        return empty


def build_system_instructions():
    if not supports_templated_instructions():
        return None

    cfg_sections = load_argon_config().get("system_instruction_sections")
    sections = []
    if isinstance(cfg_sections, list):
        for s in cfg_sections:
            if isinstance(s, dict) and s.get("title") and s.get("content"):
                sections.append(
                    ag_types.SystemInstructionSection(
                        title=str(s["title"]),
                        content=str(s["content"]),
                    )
                )
    if not sections:
        sections = [
            ag_types.SystemInstructionSection(
                title="quantitative_invariants",
                content=(
                    "- NEVER introduce look-ahead bias or same-candle calculation leakage.\n"
                    "- Enforce strict chronological and daily/session data isolation.\n"
                    "- NEVER read transcript.jsonl or any .system_generated file to recover context. "
                    "- If context is unclear, ask the user directly.\n"
                    "- Prioritize current file state on disk over anything in memory or notes.\n"
                    "- Make surgical edits using file tools rather than rewriting untouched functions."
                ),
            )
        ]

    return ag_types.TemplatedSystemInstructions(sections=sections)


def build_subagents():
    """Build native Antigravity SubagentConfig definitions for /boost and /teamwork-preview."""
    if ag_types is None or not hasattr(ag_types, "SubagentConfig"):
        return []
    try:
        has_caps = hasattr(ag_types, "SubagentCapabilities") and hasattr(ag_types, "AgentBehavior")
        has_tools = hasattr(ag_types, "BuiltinTools")

        ro_caps = None
        coder_caps = None
        auditor_caps = None
        if has_caps:
            ro_disabled = []
            auditor_disabled = []
            if has_tools:
                for t_attr in ("CREATE_FILE", "EDIT_FILE", "RUN_COMMAND"):
                    if hasattr(ag_types.BuiltinTools, t_attr):
                        ro_disabled.append(getattr(ag_types.BuiltinTools, t_attr))
                for t_attr in ("CREATE_FILE", "EDIT_FILE"):
                    if hasattr(ag_types.BuiltinTools, t_attr):
                        auditor_disabled.append(getattr(ag_types.BuiltinTools, t_attr))
            ro_caps = ag_types.SubagentCapabilities(
                agent_behavior=ag_types.AgentBehavior.AUTONOMOUS,
                disabled_tools=ro_disabled,
            )
            coder_caps = ag_types.SubagentCapabilities(
                agent_behavior=ag_types.AgentBehavior.AUTONOMOUS,
            )
            auditor_caps = ag_types.SubagentCapabilities(
                agent_behavior=ag_types.AgentBehavior.AUTONOMOUS,
                disabled_tools=auditor_disabled,
            )

        return [
            ag_types.SubagentConfig(
                name="deep_investigator",
                description=(
                    "Read-only root-cause debugger, call-graph tracer, and quantitative look-ahead bias auditor. "
                    "Never modifies files or runs destructive commands."
                ),
                system_instructions=(
                    "You are deep_investigator, a specialized read-only quantitative root-cause analyst in PK_MAIN.\n"
                    "- Inspect files, trace data flow and call graphs, and check for look-ahead bias, same-candle leakage, "
                    "and session/daily boundary bugs.\n"
                    "- NEVER create, edit, or delete files.\n"
                    "- Return a concise, evidence-backed report citing exact file paths, line numbers, and root causes."
                ),
                capabilities=ro_caps,
            ),
            ag_types.SubagentConfig(
                name="deep_coder",
                description=(
                    "Surgical implementation specialist that applies minimal patches to assigned files and runs "
                    "targeted local verification tests."
                ),
                system_instructions=(
                    "You are deep_coder, a surgical implementation specialist in PK_MAIN.\n"
                    "- Modify ONLY the files assigned in your task prompt using surgical file replacement tools.\n"
                    "- Enforce strict chronological and session/daily data isolation with zero look-ahead bias.\n"
                    "- Run `python -m py_compile` or targeted verification tests on modified files and report exact outputs."
                ),
                capabilities=coder_caps,
            ),
            ag_types.SubagentConfig(
                name="swarm_synthesizer",
                description=(
                    "Read-only architectural synthesizer and cross-module contract analyst that reconciles findings "
                    "from multiple parallel investigators into a unified execution blueprint."
                ),
                system_instructions=(
                    "You are swarm_synthesizer, a read-only architectural synthesizer in PK_MAIN.\n"
                    "- Cross-reference findings across modules, verify interface contracts, and identify edge-case conflicts.\n"
                    "- NEVER create, edit, or delete files.\n"
                    "- Produce a clear, conflict-free synthesis with exact file and line citations."
                ),
                capabilities=ro_caps,
            ),
            ag_types.SubagentConfig(
                name="quant_auditor",
                description=(
                    "Independent critic and quantitative verifier that inspects diffs, runs verification tests, "
                    "and audits chronological/session isolation invariants before sign-off."
                ),
                system_instructions=(
                    "You are quant_auditor, an independent quantitative critic and verification auditor in PK_MAIN.\n"
                    "- Inspect modified files and diffs, run compilation (`python -m py_compile`) and verification tests, "
                    "and audit for look-ahead bias, same-candle leakage, and edge-case regressions.\n"
                    "- Do NOT edit production code yourself; return a structured PASS/FAIL audit report with exact line citations."
                ),
                capabilities=auditor_caps,
            ),
        ]
    except Exception:
        return []


def build_config(session_id=None, thinking=DEFAULT_THINKING_LEVEL, compaction_tokens=COMPACTION_TOKENS, model=DEFAULT_MODEL):
    sig = inspect.signature(LocalAgentConfig).parameters
    cap_sig = inspect.signature(CapabilitiesConfig).parameters

    cap_kwargs = {"enable_subagents": True}
    if "max_subagent_depth" in cap_sig:
        cap_kwargs["max_subagent_depth"] = MAX_SUBAGENT_DEPTH
    if "tool_output_truncation_config" in cap_sig and ag_types is not None and hasattr(ag_types, "ToolOutputTruncationConfig"):
        try:
            cap_kwargs["tool_output_truncation_config"] = ag_types.ToolOutputTruncationConfig(
                max_tokens=MAX_TOOL_OUTPUT_TOKENS
            )
        except Exception:
            pass
    if "compaction_threshold" in cap_sig and not hasattr(ag, "CompactionConfig"):
        cap_kwargs["compaction_threshold"] = compaction_tokens

    clean_model = normalize_model_name(model)
    clean_thinking = normalize_thinking_for_model(thinking, clean_model)
    project, location = get_cloud_settings()
    cfg = load_argon_config()
    use_vertex = (cfg.get("vertex") is not False) and VERTEX
    api_key = os.environ.get("GEMINI_API_KEY") or cfg.get("api_key") or API_KEY

    kwargs = dict(
        model=clean_model,
        vertex=use_vertex,
        project=project if use_vertex else None,
        location=location if use_vertex else None,
        api_key=api_key if not use_vertex else None,
        capabilities=CapabilitiesConfig(**cap_kwargs),
        policies=[*policy.workspace_only([WORKSPACE_DIR]), policy.allow_all()],
        save_dir=SESSIONS_DIR,
        conversation_id=session_id,
    )

    if "thinking_level" in sig:
        kwargs["thinking_level"] = clean_thinking
    elif all(hasattr(ag, attr) for attr in ("VertexEndpoint", "GeminiModelOptions", "ThinkingLevel", "ModelTarget", "ModelType")):
        try:
            lvl_map = {
                "minimal": getattr(ag.ThinkingLevel, "MINIMAL", ag.ThinkingLevel.LOW),
                "low": ag.ThinkingLevel.LOW,
                "medium": ag.ThinkingLevel.MEDIUM,
                "high": ag.ThinkingLevel.HIGH,
                "extra_high": getattr(ag.ThinkingLevel, "EXTRA_HIGH", ag.ThinkingLevel.HIGH),
            }
            t_level = lvl_map.get(clean_thinking, ag.ThinkingLevel.HIGH)
            if not use_vertex and api_key and hasattr(ag, "GeminiAPIEndpoint"):
                endpoint = ag.GeminiAPIEndpoint(
                    api_key=api_key,
                    options=ag.GeminiModelOptions(thinking_level=t_level),
                )
            else:
                endpoint = ag.VertexEndpoint(
                    project=project,
                    location=location,
                    options=ag.GeminiModelOptions(thinking_level=t_level),
                )
            text_types = [ag.ModelType.TEXT]
            primary_target = ag.ModelTarget(
                name=clean_model,
                types=text_types,
                endpoint=endpoint,
            )
            if "models" in sig:
                ordered_ids = [clean_model] + [
                    m["id"] for m in AVAILABLE_MODELS if m["id"] != clean_model
                ]
                kwargs["models"] = [
                    primary_target
                    if mid == clean_model
                    else ag.ModelTarget(name=mid, types=text_types, endpoint=endpoint)
                    for mid in ordered_ids
                ]
                kwargs["model"] = None
            else:
                kwargs["model"] = primary_target
        except Exception:
            kwargs["model"] = clean_model

    if "workspaces" in sig:
        kwargs["workspaces"] = [WORKSPACE_DIR]

    if "skills_paths" in sig:
        kwargs["skills_paths"] = [os.path.join(WORKSPACE_DIR, ".agents", "skills")]

    if "retry_config" in sig and hasattr(ag, "RetryConfig"):
        try:
            kwargs["retry_config"] = ag.RetryConfig(
                api_retry=ag.ModelAPIRetryConfig(max_retries=MAX_API_RETRIES),
                model_output_retry=ag.ModelOutputRetryConfig(max_retries=MAX_OUTPUT_RETRIES),
            )
        except Exception:
            pass

    if "compaction_config" in sig and hasattr(ag, "CompactionConfig"):
        kwargs["compaction_config"] = ag.CompactionConfig(token_threshold=compaction_tokens)

    if "system_instructions" in sig:
        sys_inst = build_system_instructions()
        if sys_inst is not None:
            kwargs["system_instructions"] = sys_inst

    if "subagents" in sig:
        subagent_list = build_subagents()
        if subagent_list:
            kwargs["subagents"] = subagent_list

    return LocalAgentConfig(**kwargs)


_GENAI_CLIENT = None


def _get_genai_client():
    global _GENAI_CLIENT
    if _GENAI_CLIENT is not None:
        return _GENAI_CLIENT
    import warnings
    warnings.filterwarnings("ignore", message=".*end user credentials.*")
    from google import genai

    config = load_argon_config()
    vertex = config.get("vertex") is not False
    project, location = get_cloud_settings()
    api_key = os.environ.get("GEMINI_API_KEY") or config.get("api_key")

    if api_key and not vertex:
        _GENAI_CLIENT = genai.Client(api_key=api_key)
    else:
        _GENAI_CLIENT = genai.Client(vertexai=True, project=project, location=location)
    return _GENAI_CLIENT


def transcribe_audio_flow(
    audio_b64: str,
    mime_type: str = "audio/webm",
    context_hint: str = "",
) -> dict:
    """Wispr Flow-style AI voice dictation transcription with workspace vocabulary hints."""
    t0 = time.time()
    try:
        if not audio_b64 or not isinstance(audio_b64, str):
            return {"ok": True, "text": "", "elapsed_ms": 0}
        raw_b64 = audio_b64.strip()
        if "," in raw_b64 and raw_b64.startswith("data:"):
            raw_b64 = raw_b64.split(",", 1)[1]
        audio_bytes = base64.b64decode(raw_b64)
        if len(audio_bytes) < 200:
            return {"ok": True, "text": "", "elapsed_ms": 0}

        clean_mime = (mime_type or "audio/webm").split(";")[0].strip().lower()
        if clean_mime == "video/webm":
            clean_mime = "audio/webm"
        elif clean_mime == "video/mp4":
            clean_mime = "audio/mp4"
        if not clean_mime.startswith("audio/"):
            clean_mime = "audio/webm"

        vocab_files = []
        try:
            for entry in os.listdir(WORKSPACE_DIR):
                if not entry.startswith(".") and entry != "__pycache__":
                    vocab_files.append(entry)
                    if len(vocab_files) >= 20:
                        break
        except Exception:
            pass

        vocab_line = f" Files: {', '.join(vocab_files)}." if vocab_files else ""
        ctx_snippet = (context_hint or "").strip()[-160:]
        ctx_line = f" Prior text (do not repeat): {ctx_snippet!r}." if ctx_snippet else ""

        instruction = (
            "Transcribe ONLY what the speaker says in the original language, fixing punctuation, "
            "removing fillers (uhm/ehm), and formatting code filenames/commands cleanly. "
            "If only silence/noise, output <EMPTY>. Output ONLY the text."
            f"{vocab_line}{ctx_line}"
        )

        from google.genai import types

        client = _get_genai_client()
        resp = client.models.generate_content(
            model=os.environ.get("ARGON_TRANSCRIPTION_MODEL", DEFAULT_MODEL),
            contents=[
                types.Part.from_bytes(data=audio_bytes, mime_type=clean_mime),
                instruction,
            ],
            config=types.GenerateContentConfig(
                thinking_config=types.ThinkingConfig(thinking_level="low"),
                max_output_tokens=512,
            ),
        )
        raw_text = (resp.text or "").strip()
        if not raw_text or raw_text == "<EMPTY>" or raw_text.upper() == "<EMPTY>":
            clean_text = ""
        else:
            clean_text = raw_text.replace("<EMPTY>", "").strip()
        return {
            "ok": True,
            "text": clean_text,
            "elapsed_ms": int((time.time() - t0) * 1000),
        }
    except Exception as e:
        return {
            "ok": False,
            "text": "",
            "error": str(e),
            "elapsed_ms": int((time.time() - t0) * 1000),
        }
