require('dotenv').config();
const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const cors = require('cors');
const helmet = require('helmet');
const fs = require('fs');
const path = require('path');

const app = express();
const server = http.createServer(app);

const allowedOrigins = (process.env.ALLOWED_ORIGINS || 'https://metics-universe.com,https://metics.club,https://daric.world,https://derics.biz').split(',').map(o => o.trim());

app.use(helmet({ contentSecurityPolicy: false }));
app.use(cors({
  origin: function (origin, callback) {
    if (!origin || allowedOrigins.includes(origin) || origin.includes('localhost')) {
      callback(null, true);
    } else {
      callback(null, true);
    }
  }
}));

app.use(express.json({ limit: '10mb' }));
app.use('/games', express.static(path.join(__dirname, 'public', 'games')));
app.use(express.static(path.join(__dirname, 'public')));

app.get('/api/network', (req, res) => {
  const nodesPath = path.join(__dirname, 'config', 'network-nodes.json');
  const data = fs.existsSync(nodesPath) ? JSON.parse(fs.readFileSync(nodesPath, 'utf8')) : { nodes: [] };
  res.json({ status: 'online', timestamp: new Date().toISOString(), ...data });
});

app.get('/api/search', (req, res) => {
  const q = (req.query.q || '').toLowerCase().trim();
  const assetsDir = path.join(__dirname, 'data', 'assets');
  const gamesDir = path.join(__dirname, 'public', 'games');
  const results = { query: q, jsonAssets: [], html5Games: [] };

  if (fs.existsSync(assetsDir)) {
    for (const file of fs.readdirSync(assetsDir).filter(f => f.endsWith('.json'))) {
      const contentRaw = fs.readFileSync(path.join(assetsDir, file), 'utf8');
      if (!q || file.toLowerCase().includes(q) || contentRaw.toLowerCase().includes(q)) {
        results.jsonAssets.push({ fileName: file, endpoint: `/api/assets/${file.replace('.json', '')}`, preview: JSON.parse(contentRaw) });
      }
    }
  }

  if (fs.existsSync(gamesDir)) {
    for (const dirent of fs.readdirSync(gamesDir, { withFileTypes: true }).filter(d => d.isDirectory())) {
      if (!q || dirent.name.toLowerCase().includes(q)) {
        results.html5Games.push({ slug: dirent.name, playUrl: `/games/${dirent.name}/index.html` });
      }
    }
  }
  res.json(results);
});

app.get('/api/assets/:id', (req, res) => {
  const safeId = req.params.id.replace(/[^a-zA-Z0-9-_]/g, '');
  const filePath = path.join(__dirname, 'data', 'assets', `${safeId}.json`);
  if (!fs.existsSync(filePath)) return res.status(404).json({ error: 'Asset not found' });
  res.sendFile(filePath);
});

app.post('/api/assets/:id', (req, res) => {
  const safeId = req.params.id.replace(/[^a-zA-Z0-9-_]/g, '');
  fs.mkdirSync(path.join(__dirname, 'data', 'assets'), { recursive: true });
  const filePath = path.join(__dirname, 'data', 'assets', `${safeId}.json`);
  fs.writeFileSync(filePath, JSON.stringify(req.body, null, 2));
  res.json({ saved: true, id: safeId, endpoint: `/api/assets/${safeId}` });
});

app.post('/api/github-sync', (req, res) => {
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
