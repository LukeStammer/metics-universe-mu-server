const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { createServer } = require('./server');

async function startFixture(t, { token, nodes } = {}) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'mu-server-test-'));
  const publicDir = path.join(root, 'public');
  const assetsDir = path.join(publicDir, 'data', 'assets');
  const gamesDir = path.join(publicDir, 'games', 'demo');
  await fs.mkdir(assetsDir, { recursive: true });
  await fs.mkdir(gamesDir, { recursive: true });
  await fs.mkdir(path.join(publicDir, 'games', 'unfinished'));
  await fs.writeFile(path.join(publicDir, 'index.html'), '<h1>MU</h1>');
  await fs.writeFile(path.join(gamesDir, 'index.html'), '<h1>Demo game</h1>');
  await fs.writeFile(path.join(assetsDir, 'world.json'), JSON.stringify({ world: 'athens' }));
  const nodesPath = path.join(root, 'network-nodes.json');
  await fs.writeFile(nodesPath, JSON.stringify(nodes || { networkName: 'Test MU', nodes: [] }));
  const worldsPath = path.join(root, 'worlds.json');
  await fs.writeFile(worldsPath, JSON.stringify({
    worlds: [{ id: 'hyper', name: 'HyperEarth', status: 'planned' }],
    connections: [{ from: 'hyper', to: 'docks', type: 'travel' }],
    services: [{ id: 'forge', name: 'MU Forge', status: 'planned' }]
  }));
  const dataDir = path.join(root, 'data');

  const instance = createServer({
    env: { API_WRITE_TOKEN: token, ALLOWED_ORIGINS: 'https://game.example' },
    publicDir,
    nodesPath,
    worldsPath,
    dataDir
  });
  await new Promise(resolve => instance.server.listen(0, '127.0.0.1', resolve));
  const address = instance.server.address();
  const baseUrl = `http://127.0.0.1:${address.port}`;

  t.after(async () => {
    await new Promise(resolve => instance.io.close(resolve));
    await fs.rm(root, { recursive: true, force: true });
  });

  return { baseUrl };
}

async function openPollingSocket(baseUrl) {
  const endpoint = `${baseUrl}/socket.io/?EIO=4&transport=polling`;
  const opening = await fetch(`${endpoint}&t=${Date.now()}`);
  const sid = JSON.parse((await opening.text()).slice(1)).sid;
  const url = `${endpoint}&sid=${encodeURIComponent(sid)}`;
  await fetch(url, { method: 'POST', headers: { 'content-type': 'text/plain' }, body: '40' });
  const connected = await fetch(`${url}&t=${Date.now()}`);
  assert.match(await connected.text(), /^40/);
  const pending = [];

  return {
    async send(event, ...args) {
      const response = await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'text/plain' },
        body: `42${JSON.stringify([event, ...args])}`
      });
      assert.equal(response.status, 200);
    },
    async receive() {
      while (pending.length === 0) {
        const response = await fetch(`${url}&t=${Date.now()}`);
        pending.push(...(await response.text()).split('\x1e').filter(Boolean));
      }
      const packet = pending.shift();
      assert.match(packet, /^42/);
      return JSON.parse(packet.slice(2));
    }
  };
}

test('serves the portal and static HTML5 games', async t => {
  const { baseUrl } = await startFixture(t);
  const portal = await fetch(baseUrl);
  const game = await fetch(`${baseUrl}/games/demo/`);
  const socketClient = await fetch(`${baseUrl}/socket.io/socket.io.js`);

  assert.equal(portal.status, 200);
  assert.match(await portal.text(), /MU/);
  assert.equal(game.status, 200);
  assert.match(await game.text(), /Demo game/);
  assert.equal(socketClient.status, 200);
});

test('returns health, network, and searchable game/asset data', async t => {
  const { baseUrl } = await startFixture(t);
  const health = await fetch(`${baseUrl}/healthz`);
  const network = await fetch(`${baseUrl}/api/network`);
  const worlds = await fetch(`${baseUrl}/api/worlds`);
  const search = await fetch(`${baseUrl}/api/search?q=athens`);

  assert.deepEqual(await health.json(), { status: 'ok' });
  assert.equal((await network.json()).networkName, 'Test MU');
  const catalog = await worlds.json();
  assert.equal(catalog.worlds[0].id, 'hyper');
  assert.equal(catalog.connections[0].to, 'docks');
  assert.equal(catalog.services[0].name, 'MU Forge');
  const results = await search.json();
  assert.equal(results.jsonAssets[0].endpoint, '/api/assets/world');
  assert.equal(results.html5Games.length, 0);
  const allResults = await (await fetch(`${baseUrl}/api/search`)).json();
  assert.equal(allResults.html5Games[0].playUrl, '/games/demo/index.html');
});

test('protects asset writes and rejects invalid asset ids', async t => {
  const { baseUrl } = await startFixture(t, { token: 'test-secret' });
  const denied = await fetch(`${baseUrl}/api/assets/new-world`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ world: 'new' })
  });
  const saved = await fetch(`${baseUrl}/api/assets/new-world`, {
    method: 'POST',
    headers: {
      authorization: 'Bearer test-secret',
      'content-type': 'application/json'
    },
    body: JSON.stringify({ world: 'new' })
  });
  const invalid = await fetch(`${baseUrl}/api/assets/bad%20id`);

  assert.equal(denied.status, 401);
  assert.equal(saved.status, 200);
  assert.deepEqual(await (await fetch(`${baseUrl}/api/assets/new-world`)).json(), { world: 'new' });
  assert.equal(invalid.status, 400);
  const unsupportedBody = await fetch(`${baseUrl}/api/assets/empty`, {
    method: 'POST',
    headers: { authorization: 'Bearer test-secret' }
  });
  assert.equal(unsupportedBody.status, 415);
  const sync = await fetch(`${baseUrl}/api/github-sync`, {
    method: 'POST',
    headers: { authorization: 'Bearer test-secret' }
  });
  assert.deepEqual(await sync.json(), { synced: true });
});

test('leaves write endpoints disabled when no token is configured', async t => {
  const { baseUrl } = await startFixture(t);
  const response = await fetch(`${baseUrl}/api/github-sync`, { method: 'POST' });
  assert.equal(response.status, 503);
});

test('saves worlds securely and exports a compressed backup', async t => {
  const { baseUrl } = await startFixture(t, { token: 'test-secret' });
  const world = { scene: { name: 'Dock', objects: [{ type: 'ship' }] } };
  const denied = await fetch(`${baseUrl}/api/saves/space-docks`);
  const saved = await fetch(`${baseUrl}/api/saves/space-docks`, {
    method: 'PUT',
    headers: {
      authorization: 'Bearer test-secret',
      'content-type': 'application/json'
    },
    body: JSON.stringify(world)
  });
  const loaded = await fetch(`${baseUrl}/api/saves/space-docks`, {
    headers: { authorization: 'Bearer test-secret' }
  });
  const archive = await fetch(`${baseUrl}/api/saves/space-docks/export.gz`, {
    headers: { authorization: 'Bearer test-secret' }
  });

  assert.equal(denied.status, 401);
  assert.equal(saved.status, 200);
  assert.deepEqual((await loaded.json()).world, world);
  assert.equal(archive.status, 200);
  const { gunzipSync } = require('node:zlib');
  const archiveBytes = Buffer.from(await archive.arrayBuffer());
  assert.equal(
    archive.headers.get('x-archive-sha256'),
    crypto.createHash('sha256').update(archiveBytes).digest('hex')
  );
  const backup = JSON.parse(gunzipSync(archiveBytes).toString('utf8'));
  assert.deepEqual(backup.world, world);
});

test('relays state only to joined Socket.IO rooms', async t => {
  const { baseUrl } = await startFixture(t);
  const sender = await openPollingSocket(baseUrl);
  const receiver = await openPollingSocket(baseUrl);

  await sender.send('join-world', 'match_1');
  await receiver.send('join-node', 'match_1');
  assert.equal((await sender.receive())[0], 'world-joined');
  assert.equal((await receiver.receive())[0], 'world-joined');
  await sender.send('sync-state', { room: 'match_1', payload: { tick: 7 } });
  const [event, state] = await receiver.receive();
  assert.equal(event, 'state-updated');
  assert.deepEqual(state.payload, { tick: 7 });

  await sender.send('sync-state', { room: 'other-match', payload: {} });
  const [errorEvent, error] = await sender.receive();
  assert.equal(errorEvent, 'sync-error');
  assert.match(error.error, /Join the room/);

  await sender.send('chat-message', { room: 'match_1', name: 'Guest', text: 'Ready to travel' });
  const [chatEvent, chat] = await receiver.receive();
  assert.equal(chatEvent, 'chat-message');
  assert.equal(chat.name, 'Guest');
  assert.equal(chat.text, 'Ready to travel');
});
