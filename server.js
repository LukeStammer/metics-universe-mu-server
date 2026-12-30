require('dotenv').config();
const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const cors = require('cors');
const helmet = require('helmet');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const app = express();
const server = http.createServer(app);
const publicDir = path.join(__dirname, 'config', 'public');
const gamesDir = path.join(publicDir, 'games');
const assetsDir = path.join(publicDir, 'data', 'assets');
const nodesPath = path.join(__dirname, 'config', 'network-nodes.json');

const allowedOrigins = (process.env.ALLOWED_ORIGINS || 'https://metics-universe.com,https://metics.club,https://daric.world,https://derics.biz').split(',').map(o => o.trim());

app.use(helmet({ contentSecurityPolicy: false }));
app.use(cors({
  origin: function (origin, callback) {
    callback(null, !origin || allowedOrigins.includes(origin) || /^https?:\/\/localhost(?::\d+)?$/.test(origin));
  }
}));

app.use(express.json({ limit: '10mb' }));
app.use('/games', express.static(gamesDir));
app.use(express.static(publicDir));

function requireWriteToken(req, res, next) {
  const expected = process.env.API_WRITE_TOKEN;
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

app.get('/healthz', (req, res) => {
  res.status(200).json({ status: 'ok' });
});

app.get('/api/network', async (req, res, next) => {
  let data = { nodes: [] };
  try {
    data = JSON.parse(await fs.promises.readFile(nodesPath, 'utf8'));
  } catch (error) {
    if (error.code !== 'ENOENT') return next(error);
  }
  res.json({ status: 'online', timestamp: new Date().toISOString(), ...data });
});

app.get('/api/search', async (req, res, next) => {
  const q = typeof req.query.q === 'string' ? req.query.q.toLowerCase().trim() : '';
  const results = { query: q, jsonAssets: [], html5Games: [] };

  try {
    for (const entry of await fs.promises.readdir(assetsDir, { withFileTypes: true }).catch(error => {
      if (error.code === 'ENOENT') return [];
      throw error;
    })) {
      if (!entry.isFile() || !entry.name.endsWith('.json')) continue;
      const contentRaw = await fs.promises.readFile(path.join(assetsDir, entry.name), 'utf8');
      if (!q || entry.name.toLowerCase().includes(q) || contentRaw.toLowerCase().includes(q)) {
        results.jsonAssets.push({ fileName: entry.name, endpoint: `/api/assets/${entry.name.slice(0, -5)}`, preview: JSON.parse(contentRaw) });
      }
    }

    for (const dirent of await fs.promises.readdir(gamesDir, { withFileTypes: true }).catch(error => {
      if (error.code === 'ENOENT') return [];
      throw error;
    })) {
      if (!dirent.isDirectory()) continue;
      if (!q || dirent.name.toLowerCase().includes(q)) {
        results.html5Games.push({ slug: dirent.name, playUrl: `/games/${dirent.name}/index.html` });
      }
    }
  } catch (error) {
    return next(error);
  }

  res.json(results);
});

app.get('/api/assets/:id', (req, res) => {
  const safeId = req.params.id.replace(/[^a-zA-Z0-9-_]/g, '');
  const filePath = path.join(assetsDir, `${safeId}.json`);
  if (!fs.existsSync(filePath)) return res.status(404).json({ error: 'Asset not found' });
  res.sendFile(filePath);
});

app.post('/api/assets/:id', requireWriteToken, async (req, res, next) => {
  const safeId = req.params.id.replace(/[^a-zA-Z0-9-_]/g, '');
  const filePath = path.join(assetsDir, `${safeId}.json`);
  try {
    await fs.promises.mkdir(assetsDir, { recursive: true });
    await fs.promises.writeFile(filePath, JSON.stringify(req.body, null, 2));
  } catch (error) {
    return next(error);
  }
  res.json({ saved: true, id: safeId, endpoint: `/api/assets/${safeId}` });
});

app.post('/api/github-sync', requireWriteToken, (req, res) => {
  io.emit('network:repo-updated', { timestamp: new Date().toISOString() });
  res.status(200).json({ synced: true });
});

const io = new Server(server, { cors: { origin: '*' } });
io.on('connection', (socket) => {
  socket.on('join-node', (room) => socket.join(room));
  socket.on('sync-state', ({ room, payload }) => socket.to(room).emit('state-updated', { id: socket.id, payload }));
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => console.log(`MU Network Node.js Server active on port ${PORT}`));
