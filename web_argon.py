import os
import sys
import time
import json
import inspect
import asyncio
import webbrowser
from urllib.parse import parse_qs, unquote, urlsplit
from google.antigravity import Agent

ARGON_DIR = os.path.dirname(os.path.abspath(__file__))
if ARGON_DIR not in sys.path:
    sys.path.insert(0, ARGON_DIR)

from argon_preview import preview_file, send_preview, workspace_videos

from argon_core import (
    WORKSPACE_DIR,
    HOST,
    PORT,
    UI_MODE,
    OPEN_BROWSER,
    MAX_GOAL_AUDITS,
    DEFAULT_MODEL,
    AVAILABLE_MODELS,
    DEFAULT_THINKING_LEVEL,
    AVAILABLE_THINKING_LEVELS,
    normalize_model_name,
    get_model_display_name,
    normalize_thinking_level,
    get_allowed_thinking_levels,
    normalize_thinking_for_model,
    ensure_port_available,
    save_session_label,
    load_ui_history,
    append_ui_turn,
    find_handoff_path,
    read_handoff,
    _normalize_session_filename,
    list_sessions,
    delete_session,
    get_latest_session,
    format_tool_badge,
    discover_skills,
    parse_slash_command,
    extract_step_tool_preview,
    build_chat_prompt,
    reconstruct_history_from_agent,
    read_workspace_file_safe,
    snapshot_agent_turn_start,
    get_agent_usage_summary,
    build_config,
    transcribe_audio_flow,
    get_cloud_settings,
)

UI_DIST_DIR = os.path.join(ARGON_DIR, "frontend_dist")
UI_DIST_HTML_FILE = os.path.join(UI_DIST_DIR, "index.html")
UI_CLASSIC_HTML_FILE = os.path.join(ARGON_DIR, "argon_ui.html")
UI_CLASSIC_JS_FILE = os.path.join(ARGON_DIR, "argon_ui.js")
UI_HTML_FILE = (
    UI_CLASSIC_HTML_FILE
    if (UI_MODE == "classic" or not os.path.isfile(UI_DIST_HTML_FILE))
    else UI_DIST_HTML_FILE
)
UI_ASSETS_DIR = os.path.join(UI_DIST_DIR, "assets")

agent_instance = None
current_session_id = None
current_thinking_level = DEFAULT_THINKING_LEVEL
current_model = DEFAULT_MODEL
new_session_started_at = 0.0
current_chat_task = None
current_response = None
chat_in_progress = False
agent_operation = asyncio.Lock()
stop_operation = asyncio.Lock()
MAX_REQUEST_BYTES = 64 * 1024 * 1024
ASSET_TYPES = {
    ".js": "application/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".woff2": "font/woff2",
    ".woff": "font/woff",
    ".ttf": "font/ttf",
    ".svg": "image/svg+xml",
    ".png": "image/png",
    ".ico": "image/x-icon",
}


async def init_agent(session_id=None, force_new=False, thinking=None, model=None):
    global agent_instance, current_session_id, new_session_started_at, current_thinking_level, current_model
    await stop_active_generation()

    target_model = current_model if model is None else normalize_model_name(model)
    target_thinking = current_thinking_level if thinking is None else thinking
    target_thinking = normalize_thinking_for_model(target_thinking, target_model)
    target_session = None if force_new else session_id or get_latest_session()
    started_at = time.time() - 0.5 if target_session is None else 0.0

    config = build_config(
        session_id=target_session,
        thinking=target_thinking,
        model=target_model,
    )
    old_agent = agent_instance
    replacement = Agent(config)
    await replacement.__aenter__()
    if old_agent is not None:
        try:
            await old_agent.__aexit__(None, None, None)
        except Exception as exc:
            print(f"Agent shutdown error: {exc}")
    agent_instance = replacement
    try:
        setattr(agent_instance, "_argon_model", target_model)
    except Exception:
        pass
    current_session_id = target_session
    new_session_started_at = started_at
    current_model = target_model
    current_thinking_level = target_thinking
    if getattr(agent_instance, "conversation_id", None):
        current_session_id = _normalize_session_filename(str(agent_instance.conversation_id)) or str(agent_instance.conversation_id)
    return current_session_id


async def stop_active_generation():
    """Cancel any in-flight chat generation task and close response streams."""
    async with stop_operation:
        await _stop_active_generation()


async def _stop_active_generation():
    global current_chat_task, current_response
    task = current_chat_task
    if task is None or task.done():
        return
    response = current_response
    if response is not None:
        for method_name in ("cancel", "aclose", "close"):
            fn = getattr(response, method_name, None)
            if callable(fn):
                try:
                    res = fn()
                    if inspect.isawaitable(res):
                        await res
                except Exception:
                    pass
                break

    if agent_instance is not None and getattr(agent_instance, "is_started", False):
        try:
            await agent_instance.conversation.cancel()
        except Exception:
            pass

    if not task.done():
        task.cancel()
        try:
            await task
        except (asyncio.CancelledError, Exception):
            pass


async def send_static_file(writer: asyncio.StreamWriter, file_path: str, content_type: str):
    """Read a frontend asset from disk dynamically on each request so browser refreshes pick up live UI edits."""
    try:
        with open(file_path, "rb") as f:
            payload = f.read()
        status = "200 OK"
    except FileNotFoundError:
        payload = b"File not found"
        status = "404 Not Found"
    except OSError:
        payload = b"Could not load file"
        status = "500 Internal Server Error"
    headers = (
        f"HTTP/1.1 {status}\r\n"
        f"Content-Type: {content_type}\r\n"
        "X-Content-Type-Options: nosniff\r\n"
        "Cache-Control: no-store, no-cache, must-revalidate, max-age=0\r\n"
        f"Content-Length: {len(payload)}\r\n"
        "Connection: close\r\n\r\n"
    ).encode("utf-8")
    writer.write(headers + payload)
    await writer.drain()


async def send_json(writer: asyncio.StreamWriter, data: dict, status="200 OK"):
    payload = json.dumps(data).encode("utf-8")
    headers = (
        f"HTTP/1.1 {status}\r\n"
        "Content-Type: application/json; charset=utf-8\r\n"
        f"Content-Length: {len(payload)}\r\n"
        "Connection: close\r\n\r\n"
    ).encode("utf-8")
    writer.write(headers + payload)
    await writer.drain()


async def handle_http(reader: asyncio.StreamReader, writer: asyncio.StreamWriter):
    global current_chat_task, current_response, current_session_id, chat_in_progress
    generation_task = None
    owns_agent_operation = False
    owns_chat_flag = False
    try:
        try:
            header_bytes = await asyncio.wait_for(reader.readuntil(b"\r\n\r\n"), timeout=10)
        except (asyncio.IncompleteReadError, ConnectionResetError, BrokenPipeError):
            # Browser closed connection before sending headers (keepalive probe, preflight, etc.)
            try:
                writer.close()
            except Exception:
                pass
            return
        header_text = header_bytes.decode("utf-8", errors="replace")
        lines = header_text.split("\r\n")
        try:
            method, raw_path, _ = lines[0].split(" ", 2)
        except ValueError:
            try:
                writer.close()
            except Exception:
                pass
            return
        path, _, query_str = raw_path.partition("?")

        headers = {}
        for line in lines[1:]:
            name, sep, value = line.partition(":")
            if sep:
                headers.setdefault(name.lower(), []).append(value.strip())

        hosts = headers.get("host", [])
        origins = headers.get("origin", [])
        allowed_hosts = {"localhost", "127.0.0.1"}
        try:
            request_host = urlsplit("//" + hosts[0]) if len(hosts) == 1 else None
            valid_host = request_host and request_host.hostname in allowed_hosts and (
                hosts[0] in allowed_hosts or hosts[0] == f"{request_host.hostname}:{request_host.port}"
            )
        except ValueError:
            valid_host = False
        if not valid_host or (origins and origins != [f"http://{hosts[0]}"]) or (
            "cross-site" in headers.get("sec-fetch-site", [])
        ):
            await send_json(writer, {"error": "Richiesta locale non autorizzata."}, "403 Forbidden")
            return

        lengths = headers.get("content-length", ["0"])
        if (len(lengths) != 1 or len(lengths[0]) > 10 or not lengths[0].isdigit()
                or "transfer-encoding" in headers):
            await send_json(writer, {"error": "Formato HTTP non valido."}, "400 Bad Request")
            return
        content_length = int(lengths[0])
        if content_length > MAX_REQUEST_BYTES:
            await send_json(writer, {"error": "Richiesta troppo grande (limite 64 MiB)."}, "413 Payload Too Large")
            return

        body = b""
        if content_length > 0:
            body = await asyncio.wait_for(reader.readexactly(content_length), timeout=30)
            content_type = headers.get("content-type", [""])[0].split(";", 1)[0].lower()
            if method == "POST" and content_type != "application/json":
                await send_json(writer, {"error": "Atteso application/json."}, "415 Unsupported Media Type")
                return
            if method == "POST" and not isinstance(json.loads(body.decode("utf-8")), dict):
                await send_json(writer, {"error": "Atteso un oggetto JSON."}, "400 Bad Request")
                return

        if method == "POST" and path in {"/chat", "/session", "/new", "/model", "/thinking", "/delete_session"}:
            if chat_in_progress or (current_chat_task is not None and not current_chat_task.done()):
                await send_json(writer, {"error": "Argon è occupato. Attendi la risposta o interrompila."}, "409 Conflict")
                return
            if agent_operation.locked():
                try:
                    await asyncio.wait_for(agent_operation.acquire(), timeout=30)
                except TimeoutError:
                    await send_json(writer, {"error": "Argon è occupato. Attendi la risposta o interrompila."}, "409 Conflict")
                    return
            else:
                await agent_operation.acquire()
            owns_agent_operation = True
            if chat_in_progress or (current_chat_task is not None and not current_chat_task.done()):
                agent_operation.release()
                owns_agent_operation = False
                await send_json(writer, {"error": "Argon è occupato. Attendi la risposta o interrompila."}, "409 Conflict")
                return
            if path == "/chat":
                chat_in_progress = True
                owns_chat_flag = True

        if method == "GET" and path == "/":
            await send_static_file(writer, UI_HTML_FILE, "text/html; charset=utf-8")

        elif method == "GET" and path == "/argon_ui.js":
            await send_static_file(writer, UI_CLASSIC_JS_FILE, "application/javascript; charset=utf-8")

        elif method == "GET" and path.startswith("/assets/"):
            # Serve React build assets (JS, CSS, fonts, etc.)
            asset_name = unquote(path[len("/assets/"):])
            assets_dir = os.path.realpath(UI_ASSETS_DIR)
            try:
                asset_path = os.path.realpath(os.path.join(assets_dir, asset_name))
                allowed = (
                    "\x00" not in asset_name and ":" not in asset_name
                    and os.path.commonpath([assets_dir, asset_path]) == assets_dir
                    and os.path.normcase(asset_path) != os.path.normcase(assets_dir)
                )
            except (OSError, ValueError):
                allowed = False
            mime = ASSET_TYPES.get(os.path.splitext(asset_name)[1].lower())
            if not allowed or not mime or not os.path.isfile(asset_path):
                await send_json(writer, {"error": "Asset non valido."}, "404 Not Found")
                return
            await send_static_file(writer, asset_path, mime)

        elif method == "GET" and path == "/sessions":
            sessions = list_sessions()
            await send_json(
                writer,
                {
                    "current": current_session_id,
                    "thinking": current_thinking_level,
                    "thinking_levels": AVAILABLE_THINKING_LEVELS,
                    "allowed_thinking_levels": get_allowed_thinking_levels(current_model),
                    "model": current_model,
                    "model_label": get_model_display_name(current_model),
                    "models": AVAILABLE_MODELS,
                    "usage": get_agent_usage_summary(agent_instance, model=current_model, session_id=current_session_id),
                    "skills": discover_skills(),
                    "sessions": sessions,
                },
            )

        elif method == "GET" and path == "/history":
            target_id = current_session_id
            for part in query_str.split("&"):
                if part.startswith("session_id="):
                    target_id = unquote(part.split("=", 1)[1])
            history = load_ui_history(target_id)
            reconstructed = False
            if not history and target_id:
                history = reconstruct_history_from_agent(target_id, agent_instance)
                reconstructed = bool(history)
            await send_json(
                writer,
                {"session_id": target_id, "history": history, "reconstructed": reconstructed},
            )

        elif method == "POST" and path == "/thinking":
            data = json.loads(body.decode("utf-8"))
            new_thinking = data.get("thinking", DEFAULT_THINKING_LEVEL)
            new_model = data.get("model")
            sess = await init_agent(
                session_id=current_session_id,
                force_new=(current_session_id is None),
                thinking=new_thinking,
                model=new_model,
            )
            await send_json(
                writer,
                {
                    "session": sess,
                    "thinking": current_thinking_level,
                    "allowed_thinking_levels": get_allowed_thinking_levels(current_model),
                    "model": current_model,
                    "model_label": get_model_display_name(current_model),
                    "usage": get_agent_usage_summary(agent_instance, model=current_model, session_id=current_session_id),
                },
            )

        elif method == "POST" and path == "/model":
            data = json.loads(body.decode("utf-8"))
            new_model = data.get("model", DEFAULT_MODEL)
            new_thinking = data.get("thinking")
            sess = await init_agent(
                session_id=current_session_id,
                force_new=(current_session_id is None),
                thinking=new_thinking,
                model=new_model,
            )
            await send_json(
                writer,
                {
                    "session": sess,
                    "model": current_model,
                    "model_label": get_model_display_name(current_model),
                    "thinking": current_thinking_level,
                    "allowed_thinking_levels": get_allowed_thinking_levels(current_model),
                    "usage": get_agent_usage_summary(agent_instance, model=current_model, session_id=current_session_id),
                },
            )

        elif method == "POST" and path == "/rename_session":
            data = json.loads(body.decode("utf-8"))
            sid = data.get("session_id")
            label = data.get("label", "")
            save_session_label(sid, label)
            await send_json(writer, {"ok": True})

        elif method == "POST" and path == "/delete_session":
            data = json.loads(body.decode("utf-8"))
            sid = data.get("session_id")
            existing_sessions = list_sessions()
            existing_ids = {session["id"] for session in existing_sessions}
            if not isinstance(sid, str) or sid not in existing_ids:
                await send_json(writer, {"ok": False, "error": "Conversation not found."}, "404 Not Found")
                return

            active_conv_id = None
            raw_conv_id = getattr(agent_instance, "conversation_id", None)
            if raw_conv_id:
                active_conv_id = _normalize_session_filename(str(raw_conv_id)) or str(raw_conv_id)
            is_active = (sid == current_session_id) or (active_conv_id == sid)

            if is_active:
                remaining_ids = [s["id"] for s in existing_sessions if s["id"] != sid]
                if remaining_ids:
                    await init_agent(session_id=remaining_ids[0], force_new=False)
                else:
                    await init_agent(force_new=True)

            del_res = delete_session(sid)
            updated_sessions = list_sessions()
            if not del_res.get("ok"):
                await send_json(
                    writer,
                    {
                        "ok": False,
                        "error": del_res.get("error", "Failed to delete conversation."),
                        "current": current_session_id,
                        "sessions": updated_sessions,
                    },
                    "500 Internal Server Error",
                )
                return

            await send_json(
                writer,
                {
                    "ok": True,
                    "deleted": sid,
                    "was_active": is_active,
                    "current": current_session_id,
                    "sessions": updated_sessions,
                    "model": current_model,
                    "model_label": get_model_display_name(current_model),
                    "thinking": current_thinking_level,
                    "usage": get_agent_usage_summary(agent_instance, model=current_model, session_id=current_session_id),
                },
            )

        elif method == "POST" and path == "/session":
            data = json.loads(body.decode("utf-8"))
            target_id = data.get("session_id")
            if not isinstance(target_id, str) or target_id not in {
                session["id"] for session in list_sessions()
            }:
                await send_json(writer, {"error": "Sessione non trovata."}, "404 Not Found")
                return
            sess = await init_agent(session_id=target_id, force_new=False)
            await send_json(
                writer,
                {
                    "session": sess,
                    "model": current_model,
                    "model_label": get_model_display_name(current_model),
                    "thinking": current_thinking_level,
                    "usage": get_agent_usage_summary(agent_instance, model=current_model, session_id=current_session_id),
                },
            )

        elif method == "POST" and path == "/new":
            sess = await init_agent(force_new=True)
            await send_json(
                writer,
                {
                    "session": sess,
                    "model": current_model,
                    "model_label": get_model_display_name(current_model),
                    "thinking": current_thinking_level,
                    "usage": get_agent_usage_summary(agent_instance, model=current_model, session_id=current_session_id),
                },
            )

        elif method == "POST" and path == "/stop":
            active = current_chat_task
            if active is not None and not active.done():
                await stop_active_generation()
                await send_json(writer, {"stopped": True})
            else:
                await send_json(writer, {"stopped": False})

        elif method == "GET" and path == "/handoff":
            await send_json(writer, read_handoff())

        elif method == "POST" and path == "/handoff":
            data = json.loads(body.decode("utf-8"))
            content = data.get("content", "")
            h_path = find_handoff_path()
            with open(h_path, "w", encoding="utf-8") as f:
                f.write(content)
            await send_json(writer, read_handoff())

        elif method == "GET" and path == "/previews":
            videos = await asyncio.to_thread(workspace_videos, WORKSPACE_DIR)
            await send_json(writer, {"videos": videos})

        elif method in {"GET", "HEAD"} and path == "/preview":
            requested = parse_qs(query_str).get("path", [""])[0]
            media = preview_file(WORKSPACE_DIR, requested)
            if media is None:
                await send_json(writer, {"error": "File multimediale non disponibile."}, "404 Not Found")
                return
            ranges = headers.get("range", [])
            range_header = ranges[0] if len(ranges) == 1 else "" if ranges else None
            await send_preview(writer, media, range_header, head_only=(method == "HEAD"))

        elif method == "GET" and path == "/file":
            target_path = ""
            for part in query_str.split("&"):
                if part.startswith("path="):
                    target_path = unquote(part.split("=", 1)[1])
            await send_json(writer, read_workspace_file_safe(target_path))

        elif method == "POST" and path == "/transcribe":
            data = json.loads(body.decode("utf-8"))
            audio_b64 = data.get("audio_b64", "")
            mime_type = data.get("mime_type", "audio/webm")
            context_hint = data.get("context_hint", "")
            res = await asyncio.to_thread(
                transcribe_audio_flow, audio_b64, mime_type, context_hint
            )
            await send_json(writer, res)

        elif method == "POST" and path == "/chat":
            data = json.loads(body.decode("utf-8"))
            if (not isinstance(data, dict) or not isinstance(data.get("message", ""), str)
                    or not isinstance(data.get("attachments", []), list)):
                await send_json(writer, {"error": "Messaggio o allegati non validi."}, "400 Bad Request")
                return
            if agent_instance is None:
                await init_agent(force_new=True)
            raw_user_msg = data.get("message", "")
            include_handoff = data.get("include_handoff", False)
            raw_attachments = data.get("attachments", []) or []

            slash_cmd, slash_body, outbound_msg = parse_slash_command(raw_user_msg)

            h_info = read_handoff()
            should_attach = bool(include_handoff)

            if should_attach and h_info.get("exists") and h_info.get("content", "").strip():
                handoff_block = (
                    f"<handoff_context file=\"{h_info['filename']}\" note=\"Initial handoff snapshot from previous session. Prioritize newer turns and live disk files as the session progresses.\">\n"
                    f"{h_info['content'].strip()}\n"
                    f"</handoff_context>"
                )
                if isinstance(outbound_msg, list):
                    if len(outbound_msg) > 1 and isinstance(outbound_msg[-1], str):
                        outbound_msg = [*outbound_msg[:-1], f"{handoff_block}\n\n{outbound_msg[-1]}"]
                    else:
                        outbound_msg = [*outbound_msg, handoff_block]
                else:
                    outbound_msg = f"{handoff_block}\n\n{outbound_msg}"

            chat_prompt, attachments_meta = build_chat_prompt(outbound_msg, raw_attachments)

            headers = (
                "HTTP/1.1 200 OK\r\n"
                "Content-Type: application/x-ndjson; charset=utf-8\r\n"
                "Cache-Control: no-cache\r\n"
                "Connection: close\r\n\r\n"
            ).encode("utf-8")
            writer.write(headers)
            await writer.drain()

            queue = asyncio.Queue()

            async def run_generation():
                global current_response, current_session_id
                turn_t0 = time.time()
                snapshot_agent_turn_start(agent_instance, model=current_model, session_id=current_session_id)
                thought_acc = []
                tools_acc = []
                timeline_acc = []
                answer_acc = []
                active_tools = {}
                reported_tools = set()
                reported_commentary_steps = set()
                stop_monitor_evt = asyncio.Event()

                conv = getattr(agent_instance, "conversation", None)
                initial_step_count = (
                    len(conv.history) if (conv and hasattr(conv, "history")) else 0
                )
                last_emitted_total_tokens = (
                    int(getattr(getattr(conv, "total_usage", None), "total_token_count", 0) or 0)
                    if conv
                    else 0
                )

                def finalize_open_thought():
                    if timeline_acc and timeline_acc[-1].get("kind") == "thought" and "_t0" in timeline_acc[-1]:
                        t0_val = timeline_acc[-1].pop("_t0")
                        timeline_acc[-1]["elapsed_s"] = round(max(0.1, time.time() - t0_val), 1)

                async def check_completed_steps():
                    nonlocal last_emitted_total_tokens
                    c_obj = getattr(agent_instance, "conversation", None)
                    if not c_obj or not hasattr(c_obj, "history"):
                        return
                    cur_total_tokens = int(getattr(getattr(c_obj, "total_usage", None), "total_token_count", 0) or 0)
                    if cur_total_tokens > last_emitted_total_tokens:
                        last_emitted_total_tokens = cur_total_tokens
                        await queue.put({
                            "type": "usage",
                            "usage": get_agent_usage_summary(
                                agent_instance,
                                model=current_model,
                                live_step=True,
                                session_id=current_session_id,
                            ),
                        })
                    recent_steps = c_obj.history[initial_step_count:]
                    for step in recent_steps:
                        src = getattr(step, "source", None)
                        src_val = getattr(src, "value", str(src))
                        step_tcs = getattr(step, "tool_calls", None) or []
                        if src_val == "MODEL" and step_tcs and not getattr(step, "is_complete_response", False):
                            c_text = (getattr(step, "content", None) or "").strip()
                            s_id = str(getattr(step, "id", None) or id(step))
                            if c_text and s_id not in reported_commentary_steps:
                                reported_commentary_steps.add(s_id)
                                finalize_open_thought()
                                timeline_acc.append({"kind": "commentary", "text": c_text})
                                await queue.put({"type": "commentary", "text": c_text, "step_id": s_id})

                        st_val = getattr(step, "status", None)
                        st_str = str(getattr(st_val, "value", st_val or "")).lower()
                        if st_str not in ("done", "error", "canceled", "cancelled"):
                            continue
                        candidate_keys = []
                        if getattr(step, "id", None):
                            candidate_keys.append(str(step.id))
                        for tc in step_tcs:
                            if getattr(tc, "id", None):
                                candidate_keys.append(str(tc.id))
                            if getattr(tc, "step_id", None):
                                candidate_keys.append(str(tc.step_id))
                        matched_badge = None
                        for k in candidate_keys:
                            if k in active_tools:
                                matched_badge = active_tools[k]
                                break
                        if matched_badge and matched_badge["id"] not in reported_tools:
                            reported_tools.add(matched_badge["id"])
                            ui_status = "error" if ("error" in st_str or "cancel" in st_str) else "done"
                            preview = extract_step_tool_preview(step)
                            matched_badge["status"] = ui_status
                            if preview:
                                matched_badge["output_preview"] = preview
                            await queue.put({
                                "type": "tool_status",
                                "id": matched_badge["id"],
                                "status": ui_status,
                                "output_preview": preview,
                            })

                async def s_tool_monitor():
                    while not stop_monitor_evt.is_set():
                        try:
                            await check_completed_steps()
                        except Exception:
                            pass
                        try:
                            await asyncio.wait_for(stop_monitor_evt.wait(), timeout=0.25)
                        except asyncio.TimeoutError:
                            pass

                async def run_single_response(prompt_payload, is_continuation=False) -> str:
                    global current_response
                    iter_answer = []
                    response = await agent_instance.chat(prompt_payload)
                    current_response = response

                    async def s_thoughts():
                        if hasattr(response, "thoughts"):
                            async for t in response.thoughts:
                                text_str = str(t)
                                if not timeline_acc or timeline_acc[-1].get("kind") != "thought":
                                    if thought_acc:
                                        thought_acc.append("\n\n")
                                    timeline_acc.append({
                                        "kind": "thought",
                                        "text": text_str,
                                        "elapsed_s": 0.1,
                                        "_t0": time.time(),
                                    })
                                else:
                                    timeline_acc[-1]["text"] += text_str
                                    t0_val = timeline_acc[-1].get("_t0", time.time())
                                    timeline_acc[-1]["elapsed_s"] = round(max(0.1, time.time() - t0_val), 1)
                                thought_acc.append(text_str)
                                await queue.put({"type": "thought", "text": text_str})

                    async def s_tools():
                        if hasattr(response, "tool_calls"):
                            async for c in response.tool_calls:
                                finalize_open_thought()
                                badge = format_tool_badge(c)
                                tools_acc.append(badge)
                                timeline_acc.append({"kind": "tool", "tool": badge})
                                if badge.get("id"):
                                    active_tools[badge["id"]] = badge
                                if badge.get("step_id"):
                                    active_tools[badge["step_id"]] = badge
                                await queue.put({
                                    "type": "tool",
                                    "id": badge["id"],
                                    "step_id": badge.get("step_id", ""),
                                    "name": badge.get("name", ""),
                                    "text": badge["label"],
                                    "label": badge["label"],
                                    "tool_action": badge.get("tool_action", ""),
                                    "tool_summary": badge.get("tool_summary", ""),
                                    "description": badge.get("description", ""),
                                    "tooltip": badge.get("tooltip", ""),
                                })

                    async def s_answer():
                        async for tok in response:
                            finalize_open_thought()
                            tok_str = str(tok)
                            if is_continuation and answer_acc and not iter_answer:
                                sep = "\n\n---\n\n"
                                answer_acc.append(sep)
                                await queue.put({"type": "answer", "text": sep})
                            iter_answer.append(tok_str)
                            answer_acc.append(tok_str)
                            await queue.put({"type": "answer", "text": tok_str})

                    async with asyncio.TaskGroup() as streams:
                        streams.create_task(s_thoughts())
                        streams.create_task(s_tools())
                        streams.create_task(s_answer())
                    finalize_open_thought()
                    try:
                        await check_completed_steps()
                    except Exception:
                        pass
                    return "".join(iter_answer)

                monitor_task = None
                try:
                    if slash_cmd:
                        await queue.put({"type": "slash_mode", "command": slash_cmd})
                    monitor_task = asyncio.create_task(s_tool_monitor())
                    latest_ans = await run_single_response(chat_prompt, is_continuation=False)

                    if slash_cmd == "/goal":
                        max_goal_audits = MAX_GOAL_AUDITS
                        for audit_idx in range(1, max_goal_audits + 1):
                            if "<GOAL_COMPLETE>" in latest_ans or stop_monitor_evt.is_set():
                                await queue.put({
                                    "type": "goal_status",
                                    "status": "complete",
                                    "audit_pass": audit_idx - 1,
                                })
                                break
                            audit_note = f"🎯 /goal Self-Audit Pass {audit_idx}/{max_goal_audits} — Verifying deliverables & test evidence…"
                            timeline_acc.append({"kind": "commentary", "text": audit_note})
                            await queue.put({"type": "commentary", "text": audit_note})
                            await asyncio.sleep(1.0)
                            audit_prompt = (
                                f"[AUTONOMOUS /goal AUDIT PASS {audit_idx}/{max_goal_audits}]\n"
                                f"Original Goal Objective: {slash_body}\n"
                                "Audit whether every deliverable, edge case, and verification check for this goal is complete and verified with real tool/test output. "
                                "If any requirement is incomplete or unverified, execute the remaining work and verification checks now. "
                                "When all deliverables are verified with concrete evidence, provide a concise verification summary and end your response with `<GOAL_COMPLETE>`."
                            )
                            latest_ans = await run_single_response(audit_prompt, is_continuation=True)
                        else:
                            if "<GOAL_COMPLETE>" in latest_ans:
                                await queue.put({
                                    "type": "goal_status",
                                    "status": "complete",
                                    "audit_pass": max_goal_audits,
                                })
                            else:
                                await queue.put({
                                    "type": "goal_status",
                                    "status": "max_passes_reached",
                                    "audit_pass": max_goal_audits,
                                })
                except asyncio.CancelledError:
                    await queue.put({"type": "stopped"})
                    raise
                except Exception as exc:
                    await queue.put({"type": "error", "text": str(exc)})
                finally:
                    stop_monitor_evt.set()
                    if monitor_task is not None:
                        try:
                            await monitor_task
                        except Exception:
                            pass
                    try:
                        await check_completed_steps()
                    except Exception:
                        pass
                    finalize_open_thought()
                    for item in timeline_acc:
                        item.pop("_t0", None)
                    current_response = None
                    elapsed_s = time.time() - turn_t0
                    if current_session_id is None:
                        if getattr(agent_instance, "conversation_id", None):
                            current_session_id = _normalize_session_filename(str(agent_instance.conversation_id)) or str(agent_instance.conversation_id)
                        else:
                            detected = get_latest_session(min_mtime=new_session_started_at)
                            current_session_id = detected or get_latest_session()
                    clean_final_answer = "".join(answer_acc).replace("<GOAL_COMPLETE>", "").strip()
                    usage_summary = get_agent_usage_summary(
                        agent_instance,
                        model=current_model,
                        live_step=False,
                        session_id=current_session_id,
                        finalize_turn=True,
                    )
                    if current_session_id and (clean_final_answer or thought_acc or tools_acc or timeline_acc or attachments_meta):
                        append_ui_turn(
                            session_id=current_session_id,
                            user_msg=raw_user_msg,
                            thought="".join(thought_acc),
                            tools=tools_acc,
                            answer=clean_final_answer,
                            handoff_attached=should_attach,
                            attachments_meta=attachments_meta,
                            elapsed_s=elapsed_s,
                            timeline=timeline_acc,
                            slash_command=slash_cmd,
                            model=current_model,
                            usage=usage_summary,
                        )
                    await queue.put({"type": "usage", "usage": usage_summary})
            generation_task = asyncio.create_task(run_generation())
            current_chat_task = generation_task

            def finish_stream(task):
                if not task.cancelled() and task.exception() is not None:
                    print(f"Chat finalization error: {task.exception()}")
                    queue.put_nowait({"type": "error", "text": "Impossibile completare il salvataggio della chat."})
                queue.put_nowait({"type": "done"})

            generation_task.add_done_callback(finish_stream)

            while True:
                try:
                    item = await asyncio.wait_for(queue.get(), timeout=2)
                except TimeoutError:
                    if reader.at_eof():
                        break
                    writer.write(b"\n")
                    await writer.drain()
                    continue
                if item["type"] == "done":
                    break
                writer.write((json.dumps(item) + "\n").encode("utf-8"))
                await writer.drain()

        else:
            await send_json(writer, {"error": "Route sconosciuta."}, "404 Not Found")

    except (TimeoutError, asyncio.IncompleteReadError, ConnectionResetError, BrokenPipeError):
        pass
    except (json.JSONDecodeError, UnicodeDecodeError):
        await send_json(writer, {"error": "JSON non valido."}, "400 Bad Request")
    except Exception as e:
        print(f"Connection error: {e}")
        if generation_task is None:
            await send_json(writer, {"error": "Operazione non riuscita."}, "500 Internal Server Error")
    finally:
        if generation_task is not None and current_chat_task is generation_task:
            if not generation_task.done():
                await stop_active_generation()
        if owns_agent_operation:
            async with stop_operation:
                if current_chat_task is generation_task:
                    current_chat_task = None
                if owns_chat_flag:
                    chat_in_progress = False
                agent_operation.release()
        try:
            writer.close()
        except Exception:
            pass


async def main():
    project, _ = get_cloud_settings()
    if not project:
        raise SystemExit("Imposta GOOGLE_CLOUD_PROJECT con l'ID del tuo progetto Google Cloud.")
    os.environ.setdefault("GOOGLE_CLOUD_PROJECT", project)

    active_port = ensure_port_available(PORT)
    print(f"⏳ Initializing {get_model_display_name(current_model)} ({current_model})...")
    sess = await init_agent(force_new=False)

    # Wrap handle_http in a factory to prevent "cannot reuse already awaited coroutine" on Windows
    async def connection_handler(reader, writer):
        await handle_http(reader, writer)

    server = await asyncio.start_server(connection_handler, HOST, active_port)
    url = f"http://{HOST}:{server.sockets[0].getsockname()[1]}"
    print(f"✅ UI ready at: {url}")
    print(f"📂 Active Workspace: {WORKSPACE_DIR}")
    print(f"🔄 Session: {sess or 'New Session'}")
    if OPEN_BROWSER and os.environ.get("ARGON_NO_BROWSER") != "1":
        webbrowser.open(url)
    async with server:
        await server.serve_forever()


if __name__ == "__main__":
    asyncio.run(main())
