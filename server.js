require('dotenv').config();
const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const cors = require('cors');
const helmet = require('helmet');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const zlib = require('node:zlib');

const MAX_JSON_BYTES = '1mb';
const MAX_SAVE_BYTES = 1024 * 1024;
const MAX_STATE_BYTES = 64 * 1024;
const MAX_CHAT_TEXT_BYTES = 1000;
const MAX_ROOMS_PER_SOCKET = 20;
const CHAT_WINDOW_MS = 10_000;
const MAX_CHAT_MESSAGES_PER_WINDOW = 12;
const ROOM_NAME = /^[a-zA-Z0-9_-]{1,64}$/;
const SAVE_ID = /^[a-zA-Z0-9_-]{1,64}$/;

function createServer({
  env = process.env,
  publicDir = path.join(__dirname, 'config', 'public'),
  nodesPath = path.join(__dirname, 'config', 'network-nodes.json'),
  worldsPath = path.join(__dirname, 'config', 'worlds.json'),
  dataDir = env.DATA_DIR || path.join(__dirname, 'data')
} = {}) {
  const app = express();
  const server = http.createServer(app);
  const gamesDir = path.join(publicDir, 'games');
  const assetsDir = path.join(publicDir, 'data', 'assets');
  const savesDir = path.join(dataDir, 'world-saves');
  const allowedOrigins = (env.ALLOWED_ORIGINS || 'https://metics-universe.com,https://www.metics-universe.com,https://metics.club,https://daric.world,https://derics.biz,https://www.derics.biz')
    .split(',')
    .map(origin => origin.trim())
    .filter(Boolean);

  function isAllowedOrigin(origin) {
    return !origin || allowedOrigins.includes(origin) || /^https?:\/\/localhost(?::\d+)?$/.test(origin);
  }

  app.use(helmet({ contentSecurityPolicy: false }));
  app.use(cors({
    origin(origin, callback) {
      callback(null, isAllowedOrigin(origin));
    }
  }));
  app.use(express.json({ limit: MAX_JSON_BYTES }));
  app.use('/games', express.static(gamesDir, { fallthrough: true, maxAge: '1h' }));
  app.use(express.static(publicDir, { maxAge: '1h' }));

  function requireApiToken(req, res, next) {
    const expected = env.API_WRITE_TOKEN;
    if (!expected) {
      return res.status(503).json({ error: 'API access is not configured' });
    }

    const provided = req.get('authorization') || '';
    const expectedHeader = `Bearer ${expected}`;
    const providedBuffer = Buffer.from(provided);
    const expectedBuffer = Buffer.from(expectedHeader);
    if (providedBuffer.length !== expectedBuffer.length || !crypto.timingSafeEqual(providedBuffer, expectedBuffer)) {
      return res.status(401).json({ error: 'Unauthorized' });
    }

    next();
  }

  function validateId(id) {
    return SAVE_ID.test(id);
  }

  app.get('/healthz', (req, res) => {
    res.status(200).json({ status: 'ok' });
  });

  app.get('/api/network', async (req, res, next) => {
    try {
      const data = JSON.parse(await fs.promises.readFile(nodesPath, 'utf8'));
      res.json({ status: 'online', timestamp: new Date().toISOString(), ...data });
    } catch (error) {
      if (error.code === 'ENOENT') {
        return res.json({ status: 'online', timestamp: new Date().toISOString(), nodes: [] });
      }
      next(error);
    }
  });

  app.get('/api/worlds', async (req, res, next) => {
    try {
      res.json(JSON.parse(await fs.promises.readFile(worldsPath, 'utf8')));
    } catch (error) {
      next(error);
    }
  });

  app.get('/api/saves/:id/export.gz', requireApiToken, async (req, res, next) => {
    if (!validateId(req.params.id)) return res.status(400).json({ error: 'Invalid save id' });
    try {
      const saved = await fs.promises.readFile(path.join(savesDir, `${req.params.id}.json`));
      const archive = zlib.gzipSync(saved);
      res
        .set('X-Archive-SHA256', crypto.createHash('sha256').update(archive).digest('hex'))
        .type('application/gzip')
        .attachment(`${req.params.id}.json.gz`)
        .send(archive);
    } catch (error) {
      if (error.code === 'ENOENT') return res.status(404).json({ error: 'World save not found' });
      next(error);
    }
  });

  app.get('/api/saves/:id', requireApiToken, async (req, res, next) => {
    if (!validateId(req.params.id)) return res.status(400).json({ error: 'Invalid save id' });
    try {
      res.json(JSON.parse(await fs.promises.readFile(path.join(savesDir, `${req.params.id}.json`), 'utf8')));
    } catch (error) {
      if (error.code === 'ENOENT') return res.status(404).json({ error: 'World save not found' });
      next(error);
    }
  });

  app.put('/api/saves/:id', requireApiToken, async (req, res, next) => {
    if (!validateId(req.params.id)) return res.status(400).json({ error: 'Invalid save id' });
    if (!req.is('application/json')) return res.status(415).json({ error: 'Content-Type must be application/json' });
    if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body)) {
      return res.status(400).json({ error: 'World save must be a JSON object' });
    }

    const world = JSON.stringify(req.body);
    if (Buffer.byteLength(world) > MAX_SAVE_BYTES) {
      return res.status(413).json({ error: 'World save is too large' });
    }
    const save = JSON.stringify({ id: req.params.id, updatedAt: new Date().toISOString(), world: req.body });
    const temporaryPath = path.join(savesDir, `${req.params.id}.${crypto.randomUUID()}.tmp`);
    try {
      await fs.promises.mkdir(savesDir, { recursive: true });
      await fs.promises.writeFile(temporaryPath, save, { mode: 0o600 });
      await fs.promises.rename(temporaryPath, path.join(savesDir, `${req.params.id}.json`));
      res.json({ saved: true, id: req.params.id, bytes: Buffer.byteLength(save) });
    } catch (error) {
      next(error);
    }
  });

  app.get('/api/search', async (req, res, next) => {
    const q = typeof req.query.q === 'string' ? req.query.q.toLowerCase().trim() : '';
    const results = { query: q, jsonAssets: [], html5Games: [] };
    try {
      const assets = await fs.promises.readdir(assetsDir, { withFileTypes: true }).catch(error => {
        if (error.code === 'ENOENT') return [];
        throw error;
      });
      for (const entry of assets) {
        if (!entry.isFile() || !entry.name.endsWith('.json')) continue;
        const contentRaw = await fs.promises.readFile(path.join(assetsDir, entry.name), 'utf8');
        if (!q || entry.name.toLowerCase().includes(q) || contentRaw.toLowerCase().includes(q)) {
          results.jsonAssets.push({
            fileName: entry.name,
            endpoint: `/api/assets/${entry.name.slice(0, -5)}`,
            preview: JSON.parse(contentRaw)
          });
        }
      }

      const games = await fs.promises.readdir(gamesDir, { withFileTypes: true }).catch(error => {
        if (error.code === 'ENOENT') return [];
        throw error;
      });
      for (const game of games) {
        if (!game.isDirectory() || (q && !game.name.toLowerCase().includes(q))) continue;
        try {
          const index = await fs.promises.stat(path.join(gamesDir, game.name, 'index.html'));
          if (index.isFile()) {
            results.html5Games.push({ slug: game.name, playUrl: `/games/${game.name}/index.html` });
          }
        } catch (error) {
          if (error.code !== 'ENOENT') throw error;
        }
      }
      res.json(results);
    } catch (error) {
      next(error);
    }
  });

  app.get('/api/assets/:id', async (req, res, next) => {
    if (!validateId(req.params.id)) return res.status(400).json({ error: 'Invalid asset id' });
    try {
      const filePath = path.join(assetsDir, `${req.params.id}.json`);
      await fs.promises.access(filePath, fs.constants.R_OK);
      res.sendFile(filePath);
    } catch (error) {
      if (error.code === 'ENOENT') return res.status(404).json({ error: 'Asset not found' });
      next(error);
    }
  });

  app.post('/api/assets/:id', requireApiToken, async (req, res, next) => {
    if (!validateId(req.params.id)) return res.status(400).json({ error: 'Invalid asset id' });
    if (!req.is('application/json')) return res.status(415).json({ error: 'Content-Type must be application/json' });
    try {
      await fs.promises.mkdir(assetsDir, { recursive: true });
      await fs.promises.writeFile(
        path.join(assetsDir, `${req.params.id}.json`),
        JSON.stringify(req.body, null, 2)
      );
      res.json({ saved: true, id: req.params.id, endpoint: `/api/assets/${req.params.id}` });
    } catch (error) {
      next(error);
    }
  });

  app.post('/api/github-sync', requireApiToken, (req, res) => {
    io.emit('network:repo-updated', { timestamp: new Date().toISOString() });
    res.status(200).json({ synced: true });
  });

  const io = new Server(server, {
    cors: {
      origin(origin, callback) {
        callback(null, isAllowedOrigin(origin));
      }
    },
    maxHttpBufferSize: MAX_STATE_BYTES,
    perMessageDeflate: false
  });
  io.use((socket, next) => {
    if (isAllowedOrigin(socket.handshake.headers.origin)) return next();
    next(new Error('Origin not allowed'));
  });

  io.on('connection', socket => {
    const joinedRooms = new Set();
    let chatWindowStartedAt = Date.now();
    let chatMessageCount = 0;
    const joinRoom = room => {
      if (typeof room !== 'string' || !ROOM_NAME.test(room)) {
        socket.emit('sync-error', { error: 'Invalid room name' });
        return;
      }
      if (!joinedRooms.has(room) && joinedRooms.size >= MAX_ROOMS_PER_SOCKET) {
        socket.emit('sync-error', { error: 'Too many rooms' });
        return;
      }
      socket.join(room);
      joinedRooms.add(room);
      socket.emit('world-joined', { room });
    };
    socket.on('join-node', joinRoom);
    socket.on('join-world', joinRoom);

    socket.on('sync-state', message => {
      if (!message || typeof message !== 'object' || Array.isArray(message)) {
        socket.emit('sync-error', { error: 'Invalid state message' });
        return;
      }
      const { room, payload } = message;
      if (typeof room !== 'string' || !joinedRooms.has(room)) {
        socket.emit('sync-error', { error: 'Join the room before syncing state' });
        return;
      }
      let payloadBytes;
      try {
        payloadBytes = Buffer.byteLength(JSON.stringify(payload));
      } catch {
        socket.emit('sync-error', { error: 'Invalid state payload' });
        return;
      }
      if (payloadBytes > MAX_STATE_BYTES) {
        socket.emit('sync-error', { error: 'State payload is too large' });
        return;
      }
      socket.to(room).emit('state-updated', { id: socket.id, payload });
    });

    socket.on('chat-message', message => {
      if (!message || typeof message !== 'object' || Array.isArray(message)) {
        socket.emit('chat-error', { error: 'Invalid chat message' });
        return;
      }
      const { room, text } = message;
      if (typeof room !== 'string' || !joinedRooms.has(room)) {
        socket.emit('chat-error', { error: 'Join the room before chatting' });
        return;
      }
      if (typeof text !== 'string' || !text.trim() || Buffer.byteLength(text) > MAX_CHAT_TEXT_BYTES) {
        socket.emit('chat-error', { error: 'Chat text must be 1,000 bytes or less' });
        return;
      }
      const now = Date.now();
      if (now - chatWindowStartedAt >= CHAT_WINDOW_MS) {
        chatWindowStartedAt = now;
        chatMessageCount = 0;
      }
      if (chatMessageCount >= MAX_CHAT_MESSAGES_PER_WINDOW) {
        socket.emit('chat-error', { error: 'Chat rate limit reached' });
        return;
      }
      chatMessageCount += 1;
      const cleanName = typeof message.name === 'string'
        ? message.name.trim().replace(/[\u0000-\u001f\u007f]/g, '').slice(0, 32)
        : '';
      const name = cleanName || `Player-${socket.id.slice(0, 6)}`;
      io.to(room).emit('chat-message', {
        room,
        id: socket.id,
        name,
        text: text.trim(),
        sentAt: new Date(now).toISOString()
      });
    });
  });

  app.use((error, req, res, next) => {
    if (res.headersSent) return next(error);
    const status = error.status || error.statusCode || 500;
    if (status >= 500) console.error(error);
    res.status(status).json({ error: status >= 500 ? 'Internal server error' : error.message });
  });

  return { app, server, io };
}

if (require.main === module) {
  const { server, io } = createServer();
  const port = Number(process.env.PORT) || 3000;
  server.listen(port, '0.0.0.0', () => {
    console.log(`MU Network game server active on port ${port}`);
  });

  function shutdown() {
    io.close(() => process.exit(0));
  }
  process.once('SIGTERM', shutdown);
  process.once('SIGINT', shutdown);
}

module.exports = { createServer };
