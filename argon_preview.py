import asyncio
import os
import re
from pathlib import Path


MEDIA_TYPES = {
    ".mp4": "video/mp4", ".webm": "video/webm", ".ogv": "video/ogg",
    ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg",
    ".webp": "image/webp", ".gif": "image/gif", ".avif": "image/avif",
}
SKIP_FOLDERS = {"node_modules", "venv", "__pycache__"}
CHUNK_SIZE = 128 * 1024


def preview_file(workspace, raw_path):
    """Resolve an exact media path inside the workspace."""
    try:
        root = Path(workspace).resolve()
        if raw_path.startswith("/workspace/PK_MAIN/"):
            raw_path = raw_path.removeprefix("/workspace/PK_MAIN/")
        path = (root / raw_path).resolve(strict=True)
        parts = path.relative_to(root).parts
        if any(part.startswith(".") or part.lower() in SKIP_FOLDERS for part in parts):
            return None
        if path.is_file() and path.suffix.lower() in MEDIA_TYPES:
            return path
    except (OSError, ValueError, RuntimeError):
        pass
    return None


def workspace_videos(workspace):
    entries = []
    root = Path(workspace).resolve()
    for folder, dirs, files in os.walk(root):
        dirs[:] = [
            name for name in dirs
            if not name.startswith(".") and name.lower() not in SKIP_FOLDERS
            and not (Path(folder) / name).is_symlink()
            and not (Path(folder) / name).is_junction()
        ]
        for name in files:
            path = Path(folder) / name
            if not MEDIA_TYPES.get(path.suffix.lower(), "").startswith("video/"):
                continue
            relative = path.relative_to(root).as_posix()
            resolved = preview_file(root, relative)
            if resolved is None:
                continue
            try:
                entries.append((resolved.stat().st_mtime, relative))
            except OSError:
                continue
    return [relative for _, relative in sorted(entries, reverse=True)[:100]]


def byte_range(value, size):
    if value is None:
        return 0, size - 1
    match = re.fullmatch(r"bytes=([0-9]{0,20})-([0-9]{0,20})", value)
    if not match or size == 0:
        raise ValueError("Invalid byte range")
    first, last = match.groups()
    if not first:
        if not last or int(last) == 0:
            raise ValueError("Invalid suffix range")
        return max(0, size - int(last)), size - 1
    start = int(first)
    end = min(int(last), size - 1) if last else size - 1
    if start > end:
        raise ValueError("Unsatisfiable byte range")
    return start, end


async def send_preview(writer, path, range_header, head_only=False):
    with path.open("rb") as file:
        size = os.fstat(file.fileno()).st_size
        try:
            start, end = byte_range(range_header, size)
        except ValueError:
            writer.write(
                f"HTTP/1.1 416 Range Not Satisfiable\r\nContent-Range: bytes */{size}\r\n"
                "Content-Length: 0\r\nConnection: close\r\n\r\n".encode("ascii")
            )
            await writer.drain()
            return
        length = end - start + 1
        status = "206 Partial Content" if range_header is not None else "200 OK"
        content_range = f"Content-Range: bytes {start}-{end}/{size}\r\n" if range_header is not None else ""
        writer.write((
            f"HTTP/1.1 {status}\r\nContent-Type: {MEDIA_TYPES[path.suffix.lower()]}\r\n"
            f"Content-Length: {length}\r\n{content_range}Accept-Ranges: bytes\r\n"
            "X-Content-Type-Options: nosniff\r\nCross-Origin-Resource-Policy: same-origin\r\n"
            "Cache-Control: no-cache\r\nConnection: close\r\n\r\n"
        ).encode("ascii"))
        await writer.drain()
        if head_only:
            return
        file.seek(start)
        while length:
            chunk = await asyncio.to_thread(file.read, min(length, CHUNK_SIZE))
            if not chunk:
                break
            writer.write(chunk)
            await writer.drain()
            length -= len(chunk)
