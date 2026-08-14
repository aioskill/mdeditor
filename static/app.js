(() => {
  const { createApp, computed, nextTick, onMounted, reactive, ref, watch } = Vue;

  marked.setOptions({
    gfm: true,
    breaks: true,
  });

  if (window.mermaid) {
    window.mermaid.initialize({ startOnLoad: false, securityLevel: "strict", theme: "default" });
  }

  async function renderMermaidBlocks(theme = "default") {
    window.mermaid.initialize({ startOnLoad: false, securityLevel: "strict", theme });
    if (!window.mermaid) return;
    const article = document.querySelector(".markdown-body");
    if (!article) return;

    const blocks = article.querySelectorAll("pre > code.language-mermaid");
    for (const [index, block] of blocks.entries()) {
      const container = document.createElement("div");
      container.className = "mermaid-diagram";
      try {
        const result = await window.mermaid.render("mermaid-diagram-" + Date.now() + "-" + index, block.textContent || "");
        container.innerHTML = result.svg;
        block.parentElement.replaceWith(container);
      } catch (error) {
        console.warn("Unable to render Mermaid diagram", error);
      }
    }
  }

  async function renderMathJax() {
    if (!window.MathJax?.typesetPromise) return;
    const article = document.querySelector(".markdown-body");
    if (!article) return;
    try {
      await window.MathJax.typesetPromise([article]);
    } catch (error) {
      console.warn("Unable to render MathJax formula", error);
    }
  }

  async function api(url, options = {}) {
    const response = await fetch(url, {
      headers: {
        "Content-Type": "application/json",
        ...(options.headers || {}),
      },
      ...options,
    });
    const text = await response.text();
    const data = text ? JSON.parse(text) : {};
    if (!response.ok) {
      throw new Error(data.error || `Request failed: ${response.status}`);
    }
    return data;
  }

  function basename(path) {
    return path.split("/").filter(Boolean).pop() || "";
  }

  function parentPath(path) {
    const parts = path.split("/").filter(Boolean);
    parts.pop();
    return parts.join("/");
  }

  function joinPath(parent, name) {
    return parent ? `${parent}/${name}` : name;
  }

  function normalizeName(input, fallback) {
    const value = (input || "").trim();
    return value || fallback;
  }

  const TreeNode = {
    name: "TreeNode",
    props: {
      node: { type: Object, default: () => ({}) },
      depth: { type: Number, required: true },
      activePath: { type: String, default: "" },
      isExpanded: { type: Function, required: true },
    },
    emits: ["open-file", "toggle-folder", "new-file", "new-folder", "rename", "delete"],
    template: `
      <div v-if="node" class="tree-node-wrap" :style="{ paddingLeft: (8 + depth * 14) + 'px' }">
        <div
          class="tree-row"
          :class="{ active: activePath === node.path }"
          @click="handleRowClick"
        >
          <span class="tree-indent"></span>
          <button
            v-if="node && node.type === 'folder'"
            class="tree-toggle"
            :title="isExpanded(node.path) ? 'Collapse' : 'Expand'"
            @click.stop="emit('toggle-folder', node.path)"
          >
            {{ isExpanded(node.path) ? '▾' : '▸' }}
          </button>
          <span v-else class="tree-indent"></span>
          <div class="tree-label">{{ node.name }}</div>
          <div class="tree-actions">
            <button
              v-if="node && node.type === 'folder'"
              class="tree-action"
              title="New file"
              @click.stop="emit('new-file', node.path)"
            >
              +M
            </button>
            <button
              v-if="node && node.type === 'folder'"
              class="tree-action"
              title="New folder"
              @click.stop="emit('new-folder', node.path)"
            >
              +F
            </button>
            <button class="tree-action" title="Rename" @click.stop="emit('rename', node)">R</button>
            <button class="tree-action" title="Delete" @click.stop="emit('delete', node)">×</button>
          </div>
        </div>
        <div v-if="node && node.type === 'folder' && isExpanded(node.path)" class="folder-children">
          <TreeNode
            v-for="child in ((node && node.children) || []).filter(Boolean)"
            :key="child.path || child.name"
            :node="child"
            :depth="depth + 1"
            :active-path="activePath"
            :is-expanded="isExpanded"
            @open-file="emit('open-file', $event)"
            @toggle-folder="emit('toggle-folder', $event)"
            @new-file="emit('new-file', $event)"
            @new-folder="emit('new-folder', $event)"
            @rename="emit('rename', $event)"
            @delete="emit('delete', $event)"
          />
        </div>
      </div>
    `,
    methods: {
      emit(event, payload) {
        this.$emit(event, payload);
      },
      handleRowClick() {
        if (!this.node) return;
        if (this.node && this.node.type === 'file') {
          this.$emit('open-file', this.node.path);
        } else {
          this.$emit('toggle-folder', this.node.path);
        }
      },
    },
  };

  createApp({
    components: { TreeNode },
    setup() {
      const tree = ref(null);
      const expanded = reactive(new Set(['']));
      const sidebarCollapsed = ref(false);
      const tabs = ref([]);
      const activeTabPath = ref(null);
      const status = ref('');
      const searchQuery = ref('');
      const searchResults = ref([]);
      const searchSubmitted = ref(false);
      const searchBusy = ref(false);
      const currentMode = ref('edit');
      const currentZoom = ref(1);
      const darkMode = ref(false);
      const currentWorkspacePath = ref('');
      const workspaceInput = ref('');
      const workspaces = ref([]);
      const workspaceBusy = ref(false);
      const previewKey = ref(0);
      let restoringState = true;

      const currentTab = computed(() => tabs.value.find((tab) => tab.path === activeTabPath.value) || null);
      const workspaceName = computed(() => tree.value?.root?.name || 'Workspace');
      const zoomLabel = computed(() => `${Math.round(currentZoom.value * 100)}%`);
      const previewHtml = computed(() => {
        const tab = currentTab.value;
        if (!tab) return '';
        return DOMPurify.sanitize(marked.parse(tab.content || ''));
      });
      const previewStyle = computed(() => {
        const scale = currentZoom.value;
        return {
          transform: `scale(${scale})`,
          width: `${100 / scale}%`,
        };
      });

      function setStatus(message) {
        status.value = message;
        if (!message) return;
        window.clearTimeout(setStatus._timer);
        setStatus._timer = window.setTimeout(() => {
          if (status.value === message) {
            status.value = '';
          }
        }, 2500);
      }

      function isExpanded(path) {
        return expanded.has(path);
      }

      function findNode(node, targetPath) {
        if (!node) return null;
        if (node.path === targetPath) return node;
        for (const child of node.children || []) {
          const match = findNode(child, targetPath);
          if (match) return match;
        }
        return null;
      }

      async function loadDirectory(path) {
        const suffix = path ? `?path=${encodeURIComponent(path)}` : "";
        const data = await api(`/api/tree${suffix}`);
        if (!path) {
          tree.value = { root: data.root };
          return data.root;
        }
        const node = findNode(tree.value?.root, path);
        if (!node || node.type !== "folder") return null;
        node.children = data.root.children || [];
        node.loaded = true;
        return node;
      }

      async function ensurePathLoaded(targetPath) {
        if (!tree.value || !targetPath) return;
        const parts = targetPath.split("/").filter(Boolean);
        let current = "";
        for (const part of parts) {
          const next = joinPath(current, part);
          const node = findNode(tree.value.root, next);
          if (!node) return;
          if (node.type !== "folder") return;
          if (!node.loaded) await loadDirectory(next);
          current = next;
        }
      }

      async function toggleFolder(path) {
        if (expanded.has(path)) {
          expanded.delete(path);
          return;
        }
        const node = findNode(tree.value?.root, path);
        if (!node || node.type !== "folder") return;
        if (!node.loaded) {
          node.loading = true;
          try {
            await loadDirectory(path);
          } catch (error) {
            showError(error);
            return;
          } finally {
            node.loading = false;
          }
        }
        expanded.add(path);
      }

      function nodeExists(node, targetPath) {
        return Boolean(findNode(node, targetPath));
      }

      function stateStorageKey() {
        return `mdeditor-state:${window.location.origin}:${currentWorkspacePath.value || workspaceName.value}`;
      }

      function workspaceListKey() {
        return `mdeditor-workspaces:${window.location.origin}`;
      }

      function persistWorkspaceList() {
        try {
          window.localStorage.setItem(workspaceListKey(), JSON.stringify(workspaces.value));
        } catch (error) {
          console.warn("Unable to save workspace list", error);
        }
      }

      function loadWorkspaceList() {
        try {
          const saved = JSON.parse(window.localStorage.getItem(workspaceListKey()) || "[]");
          workspaces.value = Array.isArray(saved) ? saved.filter((item) => typeof item === "string") : [];
        } catch (error) {
          console.warn("Unable to read workspace list", error);
          workspaces.value = [];
        }
        if (currentWorkspacePath.value && !workspaces.value.includes(currentWorkspacePath.value)) {
          workspaces.value = [currentWorkspacePath.value, ...workspaces.value];
          persistWorkspaceList();
        }
      }

      async function loadWorkspaceInfo() {
        const info = await api('/api/workspace');
        currentWorkspacePath.value = info.path;
      }

      function persistState() {
        if (restoringState || !tree.value) return;
        const state = {
          workspace: workspaceName.value,
          activeTabPath: activeTabPath.value,
          mode: currentMode.value,
          theme: darkMode.value ? "dark" : "light",
          tabs: tabs.value.map((tab) => ({ path: tab.path, zoom: tab.zoom })),
        };
        try {
          window.localStorage.setItem(stateStorageKey(), JSON.stringify(state));
        } catch (error) {
          console.warn("Unable to save editor state", error);
        }
      }

      async function restoreState() {
        let saved;
        try {
          saved = JSON.parse(window.localStorage.getItem(stateStorageKey()) || "null");
        } catch (error) {
          console.warn("Unable to read editor state", error);
          return;
        }
        if (!saved || saved.workspace !== workspaceName.value || !Array.isArray(saved.tabs)) return;
        darkMode.value = saved.theme === "dark";
        currentMode.value = saved.mode === "preview"
          ? "preview"
          : (saved.mode === "edit" ? "edit" : (saved.tabs.find((tab) => tab.mode === "preview") ? "preview" : "edit"));

        for (const savedTab of saved.tabs) {
          if (!savedTab || typeof savedTab.path !== "string") continue;
          try {
            await ensurePathLoaded(savedTab.path);
            if (!nodeExists(tree.value.root, savedTab.path)) continue;
            await openFile(savedTab.path);
            const tab = tabs.value.find((item) => item.path === savedTab.path);
            if (tab) {
              tab.zoom = Number.isFinite(savedTab.zoom) ? savedTab.zoom : 1;
            }
          } catch (error) {
            console.warn(`Unable to restore ${savedTab.path}`, error);
          }
        }
        const savedActivePath = saved.activeTabPath;
        if (savedActivePath && tabs.value.some((tab) => tab.path === savedActivePath)) {
          activeTabPath.value = savedActivePath;
          syncTabState(currentTab.value);
        }
      }


      async function switchWorkspace(path) {
        if (!path || path === currentWorkspacePath.value || workspaceBusy.value) return;
        if (tabs.value.some((tab) => tab.dirty) && !confirm("Switch workspace and close unsaved files?")) return;
        persistState();
        workspaceBusy.value = true;
        restoringState = true;
        try {
          const info = await api('/api/workspace', {
            method: 'PUT',
            body: JSON.stringify({ path }),
          });
          currentWorkspacePath.value = info.path;
          if (!workspaces.value.includes(info.path)) {
            workspaces.value = [info.path, ...workspaces.value];
            persistWorkspaceList();
          }
          tabs.value = [];
          activeTabPath.value = null;
          currentMode.value = "edit";
          currentZoom.value = 1;
          searchQuery.value = "";
          searchResults.value = [];
          searchSubmitted.value = false;
          expanded.clear();
          expanded.add("");
          tree.value = null;
          await refreshTree(null);
          await restoreState();
          workspaceInput.value = "";
          setStatus(`Switched to ${info.name}`);
        } finally {
          restoringState = false;
          workspaceBusy.value = false;
          persistState();
        }
      }

      async function addWorkspace() {
        const path = workspaceInput.value.trim();
        if (!path || workspaceBusy.value) return;
        workspaceBusy.value = true;
        let info;
        try {
          info = await api("/api/workspaces", {
            method: "POST",
            body: JSON.stringify({ path }),
          });
          if (!workspaces.value.includes(info.path)) {
            workspaces.value = [...workspaces.value, info.path];
            persistWorkspaceList();
          }
          workspaceInput.value = info.path;
        } finally {
          workspaceBusy.value = false;
        }
        await switchWorkspace(info.path);
      }

      async function removeWorkspace(path) {
        if (path === currentWorkspacePath.value || workspaceBusy.value) return;
        await api('/api/workspaces?path=' + encodeURIComponent(path), { method: 'DELETE' });
        workspaces.value = workspaces.value.filter((item) => item !== path);
        persistWorkspaceList();
      }

      async function searchWorkspace() {
        const query = searchQuery.value.trim();
        if (!query) {
          searchResults.value = [];
          searchSubmitted.value = false;
          return;
        }
        searchBusy.value = true;
        try {
          const data = await api('/api/search?q=' + encodeURIComponent(query));
          searchResults.value = data.results;
          searchSubmitted.value = true;
        } finally {
          searchBusy.value = false;
        }
      }

      async function openSearchResult(result) {
        await openFile(result.path);
      }

      async function refreshTree(selectPath = activeTabPath.value) {
        await loadDirectory("");
        expanded.add("");
        if (selectPath) await ensurePathLoaded(selectPath);
        if (selectPath && !nodeExists(tree.value.root, selectPath) && activeTabPath.value === selectPath) {
          activeTabPath.value = tabs.value[0]?.path || null;
        }
      }

      function syncTabState(tab) {
        if (!tab) return;
        currentZoom.value = tab.zoom;
      }

      async function openFile(path) {
        const existing = tabs.value.find((item) => item.path === path);
        if (existing) {
          activeTabPath.value = path;
          syncTabState(existing);
          return;
        }
        setStatus(`Loading ${path}...`);
        const data = await api(`/api/file?path=${encodeURIComponent(path)}`);
        const tab = {
          path: data.path,
          name: data.name,
          content: data.content,
          dirty: false,
          zoom: 1,
        };
        tabs.value = [...tabs.value, tab];
        activeTabPath.value = tab.path;
        syncTabState(tab);
        setStatus('');
      }

      async function createFile(targetDir) {
        const name = normalizeName(prompt('New markdown file name', 'note.md'), 'note.md');
        const fileName = name.endsWith('.md') ? name : `${name}.md`;
        const relative = joinPath(targetDir, fileName);
        await api('/api/file', {
          method: 'POST',
          body: JSON.stringify({ path: relative, content: '' }),
        });
        await refreshTree(relative);
        await openFile(relative);
      }

      async function createFolder(targetDir) {
        const name = normalizeName(prompt('New folder name'), '');
        if (!name) return;
        const relative = joinPath(targetDir, name);
        await api('/api/folder', {
          method: 'POST',
          body: JSON.stringify({ path: relative }),
        });
        await refreshTree(relative);
      }

      async function renameNode(node) {
        if (!node) return;
        const nextName = normalizeName(prompt('Rename to', node.name), node.name);
        if (nextName === node.name) return;
        const nextPath = joinPath(parentPath(node.path), nextName);
        const endpoint = node && node.type === 'file' ? '/api/file' : '/api/folder';
        await api(endpoint, {
          method: 'PATCH',
          body: JSON.stringify({ path: node.path, new_path: nextPath }),
        });
        if (node && node.type === 'file') {
          const tab = tabs.value.find((item) => item.path === node.path);
          if (tab) {
            tab.path = nextPath;
            tab.name = nextName;
            if (activeTabPath.value === node.path) {
              activeTabPath.value = nextPath;
            }
          }
        } else {
          for (const tab of tabs.value) {
            if (tab.path === node.path || tab.path.startsWith(`${node.path}/`)) {
              tab.path = nextPath + tab.path.slice(node.path.length);
              tab.name = basename(tab.path);
              if (activeTabPath.value && (activeTabPath.value === node.path || activeTabPath.value.startsWith(`${node.path}/`))) {
                activeTabPath.value = nextPath + activeTabPath.value.slice(node.path.length);
              }
            }
          }
        }
        await refreshTree(nextPath);
      }

      async function deleteNode(node) {
        if (!node) return;
        if (!confirm(`Delete ${node.type} "${node.path}"?`)) return;
        const endpoint = node && node.type === 'file' ? '/api/file' : '/api/folder';
        await api(`${endpoint}?path=${encodeURIComponent(node.path)}`, {
          method: 'DELETE',
        });
        tabs.value = tabs.value.filter((tab) => !(tab.path === node.path || tab.path.startsWith(`${node.path}/`)));
        if (activeTabPath.value && (activeTabPath.value === node.path || activeTabPath.value.startsWith(`${node.path}/`))) {
          activeTabPath.value = tabs.value[0]?.path || null;
        }
        await refreshTree();
      }

      async function saveActiveTab() {
        const tab = currentTab.value;
        if (!tab) return;
        await api('/api/file', {
          method: 'PUT',
          body: JSON.stringify({ path: tab.path, content: tab.content }),
        });
        tab.dirty = false;
        setStatus(`Saved ${tab.path}`);
      }

      async function saveAllTabs() {
        const dirtyTabs = tabs.value.filter((tab) => tab.dirty);
        if (!dirtyTabs.length) {
          setStatus("No unsaved files");
          return;
        }
        for (const tab of dirtyTabs) {
          await api("/api/file", {
            method: "PUT",
            body: JSON.stringify({ path: tab.path, content: tab.content }),
          });
          tab.dirty = false;
        }
        setStatus(`Saved ${dirtyTabs.length} file${dirtyTabs.length === 1 ? "" : "s"}`);
      }


      function closeTab(path) {
        const idx = tabs.value.findIndex((item) => item.path === path);
        if (idx === -1) return;
        const tab = tabs.value[idx];
        if (tab.dirty && !confirm(`Close unsaved file "${tab.path}"?`)) return;
        tabs.value.splice(idx, 1);
        if (activeTabPath.value === path) {
          activeTabPath.value = tabs.value[0]?.path || null;
          syncTabState(currentTab.value);
        }
      }

      function activateTab(tab) {
        activeTabPath.value = tab.path;
        syncTabState(tab);
      }

      function toggleTheme() {
        darkMode.value = !darkMode.value;
      }


      function setActivePane(mode) {
        currentMode.value = mode === "preview" ? "preview" : "edit";
      }

      function setZoom(nextZoom) {
        const tab = currentTab.value;
        if (!tab) return;
        const clamped = Math.min(3, Math.max(0.6, Number(nextZoom.toFixed(2))));
        tab.zoom = clamped;
        currentZoom.value = clamped;
      }

      function onEditorInput(event) {
        const tab = currentTab.value;
        if (!tab) return;
        tab.content = event.target.value;
        tab.dirty = true;
      }

      function onWheelPreview(event) {
        if (currentMode.value !== 'preview') return;
        event.preventDefault();
        const direction = event.deltaY > 0 ? -1 : 1;
        setZoom(currentZoom.value + direction * 0.1);
      }

      function showError(error) {
        console.error(error);
        alert(error.message || String(error));
        setStatus(error.message || String(error));
      }

      async function resetWorkspace() {
        if (tabs.value.some((tab) => tab.dirty) && !confirm("Close unsaved files and reset the workspace?")) return;
        tabs.value = [];
        activeTabPath.value = null;
        currentMode.value = "edit";
        darkMode.value = false;
        currentZoom.value = 1;
        searchQuery.value = "";
        searchResults.value = [];
        searchSubmitted.value = false;
        expanded.clear();
        expanded.add("");
        try {
          window.localStorage.removeItem(stateStorageKey());
        } catch (error) {
          console.warn("Unable to clear editor state", error);
        }
        await refreshTree(null);
        setStatus("Workspace reset");
      }


      function handleGlobalKeydown(event) {
        if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
          const tab = currentTab.value;
          if (tab) {
            event.preventDefault();
            saveActiveTab().catch(showError);
          }
        }
      }

      watch([activeTabPath, tabs, currentMode, darkMode], persistState, { deep: true });


      watch(activeTabPath, () => {
        if (currentTab.value) {
          syncTabState(currentTab.value);
        }
      });

      watch([() => currentTab.value?.content, currentMode, darkMode], async () => {
        if (currentMode.value === "preview") {
          previewKey.value += 1;
          await nextTick();
          await renderMermaidBlocks(darkMode.value ? "dark" : "default");
          await renderMathJax();
        }
      });

      onMounted(async () => {
        await loadWorkspaceInfo();
        loadWorkspaceList();
        await refreshTree();
        await restoreState();
        restoringState = false;
        persistState();
        setStatus('Ready');
        window.addEventListener('keydown', handleGlobalKeydown);
      });

      return {
        tree,
        tabs,
        sidebarCollapsed,
        activeTabPath,
        status,
        searchQuery,
        searchResults,
        searchSubmitted,
        searchBusy,
        currentMode,
        darkMode,
        currentWorkspacePath,
        workspaceInput,
        workspaces,
        workspaceBusy,
        currentTab,
        workspaceName,
        zoomLabel,
        previewHtml,
        previewStyle,
        previewKey,
        isExpanded,
        toggleFolder,
        refreshTree,
        resetWorkspace,
        switchWorkspace,
        addWorkspace,
        removeWorkspace,
        searchWorkspace,
        openSearchResult,
        openFile,
        createFile,
        createFolder,
        renameNode,
        deleteNode,
        saveActiveTab,
        saveAllTabs,
        closeTab,
        activateTab,
        setActivePane,
        toggleTheme,
        setZoom,
        onEditorInput,
        onWheelPreview,
        showError,
      };
    },
    template: `
      <div class="shell" :class="{ 'sidebar-collapsed': sidebarCollapsed, dark: darkMode }">
        <aside class="sidebar">
          <div class="sidebar-header">
            <button :title="sidebarCollapsed ? 'Expand navigation' : 'Collapse navigation'" @click="sidebarCollapsed = !sidebarCollapsed">{{ sidebarCollapsed ? '»' : '«' }}</button>
            <div class="sidebar-title">{{ workspaceName }}</div>
            <div class="spacer"></div>
            <div class="sidebar-actions">
              <button class="ghost" title="New Markdown file" @click="createFile('')">+M</button>
              <button class="ghost" title="New folder" @click="createFolder('')">+F</button>
              <button class="ghost" title="Refresh file tree" @click="refreshTree().catch(showError)">↻</button>
            </div>
          </div>
          <div class="sidebar-body">
            <div class="workspace-panel">
              <div class="workspace-panel-header">
                <span>Workspaces</span>
                <span v-if="workspaceBusy" class="status">...</span>
              </div>
              <select
                class="workspace-dropdown"
                :value="currentWorkspacePath"
                :disabled="workspaceBusy"
                title="Switch workspace"
                aria-label="Switch workspace"
                @change="switchWorkspace($event.target.value).catch(showError)"
              >
                <option v-for="workspace in workspaces" :key="workspace" :value="workspace">{{ workspace }}</option>
              </select>
              <div class="workspace-add">
                <input
                  v-model="workspaceInput"
                  class="search-input"
                  type="text"
                  placeholder="/absolute/workspace/path"
                  aria-label="Add workspace directory"
                  @keydown.enter="addWorkspace().catch(showError)"
                />
                <button class="ghost search-button" title="Add workspace" @click="addWorkspace().catch(showError)">+</button>
              </div>
            </div>
            <div class="search-panel">
              <div class="search-row">
                <input
                  v-model="searchQuery"
                  class="search-input"
                  type="search"
                  placeholder="Search markdown..."
                  aria-label="Search markdown content"
                  @keydown.enter="searchWorkspace().catch(showError)"
                />
                <button class="ghost search-button" title="Search content" @click="searchWorkspace().catch(showError)">{{ searchBusy ? "..." : "⌕" }}</button>
              </div>
              <div v-if="searchSubmitted" class="search-summary">{{ searchResults.length }} result{{ searchResults.length === 1 ? "" : "s" }}</div>
              <div v-if="searchSubmitted && !searchResults.length" class="search-empty">No matches</div>
              <button
                v-for="result in searchResults"
                :key="result.path + ':' + result.line"
                class="search-result" :title="'Open ' + result.path + ' at line ' + result.line"
                @click="openSearchResult(result).catch(showError)"
              >
                <span class="search-result-path">{{ result.path }}:{{ result.line }}</span>
                <span class="search-result-text">{{ result.text }}</span>
              </button>
            </div>
            <div class="tree" data-tree>
              <div v-if="!tree" class="status">Loading...</div>
              <template v-else>
                <TreeNode
                  v-for="child in tree.root.children || []"
                  :key="child.path || child.name"
                  :node="child"
                  :depth="0"
                  :active-path="activeTabPath || ''"
                  :is-expanded="isExpanded"
                  @open-file="openFile"
                  @toggle-folder="toggleFolder"
                  @new-file="createFile"
                  @new-folder="createFolder"
                  @rename="renameNode"
                  @delete="deleteNode"
                />
              </template>
            </div>
          </div>
        </aside>
        <main class="workspace">
          <div class="editor-header">
            <div class="workspace-title">Markdown Editor</div>
            <span v-if="currentTab" class="active-file-name" :title="currentTab.path">{{ currentTab.name }}</span>
            <div class="spacer"></div>
            <div class="status">{{ status }}</div>
            <div class="pane-toggle">
              <button :class="{ active: currentMode === 'edit' }" @click="setActivePane('edit' )">Edit</button>
              <button :class="{ active: currentMode === 'preview' }" @click="setActivePane('preview' )">Preview</button>
            </div>
            <button class="primary" @click="saveActiveTab().catch(showError)">Save</button>
            <button class="ghost" title="Save all edited files" @click="saveAllTabs().catch(showError)">Save All</button>
            <button class="ghost" title="Reset workspace" @click="resetWorkspace().catch(showError)">Reset</button>
            <button class="ghost" :title="darkMode ? 'Switch to light mode' : 'Switch to dark mode'" @click="toggleTheme">{{ darkMode ? "☀" : "☾" }}</button>
          </div>
          <div class="tab-bar">
            <template v-if="tabs.length">
              <div
                v-for="tab in tabs"
                :key="tab.path"
                class="tab"
                :class="{ active: tab.path === activeTabPath }"
                @click="activateTab(tab)"
              >
                <span class="label">{{ tab.name }}</span>
                <span v-if="tab.dirty" class="dirty">•</span>
                <button class="tab-close ghost" @click.stop="closeTab(tab.path)">×</button>
              </div>
            </template>
            <template v-else>
              <div class="status">No files open. Use the tree to open a .md file.</div>
            </template>
          </div>
          <div class="tab-content">
            <div class="editor-stage" :class="{ hidden: !currentTab || currentMode !== 'edit' }">
              <textarea
                v-if="currentTab"
                class="editor"
                spellcheck="false"
                :value="currentTab.content"
                @input="onEditorInput"
              ></textarea>
              <div v-else class="empty-state">
                <div class="card">Open a markdown file from the tree.</div>
              </div>
            </div>
            <div class="preview-stage" :class="{ hidden: !currentTab || currentMode !== 'preview' }">
              <div v-if="currentTab" class="preview-body" :style="previewStyle">
                <article :key="previewKey" class="markdown-body" v-html="previewHtml"></article>
              </div>
            </div>
          </div>
        </main>
      </div>
    `,
  }).mount('#app');
})();
