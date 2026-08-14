# Markdown Editor

A compact, browser-based Markdown editor for working directly in any local directory.

## Features

- Python backend with no third-party Python dependencies.
- Recursively browses the current workspace directory.
- Supports creating, reading, editing, renaming, and deleting `.md` files.
- Supports creating, renaming, and deleting folders.
- Rejects non-Markdown file operations and paths outside the workspace.
- Vue-based frontend with a collapsible navigation sidebar.
- Tabbed editor for multiple open Markdown files.
- Global Edit/Preview mode.
- GitHub-style Markdown rendering.
- Mermaid diagram rendering.
- MathJax formula rendering.
- Workspace-wide content search across Markdown files.
- Light and dark themes.
- Browser state restoration using `localStorage`.
- Reset workspace action to close tabs and return to the root workspace.
- UI workspace switcher for multiple absolute root directories.
- Compact developer-friendly layout.

## Requirements

- Python 3.10 or newer.
- A modern web browser.
- Internet access when loading the Vue, Markdown, Mermaid, MathJax, and GitHub Markdown CDN assets.

## Getting Started

Run the editor from the directory you want to work in:

```bash
cd /path/to/your/markdown-project
/home/aio/training/MardownEditor/mdeditor
```

The editor serves the current directory as its workspace and listens on:

```text
http://127.0.0.1:29999
```

Stop the server with `Ctrl+C`.

If the launcher is copied into your `PATH`, it can be started from any directory with:

```bash
mdeditor
```

On Windows, run the batch launcher from the directory you want to edit:

```bat
cd C:\path\to\your\markdown-project
C:\path\to\MardownEditor\mdeditor.bat
```

Python must be available as `python` on the Windows `PATH`.

## Configuration

Environment variables can override the defaults:

```bash
MARKDOWN_EDITOR_HOST=127.0.0.1 \
MARKDOWN_EDITOR_PORT=29999 \
mdeditor
```

The workspace root is always the directory where `mdeditor` is started.

The workspace switcher in the sidebar lets you add an existing absolute directory path, switch between added roots, and remove inactive roots from the browser list. Each workspace keeps its own open tabs, active file, Edit/Preview mode, zoom, and theme in browser `localStorage`. Switching prompts before closing unsaved files.

The server is single-user: switching the workspace changes the active root for the running editor process.

## Markdown Extensions

### Mermaid

Use a `mermaid` fenced code block:

````markdown
```mermaid
graph TD
    A[Start] --> B[Finish]
```
````

### MathJax

Inline formulas use `$...$`:

```markdown
Euler's identity: $e^{i\pi} + 1 = 0$
```

Display formulas use `$$...$$`:

```markdown
$$
\int_0^\infty e^{-x}\,dx = 1
$$
```

## Development Checks

Run the backend tests with:

```bash
python -m unittest discover -s tests -v
```

Check Python and frontend syntax with:

```bash
python -m py_compile app.py tests/test_app.py
node --check static/app.js
```
