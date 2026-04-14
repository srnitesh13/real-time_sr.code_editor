const express = require("express");
const http = require("http");
const { Server } = require("socket.io");
const cors = require("cors");

const app = express();
app.use(cors());
app.use(express.json());

const server = http.createServer(app);
const io = new Server(server, { cors: { origin: "*" } });

// roomId -> { password, users: Map<socketId,{username,color}>, files: Map<filename,code>, chat:[] }
const rooms = new Map();

const AVATAR_COLORS = [
  "#60a5fa",
  "#a78bfa",
  "#34d399",
  "#f472b6",
  "#fb923c",
  "#facc15",
  "#38bdf8",
  "#e879f9",
];

function broadcastUsers(roomId) {
  const room = rooms.get(roomId);
  if (!room) return;
  const list = [...room.users.entries()].map(([socketId, u]) => ({
    socketId,
    ...u,
  }));
  io.to(roomId).emit("room-users", list);
}

function broadcastFiles(roomId) {
  const room = rooms.get(roomId);
  if (!room) return;
  io.to(roomId).emit("room-files", Object.fromEntries(room.files));
}

// Debug route
app.get("/room/:id", (req, res) => {
  const room = rooms.get(req.params.id);
  if (!room) return res.json({ error: "Room not found" });
  res.json({
    roomId: req.params.id,
    members: room.users.size,
    files: [...room.files.keys()],
    hasPassword: !!room.password,
  });
});

// Password pre-check
app.post("/check-room", (req, res) => {
  const { roomId, password } = req.body;
  const room = rooms.get(roomId);
  if (!room) return res.json({ exists: false });
  if (room.password && room.password !== password) {
    return res.json({ exists: true, wrongPassword: true });
  }
  res.json({ exists: true, ok: true });
});

io.on("connection", (socket) => {
  console.log("Connected:", socket.id);

  socket.on("join-room", ({ roomId, username, password }) => {
    const existing = rooms.get(roomId);
    if (existing && existing.password && existing.password !== password) {
      socket.emit("join-error", "Wrong password");
      return;
    }

    [...socket.rooms].forEach((r) => {
      if (r !== socket.id) {
        socket.leave(r);
        const prev = rooms.get(r);
        if (prev) {
          prev.users.delete(socket.id);
          broadcastUsers(r);
        }
      }
    });

    socket.join(roomId);

    if (!rooms.has(roomId)) {
      rooms.set(roomId, {
        password: password || null,
        users: new Map(),
        files: new Map([
          ["main.js", `// Welcome to SrCodeShare\n// Room: ${roomId}\n\n`],
        ]),
        chat: [],
        activeFile: new Map(),
      });
    }

    const room = rooms.get(roomId);
    const color = AVATAR_COLORS[room.users.size % AVATAR_COLORS.length];
    room.users.set(socket.id, { username, color });
    room.activeFile.set(socket.id, "main.js");

    console.log(`${username} joined room ${roomId}`);

    socket.emit("join-ok", {
      files: Object.fromEntries(room.files),
      chat: room.chat,
      color,
    });

    broadcastUsers(roomId);
    broadcastFiles(roomId);

    const sysMsg = {
      type: "system",
      text: `${username} joined`,
      ts: Date.now(),
    };
    room.chat.push(sysMsg);
    io.to(roomId).emit("chat-message", sysMsg);
  });

  socket.on("code-change", ({ roomId, filename, code }) => {
    const room = rooms.get(roomId);
    if (!room) return;
    room.files.set(filename, code);
    socket.to(roomId).emit("code-update", { filename, code });
  });

  socket.on("cursor-move", ({ roomId, filename, position, selection }) => {
    const room = rooms.get(roomId);
    if (!room) return;
    const user = room.users.get(socket.id);
    if (!user) return;
    socket.to(roomId).emit("cursor-update", {
      socketId: socket.id,
      username: user.username,
      color: user.color,
      filename,
      position,
      selection,
    });
  });

  socket.on("create-file", ({ roomId, filename }) => {
    const room = rooms.get(roomId);
    if (!room || room.files.has(filename)) return;
    const ext = filename.split(".").pop();
    const starters = {
      js: `// ${filename}\n\n`,
      ts: `// ${filename}\n\n`,
      py: `# ${filename}\n\n`,
      html: `<!DOCTYPE html>\n<html>\n<head>\n  <title>Page</title>\n</head>\n<body>\n\n</body>\n</html>`,
      css: `/* ${filename} */\n\n`,
      json: `{\n  \n}`,
    };
    room.files.set(filename, starters[ext] || `// ${filename}\n\n`);
    broadcastFiles(roomId);
  });

  socket.on("delete-file", ({ roomId, filename }) => {
    const room = rooms.get(roomId);
    if (!room || room.files.size <= 1) return;
    room.files.delete(filename);
    broadcastFiles(roomId);
  });

  socket.on("chat-send", ({ roomId, text }) => {
    const room = rooms.get(roomId);
    if (!room || !text.trim()) return;
    const user = room.users.get(socket.id);
    if (!user) return;
    const msg = {
      type: "user",
      socketId: socket.id,
      username: user.username,
      color: user.color,
      text: text.trim(),
      ts: Date.now(),
    };
    room.chat.push(msg);
    if (room.chat.length > 200) room.chat.shift();
    io.to(roomId).emit("chat-message", msg);
  });

  socket.on("disconnect", () => {
    console.log("Disconnected:", socket.id);
    rooms.forEach((room, roomId) => {
      if (room.users.has(socket.id)) {
        const user = room.users.get(socket.id);
        room.users.delete(socket.id);
        room.activeFile.delete(socket.id);
        broadcastUsers(roomId);
        io.to(roomId).emit("cursor-remove", socket.id);
        const sysMsg = {
          type: "system",
          text: `${user.username} left`,
          ts: Date.now(),
        };
        room.chat.push(sysMsg);
        io.to(roomId).emit("chat-message", sysMsg);
      }
    });
  });
});

server
  .listen(5000, () => console.log("Server running on port 5000"))
  .on("error", (err) => {
    if (err.code === "EADDRINUSE") {
      console.log("Port 5000 busy");
      process.exit(1);
    }
  });
