require('dotenv').config();
const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const cors = require('cors');
const helmet = require('helmet');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const MAX_JSON_BYTES = '1mb';
const MAX_STATE_BYTES = 64 * 1024;
const MAX_ROOMS_PER_SOCKET = 20;
const ROOM_NAME = /^[a-zA-Z0-9_-]{1,64}$/;

function createServer({
  env = process.env,
  publicDir = path.join(__dirname, 'config', 'public'),
  nodesPath = path.join(__dirname, 'config', 'network-nodes.json'),
  worldsPath = path.join(__dirname, 'config', 'worlds.json')
} = {}) {
  const app = express();
  const server = http.createServer(app);
  const gamesDir = path.join(publicDir, 'games');
  const assetsDir = path.join(publicDir, 'data', 'assets');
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

  function requireWriteToken(req, res, next) {
    const expected = env.API_WRITE_TOKEN;
    if (!expected) {
      return res.status(503).json({ error: 'Write access is not configured' });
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
    return /^[a-zA-Z0-9_-]{1,64}$/.test(id);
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

  app.post('/api/assets/:id', requireWriteToken, async (req, res, next) => {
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

  app.post('/api/github-sync', requireWriteToken, (req, res) => {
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
