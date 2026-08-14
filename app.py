#!/usr/bin/env python3
from __future__ import annotations

import json
import mimetypes
import os
from dataclasses import dataclass
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any
from urllib.parse import parse_qs, urlparse


APP_DIR = Path(__file__).resolve().parent
DEFAULT_WORKSPACE = Path(os.environ.get("MARKDOWN_EDITOR_ROOT", Path.cwd())).expanduser().resolve()
STATIC_DIR = APP_DIR / "static"
INDEX_FILE = STATIC_DIR / "index.html"


class ApiError(Exception):
    def __init__(self, status: int, message: str):
        super().__init__(message)
        self.status = status
        self.message = message


@dataclass
class WorkspaceStore:
    root: Path

    def __post_init__(self) -> None:
        self.root = self.root.expanduser().resolve()
        self.root.mkdir(parents=True, exist_ok=True)
        self.known_roots: set[Path] = {self.root}

    @staticmethod
    def normalize_root(raw_root: str) -> Path:
        candidate = Path((raw_root or "").strip()).expanduser()
        if not candidate.is_absolute():
            raise ApiError(HTTPStatus.BAD_REQUEST, "workspace path must be absolute")
        candidate = candidate.resolve(strict=False)
        if not candidate.exists() or not candidate.is_dir():
            raise ApiError(HTTPStatus.BAD_REQUEST, "workspace directory does not exist")
        return candidate

    def workspace_info(self) -> dict[str, str]:
        return {"path": str(self.root), "name": self.root.name or str(self.root)}

    def workspace_list(self) -> list[dict[str, str]]:
        return [
            {"path": str(root), "name": root.name or str(root)}
            for root in sorted(self.known_roots, key=lambda item: str(item).casefold())
        ]

    def register_root(self, raw_root: str) -> dict[str, str]:
        root = self.normalize_root(raw_root)
        self.known_roots.add(root)
        return {"path": str(root), "name": root.name or str(root)}

    def switch_root(self, raw_root: str) -> dict[str, str]:
        root = self.normalize_root(raw_root)
        self.known_roots.add(root)
        self.root = root
        return self.workspace_info()

    def remove_root(self, raw_root: str) -> None:
        root = self.normalize_root(raw_root)
        if root == self.root:
            raise ApiError(HTTPStatus.BAD_REQUEST, "active workspace cannot be removed")
        self.known_roots.discard(root)

    def _normalize_relative(self, raw_path: str | None) -> Path:
        rel = Path((raw_path or "").replace("\\", "/"))
        if rel.is_absolute():
            raise ApiError(HTTPStatus.BAD_REQUEST, "absolute paths are not allowed")
        candidate = (self.root / rel).resolve(strict=False)
        if candidate != self.root and self.root not in candidate.parents:
            raise ApiError(HTTPStatus.BAD_REQUEST, "path escapes workspace root")
        return candidate

    def _assert_markdown(self, path: Path) -> None:
        if path.suffix.lower() != ".md":
            raise ApiError(HTTPStatus.BAD_REQUEST, "only .md files are allowed")

    def _assert_parent_exists(self, path: Path) -> None:
        parent = path.parent
        if parent != self.root and not parent.exists():
            raise ApiError(HTTPStatus.BAD_REQUEST, "parent directory does not exist")
        if parent != self.root and not parent.is_dir():
            raise ApiError(HTTPStatus.BAD_REQUEST, "parent path is not a directory")

    def _is_within_root(self, path: Path) -> bool:
        try:
            path.resolve(strict=False).relative_to(self.root)
            return True
        except ValueError:
            return False

    def _relative_string(self, path: Path) -> str:
        if path == self.root:
            return ""
        try:
            return path.relative_to(self.root).as_posix()
        except ValueError as exc:
            raise ApiError(HTTPStatus.BAD_REQUEST, "path escapes workspace root") from exc

    def build_tree(self, raw_path: str | None = None) -> dict[str, Any]:
        path = self._normalize_relative(raw_path)
        if not path.exists() or not path.is_dir():
            raise ApiError(HTTPStatus.NOT_FOUND, "directory not found")
        return self._build_node(path)

    def _build_node(self, path: Path) -> dict[str, Any]:
        if not path.is_dir():
            raise ApiError(HTTPStatus.BAD_REQUEST, "tree path must be a directory")

        children = []
        for child in sorted(path.iterdir(), key=lambda item: (not item.is_dir(), item.name.lower())):
            if child.name.startswith(".") or child.is_symlink() or not self._is_within_root(child):
                continue
            if child.is_dir():
                children.append(
                    {
                        "type": "folder",
                        "name": child.name,
                        "path": self._relative_string(child),
                        "children": [],
                        "loaded": False,
                    }
                )
            elif child.is_file() and child.suffix.lower() == ".md":
                children.append(
                    {
                        "type": "file",
                        "name": child.name,
                        "path": self._relative_string(child),
                    }
                )
        return {
            "type": "folder",
            "name": path.name if path != self.root else self.root.name,
            "path": self._relative_string(path),
            "children": children,
            "loaded": True,
        }

    def search(self, raw_query: str) -> list[dict[str, Any]]:
        query = raw_query.strip()
        if not query:
            raise ApiError(HTTPStatus.BAD_REQUEST, "search query cannot be empty")

        folded_query = query.casefold()
        results: list[dict[str, Any]] = []
        for directory, dirnames, filenames in os.walk(self.root, topdown=True, followlinks=False):
            dirnames[:] = [
                name
                for name in dirnames
                if not name.startswith(".") and not (Path(directory) / name).is_symlink()
            ]
            for filename in filenames:
                if filename.startswith(".") or not filename.lower().endswith(".md"):
                    continue
                path = Path(directory) / filename
                if path.is_symlink() or not path.is_file():
                    continue
                try:
                    relative_path = path.resolve(strict=False).relative_to(self.root)
                except (OSError, ValueError):
                    continue
                try:
                    lines = path.read_text(encoding="utf-8").splitlines()
                except (OSError, UnicodeDecodeError):
                    continue
                for line_number, line in enumerate(lines, start=1):
                    if folded_query not in line.casefold():
                        continue
                    results.append(
                        {
                            "path": relative_path.as_posix(),
                            "line": line_number,
                            "text": line.strip()[:240],
                        }
                    )
                    if len(results) >= 500:
                        results.sort(key=lambda item: (item["path"].casefold(), item["line"]))
                        return results
        results.sort(key=lambda item: (item["path"].casefold(), item["line"]))
        return results
        return results

    def read_file(self, raw_path: str) -> dict[str, Any]:
        path = self._normalize_relative(raw_path)
        self._assert_markdown(path)
        if not path.exists() or not path.is_file():
            raise ApiError(HTTPStatus.NOT_FOUND, "file not found")
        return {
            "path": self._relative_string(path),
            "name": path.name,
            "content": path.read_text(encoding="utf-8"),
        }

    def create_file(self, raw_path: str, content: str = "") -> dict[str, Any]:
        path = self._normalize_relative(raw_path)
        self._assert_markdown(path)
        self._assert_parent_exists(path)
        if path.exists():
            raise ApiError(HTTPStatus.CONFLICT, "file already exists")
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(content, encoding="utf-8")
        return self.read_file(self._relative_string(path))

    def update_file(self, raw_path: str, content: str) -> dict[str, Any]:
        path = self._normalize_relative(raw_path)
        self._assert_markdown(path)
        if not path.exists() or not path.is_file():
            raise ApiError(HTTPStatus.NOT_FOUND, "file not found")
        path.write_text(content, encoding="utf-8")
        return self.read_file(self._relative_string(path))

    def rename_file(self, raw_path: str, new_raw_path: str) -> dict[str, Any]:
        src = self._normalize_relative(raw_path)
        dst = self._normalize_relative(new_raw_path)
        self._assert_markdown(src)
        self._assert_markdown(dst)
        if not src.exists() or not src.is_file():
            raise ApiError(HTTPStatus.NOT_FOUND, "file not found")
        self._assert_parent_exists(dst)
        if dst.exists():
            raise ApiError(HTTPStatus.CONFLICT, "target already exists")
        dst.parent.mkdir(parents=True, exist_ok=True)
        src.rename(dst)
        return self.read_file(self._relative_string(dst))

    def delete_file(self, raw_path: str) -> None:
        path = self._normalize_relative(raw_path)
        self._assert_markdown(path)
        if not path.exists() or not path.is_file():
            raise ApiError(HTTPStatus.NOT_FOUND, "file not found")
        path.unlink()

    def create_folder(self, raw_path: str) -> dict[str, Any]:
        path = self._normalize_relative(raw_path)
        if path.exists():
            raise ApiError(HTTPStatus.CONFLICT, "folder already exists")
        self._assert_parent_exists(path)
        path.mkdir(parents=False, exist_ok=False)
        return {
            "path": self._relative_string(path),
            "name": path.name,
            "type": "folder",
        }

    def rename_folder(self, raw_path: str, new_raw_path: str) -> dict[str, Any]:
        src = self._normalize_relative(raw_path)
        dst = self._normalize_relative(new_raw_path)
        if not src.exists() or not src.is_dir():
            raise ApiError(HTTPStatus.NOT_FOUND, "folder not found")
        self._assert_parent_exists(dst)
        if dst.exists():
            raise ApiError(HTTPStatus.CONFLICT, "target already exists")
        dst.parent.mkdir(parents=True, exist_ok=True)
        src.rename(dst)
        return {
            "path": self._relative_string(dst),
            "name": dst.name,
            "type": "folder",
        }

    def delete_folder(self, raw_path: str) -> None:
        path = self._normalize_relative(raw_path)
        if path == self.root:
            raise ApiError(HTTPStatus.BAD_REQUEST, "workspace root cannot be deleted")
        if not path.exists() or not path.is_dir():
            raise ApiError(HTTPStatus.NOT_FOUND, "folder not found")
        for child in sorted(path.iterdir(), reverse=True):
            if child.is_dir():
                self.delete_folder(self._relative_string(child))
            else:
                child.unlink()
        path.rmdir()


class MarkdownEditorHandler(BaseHTTPRequestHandler):
    store: WorkspaceStore

    def log_message(self, format: str, *args: Any) -> None:  # noqa: A003
        return

    def end_headers(self) -> None:
        self.send_header("Cache-Control", "no-store")
        super().end_headers()

    def _send_json(self, status: int, payload: dict[str, Any]) -> None:
        body = json.dumps(payload).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _send_text(self, status: int, text: str, content_type: str = "text/plain; charset=utf-8") -> None:
        body = text.encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _read_json(self) -> dict[str, Any]:
        length = int(self.headers.get("Content-Length", "0"))
        raw = self.rfile.read(length) if length else b""
        if not raw:
            return {}
        try:
            data = json.loads(raw.decode("utf-8"))
        except json.JSONDecodeError as exc:
            raise ApiError(HTTPStatus.BAD_REQUEST, "invalid JSON body") from exc
        if not isinstance(data, dict):
            raise ApiError(HTTPStatus.BAD_REQUEST, "JSON body must be an object")
        return data

    def _query_path(self) -> str:
        parsed = urlparse(self.path)
        params = parse_qs(parsed.query)
        return params.get("path", [""])[0]

    def _handle_api_error(self, error: ApiError) -> None:
        self._send_json(error.status, {"error": error.message})

    def _dispatch(self) -> None:
        parsed = urlparse(self.path)
        route = parsed.path

        if route == "/api/tree" and self.command == "GET":
            try:
                query_path = parse_qs(parsed.query).get("path", [""])[0]
                self._send_json(HTTPStatus.OK, {"root": self.store.build_tree(query_path)})
            except ApiError as exc:
                self._handle_api_error(exc)
            return

        if route == "/api/workspace":
            self._handle_workspace_api()
            return

        if route == "/api/workspaces":
            self._handle_workspace_validation_api()
            return

        if route == "/api/search" and self.command == "GET":
            try:
                query = parse_qs(parsed.query).get("q", [""])[0]
                self._send_json(HTTPStatus.OK, {"query": query, "results": self.store.search(query)})
            except ApiError as exc:
                self._handle_api_error(exc)
            return

        if route == "/api/file":
            self._handle_file_api()
            return

        if route == "/api/folder":
            self._handle_folder_api()
            return

        if route == "/" or route == "/index.html":
            self._send_static_file(INDEX_FILE, "text/html; charset=utf-8")
            return

        if route.startswith("/static/"):
            static_path = (STATIC_DIR / route.removeprefix("/static/")).resolve(strict=False)
            if STATIC_DIR not in static_path.parents and static_path != STATIC_DIR:
                self._send_json(HTTPStatus.NOT_FOUND, {"error": "not found"})
                return
            if not static_path.exists() or not static_path.is_file():
                self._send_json(HTTPStatus.NOT_FOUND, {"error": "not found"})
                return
            content_type = mimetypes.guess_type(static_path.name)[0] or "application/octet-stream"
            self._send_static_file(static_path, content_type)
            return

        self._send_json(HTTPStatus.NOT_FOUND, {"error": "not found"})

    def _send_static_file(self, path: Path, content_type: str) -> None:
        if not path.exists() or not path.is_file():
            self._send_json(HTTPStatus.NOT_FOUND, {"error": "not found"})
            return
        body = path.read_bytes()
        self.send_response(HTTPStatus.OK)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _handle_file_api(self) -> None:
        try:
            if self.command == "GET":
                self._send_json(HTTPStatus.OK, self.store.read_file(self._query_path()))
                return
            body = self._read_json()
            path = body.get("path", "")
            if self.command == "POST":
                self._send_json(HTTPStatus.CREATED, self.store.create_file(path, body.get("content", "")))
                return
            if self.command == "PUT":
                self._send_json(HTTPStatus.OK, self.store.update_file(path, body.get("content", "")))
                return
            if self.command == "PATCH":
                self._send_json(HTTPStatus.OK, self.store.rename_file(path, body.get("new_path", "")))
                return
            if self.command == "DELETE":
                self.store.delete_file(self._query_path())
                self._send_json(HTTPStatus.NO_CONTENT, {})
                return
        except ApiError as exc:
            self._handle_api_error(exc)
            return
        self._send_json(HTTPStatus.METHOD_NOT_ALLOWED, {"error": "method not allowed"})

    def _handle_folder_api(self) -> None:
        try:
            body = self._read_json() if self.command in {"POST", "PATCH"} else {}
            path = body.get("path", "")
            if self.command == "POST":
                self._send_json(HTTPStatus.CREATED, self.store.create_folder(path))
                return
            if self.command == "PATCH":
                self._send_json(HTTPStatus.OK, self.store.rename_folder(path, body.get("new_path", "")))
                return
            if self.command == "DELETE":
                self.store.delete_folder(self._query_path())
                self._send_json(HTTPStatus.NO_CONTENT, {})
                return
        except ApiError as exc:
            self._handle_api_error(exc)
            return
        self._send_json(HTTPStatus.METHOD_NOT_ALLOWED, {"error": "method not allowed"})

    def _handle_workspace_api(self) -> None:
        try:
            if self.command == "GET":
                self._send_json(HTTPStatus.OK, self.store.workspace_info())
                return
            if self.command == "PUT":
                body = self._read_json()
                self._send_json(HTTPStatus.OK, self.store.switch_root(body.get("path", "")))
                return
        except ApiError as exc:
            self._handle_api_error(exc)
            return
        self._send_json(HTTPStatus.METHOD_NOT_ALLOWED, {"error": "method not allowed"})

    def _handle_workspace_validation_api(self) -> None:
        try:
            if self.command == "GET":
                self._send_json(HTTPStatus.OK, {"workspaces": self.store.workspace_list()})
                return
            if self.command == "POST":
                body = self._read_json()
                self._send_json(HTTPStatus.OK, self.store.register_root(body.get("path", "")))
                return
            if self.command == "DELETE":
                self.store.remove_root(self._query_path())
                self._send_json(HTTPStatus.NO_CONTENT, {})
                return
        except ApiError as exc:
            self._handle_api_error(exc)
            return
        self._send_json(HTTPStatus.METHOD_NOT_ALLOWED, {"error": "method not allowed"})

    def do_GET(self) -> None:  # noqa: N802
        self._dispatch()

    def do_POST(self) -> None:  # noqa: N802
        self._dispatch()

    def do_PUT(self) -> None:  # noqa: N802
        self._dispatch()

    def do_PATCH(self) -> None:  # noqa: N802
        self._dispatch()

    def do_DELETE(self) -> None:  # noqa: N802
        self._dispatch()


def create_server(host: str = "127.0.0.1", port: int = 29999, root: Path | None = None) -> ThreadingHTTPServer:
    store = WorkspaceStore(root or DEFAULT_WORKSPACE)

    class Handler(MarkdownEditorHandler):
        pass

    Handler.store = store
    server = ThreadingHTTPServer((host, port), Handler)
    server.store = store  # type: ignore[attr-defined]
    return server


def main() -> None:
    host = os.environ.get("MARKDOWN_EDITOR_HOST", "127.0.0.1")
    port = int(os.environ.get("MARKDOWN_EDITOR_PORT", "29999"))
    server = create_server(host=host, port=port, root=Path.cwd())
    print(f"Markdown editor running on http://{host}:{port}")
    print(f"Workspace root: {server.store.root}")  # type: ignore[attr-defined]
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
