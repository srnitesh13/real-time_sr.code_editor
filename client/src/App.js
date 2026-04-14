import React, { useEffect, useRef, useCallback, useState } from "react";
import { io } from "socket.io-client";
import Editor from "@monaco-editor/react";
import "./App.css";

const socket = io("http://localhost:5000");

const LANG_MAP = {
  js: "javascript",
  ts: "typescript",
  py: "python",
  html: "html",
  css: "css",
  json: "json",
  md: "markdown",
  cpp: "cpp",
  java: "java",
  go: "go",
  rs: "rust",
};

const LANGUAGE_OPTIONS = [
  { label: "JavaScript", value: "javascript" },
  { label: "TypeScript", value: "typescript" },
  { label: "Python", value: "python" },
  { label: "HTML", value: "html" },
  { label: "CSS", value: "css" },
  { label: "JSON", value: "json" },
  { label: "Markdown", value: "markdown" },
  { label: "C++", value: "cpp" },
  { label: "Java", value: "java" },
  { label: "Go", value: "go" },
  { label: "Rust", value: "rust" },
];

function getExt(filename) {
  return filename.split(".").pop().toLowerCase();
}
function getLang(filename) {
  return LANG_MAP[getExt(filename)] || "plaintext";
}
function getInitial(name) {
  return name ? name.slice(0, 2).toUpperCase() : "?";
}
function timeStr(ts) {
  const d = new Date(ts);
  return d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}
function fileIcon(filename) {
  const ext = getExt(filename);
  const colors = {
    js: "#f0db4f",
    ts: "#3178c6",
    py: "#3572A5",
    html: "#e44d26",
    css: "#264de4",
    json: "#cbcb41",
    md: "#519aba",
    cpp: "#00599c",
    java: "#b07219",
    go: "#00acd7",
    rs: "#dea584",
  };
  return colors[ext] || "#7d8590";
}

export default function App() {
  // ── Auth / join state ───────────────────────────────────────
  const [page, setPage] = useState("landing"); // landing | editor
  const [roomId, setRoomId] = useState("");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [joinError, setJoinError] = useState("");
  const [myColor, setMyColor] = useState("#60a5fa");

  // ── Room state ──────────────────────────────────────────────
  const [users, setUsers] = useState([]);
  const [files, setFiles] = useState({ "main.js": "" });
  const [activeFile, setActiveFile] = useState("main.js");
  const [chat, setChat] = useState([]);
  const [chatInput, setChatInput] = useState("");
  const [copied, setCopied] = useState(false);
  const [connectionStatus, setConnectionStatus] = useState("connecting");

  // ── UI toggles ──────────────────────────────────────────────
  const [sidebarTab, setSidebarTab] = useState("files"); // files | users | chat
  const [showNewFile, setShowNewFile] = useState(false);
  const [newFileName, setNewFileName] = useState("");
  const [chatUnread, setChatUnread] = useState(0);

  // ── Refs ────────────────────────────────────────────────────
  const editorRef = useRef(null);
  const monacoRef = useRef(null);
  const roomIdRef = useRef("");
  const activeFileRef = useRef("main.js");
  const isIncoming = useRef(false);
  const cursorsRef = useRef({}); // socketId -> { decorations, widget }
  const chatEndRef = useRef(null);

  useEffect(() => {
    roomIdRef.current = roomId;
  }, [roomId]);
  useEffect(() => {
    activeFileRef.current = activeFile;
  }, [activeFile]);

  // ── Socket connection status ────────────────────────────────
  useEffect(() => {
    socket.on("connect", () => setConnectionStatus("connected"));
    socket.on("disconnect", () => setConnectionStatus("disconnected"));
    return () => {
      socket.off("connect");
      socket.off("disconnect");
    };
  }, []);

  // ── Socket events ───────────────────────────────────────────
  useEffect(() => {
    socket.on("join-ok", ({ files: f, chat: c, color }) => {
      setFiles(f);
      setChat(c);
      setMyColor(color);
      setPage("editor");
    });

    socket.on("join-error", (msg) => setJoinError(msg));

    socket.on("room-users", (list) => setUsers(list));

    socket.on("room-files", (f) => {
      setFiles(f);
      // If active file was deleted, switch to first available
      setActiveFile((cur) => (f[cur] !== undefined ? cur : Object.keys(f)[0]));
    });

    socket.on("code-update", ({ filename, code }) => {
      setFiles((prev) => ({ ...prev, [filename]: code }));
      if (filename === activeFileRef.current && editorRef.current) {
        isIncoming.current = true;
        const model = editorRef.current.getModel();
        const pos = editorRef.current.getPosition();
        model.setValue(code);
        if (pos) editorRef.current.setPosition(pos);
      }
    });

    // ── Cursor tracking ───────────────────────────────────────
    socket.on(
      "cursor-update",
      ({ socketId, username: uname, color, filename, position, selection }) => {
        if (!editorRef.current || !monacoRef.current) return;
        if (filename !== activeFileRef.current) return;

        const monaco = monacoRef.current;
        const editor = editorRef.current;

        // Remove old decorations for this user
        if (cursorsRef.current[socketId]?.decorations) {
          editor.deltaDecorations(cursorsRef.current[socketId].decorations, []);
        }
        // Remove old widget
        if (cursorsRef.current[socketId]?.widget) {
          editor.removeContentWidget(cursorsRef.current[socketId].widget);
        }

        const newDecorations = [];

        // Cursor line decoration
        if (position) {
          newDecorations.push({
            range: new monaco.Range(
              position.lineNumber,
              position.column,
              position.lineNumber,
              position.column + 1,
            ),
            options: {
              className: "remote-cursor",
              afterContentClassName: "remote-cursor-line",
              stickiness:
                monaco.editor.TrackedRangeStickiness
                  .NeverGrowsWhenTypingAtEdges,
            },
          });
        }

        // Selection decoration
        if (
          selection &&
          (selection.startLineNumber !== selection.endLineNumber ||
            selection.startColumn !== selection.endColumn)
        ) {
          newDecorations.push({
            range: new monaco.Range(
              selection.startLineNumber,
              selection.startColumn,
              selection.endLineNumber,
              selection.endColumn,
            ),
            options: {
              className: "remote-selection",
              stickiness:
                monaco.editor.TrackedRangeStickiness
                  .NeverGrowsWhenTypingAtEdges,
            },
          });
        }

        const decorationIds = editor.deltaDecorations([], newDecorations);

        // Username label widget
        const widget = {
          getId: () => `cursor-label-${socketId}`,
          getDomNode: () => {
            const node = document.createElement("div");
            node.className = "cursor-label";
            node.style.background = color;
            node.style.color = "#0d1117";
            node.textContent = uname;
            return node;
          },
          getPosition: () =>
            position
              ? {
                  position: {
                    lineNumber: position.lineNumber,
                    column: position.column,
                  },
                  preference: [
                    monaco.editor.ContentWidgetPositionPreference.ABOVE,
                    monaco.editor.ContentWidgetPositionPreference.BELOW,
                  ],
                }
              : null,
        };

        editor.addContentWidget(widget);

        cursorsRef.current[socketId] = { decorations: decorationIds, widget };

        // Auto-remove label after 3s of inactivity
        if (cursorsRef.current[socketId].timeout)
          clearTimeout(cursorsRef.current[socketId].timeout);
        cursorsRef.current[socketId].timeout = setTimeout(() => {
          if (cursorsRef.current[socketId]) {
            editor.deltaDecorations(
              cursorsRef.current[socketId].decorations || [],
              [],
            );
            editor.removeContentWidget(widget);
            delete cursorsRef.current[socketId];
          }
        }, 3000);
      },
    );

    socket.on("cursor-remove", (socketId) => {
      if (cursorsRef.current[socketId]) {
        if (editorRef.current) {
          editorRef.current.deltaDecorations(
            cursorsRef.current[socketId].decorations || [],
            [],
          );
          if (cursorsRef.current[socketId].widget) {
            editorRef.current.removeContentWidget(
              cursorsRef.current[socketId].widget,
            );
          }
        }
        delete cursorsRef.current[socketId];
      }
    });

    socket.on("chat-message", (msg) => {
      setChat((prev) => [...prev, msg]);
      setChatUnread((n) => n + 1);
    });

    return () => {
      socket.off("join-ok");
      socket.off("join-error");
      socket.off("room-users");
      socket.off("room-files");
      socket.off("code-update");
      socket.off("cursor-update");
      socket.off("cursor-remove");
      socket.off("chat-message");
    };
  }, []);

  // Clear unread when chat tab open
  useEffect(() => {
    if (sidebarTab === "chat") setChatUnread(0);
  }, [sidebarTab]);

  // Auto-scroll chat
  useEffect(() => {
    chatEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [chat]);

  // Reconnect handler
  useEffect(() => {
    const onReconnect = () => {
      const id = roomIdRef.current.trim();
      if (id) socket.emit("join-room", { roomId: id, username, password });
    };
    socket.io.on("reconnect", onReconnect);
    return () => socket.io.off("reconnect", onReconnect);
  }, [username, password]);

  // ── Editor mount ────────────────────────────────────────────
  const handleMount = useCallback((editor, monaco) => {
    editorRef.current = editor;
    monacoRef.current = monaco;

    // Inject cursor CSS into Monaco's shadow
    const style = document.createElement("style");
    style.textContent = `
      .remote-cursor { border-left: 2px solid var(--cursor-color, #60a5fa); }
      .remote-selection { background: rgba(96,165,250,0.18); }
      .cursor-label {
        font-family: 'Outfit', sans-serif;
        font-size: 10px; font-weight: 600;
        padding: 1px 5px; border-radius: 3px;
        pointer-events: none; white-space: nowrap;
        position: absolute; top: -18px; z-index: 100;
      }
    `;
    editor.getDomNode()?.appendChild(style);

    // Track cursor moves
    editor.onDidChangeCursorPosition((e) => {
      const sel = editor.getSelection();
      socket.emit("cursor-move", {
        roomId: roomIdRef.current,
        filename: activeFileRef.current,
        position: {
          lineNumber: e.position.lineNumber,
          column: e.position.column,
        },
        selection: sel
          ? {
              startLineNumber: sel.startLineNumber,
              startColumn: sel.startColumn,
              endLineNumber: sel.endLineNumber,
              endColumn: sel.endColumn,
            }
          : null,
      });
    });
  }, []);

  // ── Code change ─────────────────────────────────────────────
  const handleChange = useCallback((value) => {
    if (isIncoming.current) {
      isIncoming.current = false;
      return;
    }
    setFiles((prev) => ({ ...prev, [activeFileRef.current]: value }));
    socket.emit("code-change", {
      roomId: roomIdRef.current,
      filename: activeFileRef.current,
      code: value,
    });
  }, []);

  // ── Switch file ──────────────────────────────────────────────
  const switchFile = (filename) => {
    setActiveFile(filename);
    activeFileRef.current = filename;
    if (editorRef.current) {
      isIncoming.current = true;
      editorRef.current.getModel()?.setValue(files[filename] || "");
    }
  };

  // ── Join ────────────────────────────────────────────────────
  const joinRoom = () => {
    const id = roomId.trim();
    const name = username.trim() || `User_${Math.floor(Math.random() * 999)}`;
    if (!id) return;
    setJoinError("");
    setUsername(name);
    socket.emit("join-room", {
      roomId: id,
      username: name,
      password: password.trim(),
    });
  };

  // ── Create file ─────────────────────────────────────────────
  const createFile = () => {
    const name = newFileName.trim();
    if (!name) return;
    const fn = name.includes(".") ? name : `${name}.js`;
    socket.emit("create-file", { roomId, filename: fn });
    setNewFileName("");
    setShowNewFile(false);
    setTimeout(() => switchFile(fn), 300);
  };

  // ── Delete file ─────────────────────────────────────────────
  const deleteFile = (filename, e) => {
    e.stopPropagation();
    if (Object.keys(files).length <= 1) return;
    socket.emit("delete-file", { roomId, filename });
    if (activeFile === filename)
      switchFile(Object.keys(files).find((f) => f !== filename));
  };

  // ── Export / Save ────────────────────────────────────────────
  const exportFile = () => {
    const code = files[activeFile] || "";
    const blob = new Blob([code], { type: "text/plain" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = activeFile;
    a.click();
    URL.revokeObjectURL(url);
  };

  const exportAll = () => {
    // Export all files as a single zip-like text bundle
    const content = Object.entries(files)
      .map(
        ([name, code]) =>
          `${"=".repeat(60)}\n// FILE: ${name}\n${"=".repeat(60)}\n${code}`,
      )
      .join("\n\n");
    const blob = new Blob([content], { type: "text/plain" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `srcodeshare-${roomId}.txt`;
    a.click();
    URL.revokeObjectURL(url);
  };

  // ── Copy room ID ─────────────────────────────────────────────
  const copyRoomId = () => {
    navigator.clipboard.writeText(roomId);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  // ── Send chat ────────────────────────────────────────────────
  const sendChat = () => {
    if (!chatInput.trim()) return;
    socket.emit("chat-send", { roomId, text: chatInput.trim() });
    setChatInput("");
  };

  // ════════════════════════════════════════════════════════════
  // LANDING PAGE
  // ════════════════════════════════════════════════════════════
  if (page === "landing") {
    return (
      <div className="landing">
        <div className="landing-bg">
          <div className="grid-overlay" />
          <div className="glow glow-1" />
          <div className="glow glow-2" />
        </div>
        <div className="landing-card">
          <div className="card-accent" />
          <div className="landing-logo">
            <div className="logo-icon">
              <svg width="28" height="28" viewBox="0 0 28 28" fill="none">
                <path
                  d="M4 8L14 4L24 8V14C24 19.5 19.5 23.5 14 25C8.5 23.5 4 19.5 4 14V8Z"
                  stroke="#60a5fa"
                  strokeWidth="1.5"
                  fill="none"
                />
                <path
                  d="M10 14L13 17L18 11"
                  stroke="#60a5fa"
                  strokeWidth="1.5"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
            </div>
            <div>
              <h1 className="landing-title">
                SrCode<span>Share</span>
              </h1>
              <p className="landing-subtitle">
                Real-time collaborative editing
              </p>
            </div>
          </div>

          <div className="feature-pills">
            {["Live cursors", "Multi-file", "Chat", "Auth", "Export"].map(
              (f) => (
                <span key={f} className="pill">
                  {f}
                </span>
              ),
            )}
          </div>

          <div className="landing-form">
            <div className="form-row">
              <div className="form-group">
                <label className="form-label">Your Name</label>
                <input
                  className="form-input"
                  placeholder="e.g. Rahul"
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  onKeyDown={(e) => e.key === "Enter" && joinRoom()}
                />
              </div>
              <div className="form-group">
                <label className="form-label">Room ID</label>
                <input
                  className="form-input"
                  placeholder="e.g. room-42"
                  value={roomId}
                  onChange={(e) => setRoomId(e.target.value)}
                  onKeyDown={(e) => e.key === "Enter" && joinRoom()}
                />
              </div>
            </div>

            <div className="form-group">
              <label className="form-label">
                Room Password{" "}
                <span className="form-optional">
                  (optional — set on first join)
                </span>
              </label>
              <input
                className="form-input"
                type="password"
                placeholder="Leave blank for public room"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                onKeyDown={(e) => e.key === "Enter" && joinRoom()}
              />
            </div>

            {joinError && <div className="join-error">⚠ {joinError}</div>}

            <button
              className="join-btn"
              onClick={joinRoom}
              disabled={!roomId.trim()}
            >
              <span>Enter Room</span>
              <svg width="16" height="16" viewBox="0 0 16 16" fill="none">
                <path
                  d="M3 8H13M9 4L13 8L9 12"
                  stroke="currentColor"
                  strokeWidth="1.5"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
            </button>
            <p className="landing-hint">
              Creating a new room? Set a password to keep it private.
            </p>
          </div>
        </div>
      </div>
    );
  }

  // ════════════════════════════════════════════════════════════
  // EDITOR PAGE
  // ════════════════════════════════════════════════════════════
  return (
    <div className="app">
      {/* ── Top Bar ── */}
      <header className="topbar">
        <div className="topbar-left">
          <div className="topbar-logo">
            <svg width="16" height="16" viewBox="0 0 28 28" fill="none">
              <path
                d="M4 8L14 4L24 8V14C24 19.5 19.5 23.5 14 25C8.5 23.5 4 19.5 4 14V8Z"
                stroke="#60a5fa"
                strokeWidth="1.5"
                fill="none"
              />
              <path
                d="M10 14L13 17L18 11"
                stroke="#60a5fa"
                strokeWidth="1.5"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
            <span className="topbar-name">
              SrCode<em>Share</em>
            </span>
          </div>
          <div className="breadcrumb">
            <span className="bc-sep">/</span>
            <span className="bc-room">{roomId}</span>
            <span className="bc-sep">/</span>
            <span className="bc-file">{activeFile}</span>
          </div>
        </div>

        <div className="topbar-right">
          <div
            className={`status-dot s-${connectionStatus}`}
            title={connectionStatus}
          />

          <button
            className="tb-btn"
            onClick={exportFile}
            title="Export current file"
          >
            <svg width="13" height="13" viewBox="0 0 16 16" fill="none">
              <path
                d="M8 2v8M4 7l4 4 4-4"
                stroke="currentColor"
                strokeWidth="1.4"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
              <path
                d="M2 12h12"
                stroke="currentColor"
                strokeWidth="1.4"
                strokeLinecap="round"
              />
            </svg>
            Export
          </button>

          <button
            className="tb-btn"
            onClick={exportAll}
            title="Export all files"
          >
            <svg width="13" height="13" viewBox="0 0 16 16" fill="none">
              <rect
                x="2"
                y="2"
                width="12"
                height="12"
                rx="2"
                stroke="currentColor"
                strokeWidth="1.2"
                fill="none"
              />
              <path
                d="M5 8h6M8 5v6"
                stroke="currentColor"
                strokeWidth="1.2"
                strokeLinecap="round"
              />
            </svg>
            All Files
          </button>

          <button className="tb-btn copy-btn" onClick={copyRoomId}>
            {copied ? (
              <>
                <svg width="13" height="13" viewBox="0 0 16 16" fill="none">
                  <path
                    d="M3 8L6.5 11.5L13 5"
                    stroke="#34d399"
                    strokeWidth="1.4"
                    strokeLinecap="round"
                  />
                </svg>{" "}
                Copied!
              </>
            ) : (
              <>
                <svg width="13" height="13" viewBox="0 0 16 16" fill="none">
                  <rect
                    x="5"
                    y="5"
                    width="8"
                    height="8"
                    rx="1.5"
                    stroke="currentColor"
                    strokeWidth="1.2"
                  />
                  <path
                    d="M11 5V3.5A1.5 1.5 0 0 0 9.5 2h-6A1.5 1.5 0 0 0 2 3.5v6A1.5 1.5 0 0 0 3.5 11H5"
                    stroke="currentColor"
                    strokeWidth="1.2"
                  />
                </svg>{" "}
                Copy Room ID
              </>
            )}
          </button>

          <div
            className="my-avatar"
            style={{ background: myColor }}
            title={username}
          >
            {getInitial(username)}
          </div>
        </div>
      </header>

      <div className="workspace">
        {/* ── Sidebar ── */}
        <aside className="sidebar">
          {/* Icon rail */}
          <div className="sidebar-rail">
            {[
              {
                id: "files",
                label: "Files",
                icon: (
                  <svg width="18" height="18" viewBox="0 0 24 24" fill="none">
                    <path
                      d="M3 7C3 5.9 3.9 5 5 5H10L12 7H19C20.1 7 21 7.9 21 9V17C21 18.1 20.1 19 19 19H5C3.9 19 3 18.1 3 17V7Z"
                      stroke="currentColor"
                      strokeWidth="1.4"
                      fill="none"
                    />
                  </svg>
                ),
              },
              {
                id: "users",
                label: "Users",
                icon: (
                  <svg width="18" height="18" viewBox="0 0 24 24" fill="none">
                    <circle
                      cx="9"
                      cy="7"
                      r="3"
                      stroke="currentColor"
                      strokeWidth="1.4"
                    />
                    <path
                      d="M3 20c0-3.3 2.7-6 6-6s6 2.7 6 6"
                      stroke="currentColor"
                      strokeWidth="1.4"
                      strokeLinecap="round"
                    />
                    <circle
                      cx="17"
                      cy="8"
                      r="2.5"
                      stroke="currentColor"
                      strokeWidth="1.2"
                    />
                    <path
                      d="M17 14c1.7 0 4 .8 4 3"
                      stroke="currentColor"
                      strokeWidth="1.2"
                      strokeLinecap="round"
                    />
                  </svg>
                ),
              },
              {
                id: "chat",
                label: "Chat",
                icon: (
                  <svg width="18" height="18" viewBox="0 0 24 24" fill="none">
                    <path
                      d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"
                      stroke="currentColor"
                      strokeWidth="1.4"
                      fill="none"
                    />
                  </svg>
                ),
                badge: chatUnread,
              },
            ].map(({ id, icon, badge }) => (
              <button
                key={id}
                className={`rail-btn ${sidebarTab === id ? "active" : ""}`}
                onClick={() => setSidebarTab(id)}
                title={id}
              >
                {icon}
                {badge > 0 && (
                  <span className="rail-badge">{badge > 9 ? "9+" : badge}</span>
                )}
              </button>
            ))}
          </div>

          {/* Panel */}
          <div className="sidebar-panel">
            {/* ── FILES TAB ── */}
            {sidebarTab === "files" && (
              <div className="panel-content">
                <div className="panel-header">
                  <span>EXPLORER</span>
                  <button
                    className="icon-action"
                    onClick={() => setShowNewFile((v) => !v)}
                    title="New file"
                  >
                    <svg width="13" height="13" viewBox="0 0 16 16" fill="none">
                      <path
                        d="M8 2v12M2 8h12"
                        stroke="currentColor"
                        strokeWidth="1.5"
                        strokeLinecap="round"
                      />
                    </svg>
                  </button>
                </div>

                {showNewFile && (
                  <div className="new-file-row">
                    <input
                      className="new-file-input"
                      placeholder="filename.js"
                      value={newFileName}
                      onChange={(e) => setNewFileName(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") createFile();
                        if (e.key === "Escape") setShowNewFile(false);
                      }}
                      autoFocus
                    />
                    <button className="new-file-ok" onClick={createFile}>
                      ✓
                    </button>
                  </div>
                )}

                <div className="file-list">
                  {Object.keys(files).map((fn) => (
                    <div
                      key={fn}
                      className={`file-item ${fn === activeFile ? "active" : ""}`}
                      onClick={() => switchFile(fn)}
                    >
                      <span
                        className="file-dot"
                        style={{ background: fileIcon(fn) }}
                      />
                      <span className="file-name">{fn}</span>
                      {Object.keys(files).length > 1 && (
                        <button
                          className="file-del"
                          onClick={(e) => deleteFile(fn, e)}
                          title="Delete file"
                        >
                          ×
                        </button>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* ── USERS TAB ── */}
            {sidebarTab === "users" && (
              <div className="panel-content">
                <div className="panel-header">
                  <span>LIVE USERS</span>
                  <span className="user-count-badge">{users.length || 1}</span>
                </div>
                <div className="user-list">
                  <div className="user-item self">
                    <div className="avatar" style={{ background: myColor }}>
                      {getInitial(username)}
                    </div>
                    <div className="user-info">
                      <span className="user-name">
                        {username} <em>(you)</em>
                      </span>
                      <span className="user-status">
                        <span className="ping" />
                        editing
                      </span>
                    </div>
                  </div>
                  {users
                    .filter((u) => u.socketId !== socket.id)
                    .map((u) => (
                      <div className="user-item" key={u.socketId}>
                        <div className="avatar" style={{ background: u.color }}>
                          {getInitial(u.username)}
                        </div>
                        <div className="user-info">
                          <span className="user-name">{u.username}</span>
                          <span className="user-status">
                            <span className="ping" />
                            online
                          </span>
                        </div>
                      </div>
                    ))}
                </div>
                <div className="room-card">
                  <div className="rc-row">
                    <span>Room</span>
                    <strong>{roomId}</strong>
                  </div>
                  <div className="rc-row">
                    <span>Password</span>
                    <strong>{password ? "Protected 🔒" : "Public 🌐"}</strong>
                  </div>
                  <div className="rc-row">
                    <span>Members</span>
                    <strong>{users.length || 1}</strong>
                  </div>
                  <div className="rc-row">
                    <span>Files</span>
                    <strong>{Object.keys(files).length}</strong>
                  </div>
                </div>
              </div>
            )}

            {/* ── CHAT TAB ── */}
            {sidebarTab === "chat" && (
              <div className="panel-content chat-panel">
                <div className="panel-header">
                  <span>TEAM CHAT</span>
                </div>
                <div className="chat-messages">
                  {chat.map((msg, i) =>
                    msg.type === "system" ? (
                      <div key={i} className="chat-sys">
                        {msg.text}
                      </div>
                    ) : (
                      <div
                        key={i}
                        className={`chat-msg ${msg.socketId === socket.id ? "mine" : ""}`}
                      >
                        {msg.socketId !== socket.id && (
                          <div
                            className="chat-avatar"
                            style={{ background: msg.color }}
                          >
                            {getInitial(msg.username)}
                          </div>
                        )}
                        <div className="chat-bubble">
                          {msg.socketId !== socket.id && (
                            <span
                              className="chat-name"
                              style={{ color: msg.color }}
                            >
                              {msg.username}
                            </span>
                          )}
                          <span className="chat-text">{msg.text}</span>
                          <span className="chat-time">{timeStr(msg.ts)}</span>
                        </div>
                      </div>
                    ),
                  )}
                  <div ref={chatEndRef} />
                </div>
                <div className="chat-input-row">
                  <input
                    className="chat-input"
                    placeholder="Message..."
                    value={chatInput}
                    onChange={(e) => setChatInput(e.target.value)}
                    onKeyDown={(e) => e.key === "Enter" && sendChat()}
                  />
                  <button className="chat-send" onClick={sendChat}>
                    <svg width="14" height="14" viewBox="0 0 16 16" fill="none">
                      <path
                        d="M14 2L2 7l5 2 2 5 5-12z"
                        stroke="currentColor"
                        strokeWidth="1.3"
                        strokeLinejoin="round"
                        fill="none"
                      />
                    </svg>
                  </button>
                </div>
              </div>
            )}
          </div>
        </aside>

        {/* ── Editor Area ── */}
        <main className="editor-area">
          {/* Tab bar */}
          <div className="tab-bar">
            {Object.keys(files).map((fn) => (
              <div
                key={fn}
                className={`tab ${fn === activeFile ? "active" : ""}`}
                onClick={() => switchFile(fn)}
              >
                <span
                  className="tab-dot"
                  style={{ background: fileIcon(fn) }}
                />
                <span>{fn}</span>
                {fn === activeFile && <span className="tab-unsaved" />}
              </div>
            ))}
          </div>

          {/* Monaco */}
          <div className="editor-wrap">
            <Editor
              height="100%"
              theme="vs-dark"
              language={getLang(activeFile)}
              value={files[activeFile] || ""}
              onMount={handleMount}
              onChange={handleChange}
              options={{
                fontSize: 14,
                fontFamily:
                  "'JetBrains Mono','Fira Code','Cascadia Code',monospace",
                fontLigatures: true,
                minimap: { enabled: true },
                scrollBeyondLastLine: false,
                wordWrap: "on",
                lineNumbers: "on",
                renderLineHighlight: "gutter",
                cursorBlinking: "smooth",
                cursorSmoothCaretAnimation: "on",
                smoothScrolling: true,
                padding: { top: 12, bottom: 12 },
                bracketPairColorization: { enabled: true },
              }}
            />
          </div>

          {/* Status bar */}
          <div className="statusbar">
            <div className="sb-left">
              <span className="sb-item">⎇ main</span>
              <span className="sb-item">SrCodeShare</span>
            </div>
            <div className="sb-right">
              <span className="sb-item">
                {getLang(activeFile).toUpperCase()}
              </span>
              <span className="sb-item">UTF-8</span>
              <span className={`sb-item sb-conn sb-${connectionStatus}`}>
                ● {connectionStatus}
              </span>
            </div>
          </div>
        </main>
      </div>
    </div>
  );
}
