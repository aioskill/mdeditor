from __future__ import annotations

import json
import tempfile
import threading
import time
import unittest
from pathlib import Path
from urllib import error, parse, request

from app import create_server


class EditorApiTest(unittest.TestCase):
    def setUp(self) -> None:
        self.tempdir = tempfile.TemporaryDirectory()
        self.root = Path(self.tempdir.name)
        self.server = create_server(host="127.0.0.1", port=0, root=self.root)
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()
        time.sleep(0.05)
        self.base = f"http://{self.server.server_address[0]}:{self.server.server_address[1]}"

    def tearDown(self) -> None:
        self.server.shutdown()
        self.server.server_close()
        self.thread.join(timeout=2)
        self.tempdir.cleanup()

    def call(self, method: str, path: str, payload: dict | None = None):
        data = None if payload is None else json.dumps(payload).encode("utf-8")
        req = request.Request(
            self.base + path,
            data=data,
            method=method,
            headers={"Content-Type": "application/json"},
        )
        try:
            with request.urlopen(req, timeout=5) as resp:
                body = resp.read().decode("utf-8")
                return resp.status, json.loads(body) if body else {}
        except error.HTTPError as exc:
            body = exc.read().decode("utf-8")
            return exc.code, json.loads(body) if body else {}

    def test_file_and_folder_crud(self) -> None:
        status, body = self.call("POST", "/api/folder", {"path": "notes"})
        self.assertEqual(status, 201)
        self.assertEqual(body["path"], "notes")

        status, body = self.call("POST", "/api/file", {"path": "notes/one.md", "content": "# one"})
        self.assertEqual(status, 201)
        self.assertEqual(body["content"], "# one")

        status, body = self.call("GET", "/api/file?path=" + parse.quote("notes/one.md"))
        self.assertEqual(status, 200)
        self.assertEqual(body["content"], "# one")

        status, body = self.call("PUT", "/api/file", {"path": "notes/one.md", "content": "# two"})
        self.assertEqual(status, 200)
        self.assertEqual(body["content"], "# two")

        status, body = self.call("PATCH", "/api/file", {"path": "notes/one.md", "new_path": "notes/two.md"})
        self.assertEqual(status, 200)
        self.assertEqual(body["path"], "notes/two.md")

        status, body = self.call("PATCH", "/api/folder", {"path": "notes", "new_path": "journal"})
        self.assertEqual(status, 200)
        self.assertEqual(body["path"], "journal")

        status, body = self.call("GET", "/api/file?path=" + parse.quote("journal/two.md"))
        self.assertEqual(status, 200)
        self.assertEqual(body["content"], "# two")

        status, body = self.call("DELETE", "/api/folder?path=" + parse.quote("journal"))
        self.assertEqual(status, 204)

        status, body = self.call("GET", "/api/tree")
        self.assertEqual(status, 200)
        self.assertEqual(body["root"]["children"], [])

    def test_md_only_and_traversal_protection(self) -> None:
        status, body = self.call("POST", "/api/file", {"path": "bad.txt", "content": ""})
        self.assertEqual(status, 400)
        self.assertIn("only .md files", body["error"])

        status, body = self.call("GET", "/api/file?path=" + parse.quote("../escape.md"))
        self.assertEqual(status, 400)
        self.assertIn("escapes workspace root", body["error"])

        status, body = self.call("DELETE", "/api/folder?path=")
        self.assertEqual(status, 400)
        self.assertIn("cannot be deleted", body["error"])

    def test_content_search(self) -> None:
        (self.root / "root.md").write_text("Welcome to the workspace\n", encoding="utf-8")
        nested = self.root / "docs"
        nested.mkdir()
        (nested / "guide.md").write_text("A WORKSPACE guide\nOther line", encoding="utf-8")
        (nested / "ignored.txt").write_text("workspace", encoding="utf-8")
        (self.root / ".hidden.md").write_text("workspace", encoding="utf-8")
        hidden_dir = self.root / ".hidden"
        hidden_dir.mkdir()
        (hidden_dir / "nested.md").write_text("workspace", encoding="utf-8")

        status, tree = self.call("GET", "/api/tree")
        self.assertEqual(status, 200)
        visible_names = [item["name"] for item in tree["root"]["children"]]
        self.assertNotIn(".hidden.md", visible_names)
        self.assertNotIn(".hidden", visible_names)
        docs_node = next(item for item in tree["root"]["children"] if item["path"] == "docs")
        self.assertFalse(docs_node["loaded"])
        status, docs_tree = self.call("GET", "/api/tree?path=docs")
        self.assertEqual(status, 200)
        self.assertTrue(docs_tree["root"]["loaded"])
        self.assertEqual([item["path"] for item in docs_tree["root"]["children"]], ["docs/guide.md"])

        status, body = self.call("GET", "/api/search?q=" + parse.quote("workspace"))
        self.assertEqual(status, 200)
        self.assertEqual([item["path"] for item in body["results"]], ["docs/guide.md", "root.md"])
        self.assertEqual(body["results"][0]["line"], 1)
        self.assertEqual(body["results"][0]["text"], "A WORKSPACE guide")

        status, body = self.call("GET", "/api/search?q=")
        self.assertEqual(status, 400)
        self.assertIn("cannot be empty", body["error"])

    def test_workspace_switching_and_validation(self) -> None:
        other = tempfile.TemporaryDirectory()
        try:
            other_root = Path(other.name)
            (self.root / "current.md").write_text("current", encoding="utf-8")
            (other_root / "other.md").write_text("other", encoding="utf-8")

            status, body = self.call("GET", "/api/workspace")
            self.assertEqual(status, 200)
            self.assertEqual(Path(body["path"]), self.root.resolve())

            status, body = self.call("POST", "/api/workspaces", {"path": str(other_root)})
            self.assertEqual(status, 200)
            self.assertEqual(Path(body["path"]), other_root.resolve())

            status, body = self.call("GET", "/api/workspaces")
            self.assertEqual(status, 200)
            self.assertIn(str(other_root.resolve()), [item["path"] for item in body["workspaces"]])

            status, body = self.call("PUT", "/api/workspace", {"path": str(other_root)})
            self.assertEqual(status, 200)
            self.assertEqual(Path(body["path"]), other_root.resolve())

            status, body = self.call("GET", "/api/tree")
            self.assertEqual(status, 200)
            self.assertEqual(body["root"]["children"][0]["name"], "other.md")

            status, body = self.call("PUT", "/api/workspace", {"path": "relative/path"})
            self.assertEqual(status, 400)
            self.assertIn("absolute", body["error"])

            status, body = self.call("DELETE", "/api/workspaces?path=" + parse.quote(str(other_root)))
            self.assertEqual(status, 400)
            self.assertIn("active workspace", body["error"])

            status, body = self.call("PUT", "/api/workspace", {"path": str(self.root)})
            self.assertEqual(status, 200)
            status, body = self.call("DELETE", "/api/workspaces?path=" + parse.quote(str(other_root)))
            self.assertEqual(status, 204)
        finally:
            other.cleanup()

    def test_recursive_folder_delete(self) -> None:
        self.call("POST", "/api/folder", {"path": "docs"})
        self.call("POST", "/api/folder", {"path": "docs/sub"})
        self.call("POST", "/api/file", {"path": "docs/sub/index.md", "content": "content"})
        status, _ = self.call("DELETE", "/api/folder?path=" + parse.quote("docs"))
        self.assertEqual(status, 204)
        self.assertFalse((self.root / "docs").exists())


if __name__ == "__main__":
    unittest.main()
