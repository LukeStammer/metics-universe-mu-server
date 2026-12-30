# Metics Universe MU Network Server

Node.js server for the Metics Universe network portal, JSON assets, HTML5 games, and Socket.IO state updates.

## Run locally

Requires Node.js 18 or newer.

```sh
npm install
npm start
```

Open `http://localhost:3000`. The home page is served from `config/public/index.html`. Put game folders under `config/public/games/<game-name>/` and JSON assets under `config/public/data/assets/`.

## Deploy for free on Render

The included `render.yaml` defines a free Render web service. In Render, choose **New → Blueprint**, connect this GitHub repository, and approve the service created from the blueprint. Render installs the locked dependencies with `npm ci` and starts with `npm start`.

After deployment, check the service's `/healthz` URL, `/api/network`, and `/api/search`. Free Render services can sleep when idle, so the first request after inactivity may be slow. Their local storage is ephemeral: files uploaded through `POST /api/assets/:id` may disappear after a restart or deploy. Keep game builds and important assets in Git or use durable external storage for uploads.

Both write endpoints (`POST /api/assets/:id` and `POST /api/github-sync`) require an `Authorization: Bearer <token>` header. Set a strong `API_WRITE_TOKEN` secret in Render before using them; until then, they return `503` and remain disabled. Set `ALLOWED_ORIGINS` to a comma-separated list of the exact origins hosting browser clients.

## Hosting games and multiplayer

Put each static HTML5 game at `config/public/games/<game-name>/index.html`; it will be available at `/games/<game-name>/`. This works for browser games whose assets are served as static files. The Socket.IO server relays game state only between clients that joined the same room: call `socket.emit('join-node', roomName)` and then send `socket.emit('sync-state', { room: roomName, payload })`. Room names may contain letters, numbers, `_` and `-`, and each state payload is limited to 64 KiB. Clients receive `state-updated` or `sync-error`.

The free service is one sleeping instance, not a horizontally scaled game cluster. Socket.IO room state is in-memory and is not shared across instances or retained when the service restarts. This is suitable for testing and small, casual sessions; reliable multi-instance scaling, persistent state, and high availability need a paid always-on service plus shared storage/pub-sub (for example Redis) and a durable database.

Run the HTTP/API regression tests with `npm test`.

## MU connected-world map

`GET /api/worlds` serves the editable destination graph in `config/worlds.json`. The current map records HyperEarth as the Derics travel entry, the Multiverse hub, City Streets, the orbital casino/space station, and space docks. Its `planned` statuses are intentional: the graph is a navigation/catalog contract, not a claim that those 3D worlds have been built. MU Forge is listed as a planned creator service.

World clients can join a shared world room with `socket.emit('join-world', worldId)` and relay bounded state using `socket.emit('sync-state', { room: worldId, payload })`. Use the same stable world ID in the catalog and client. The server relays state; it does not render worlds, persist sessions, or provide L1/L2/L3 chain infrastructure.

## Linking MU games, assets, and NFTs

The home page automatically lists each game folder that contains an `index.html`; add a build under `config/public/games/<slug>/` and it appears at `/games/<slug>/`. Keep each build's client assets inside that folder or use versioned public URLs. `GET /api/search` returns hosted game URLs and JSON assets. Add an asset JSON file under `config/public/data/assets/` and it is served at `/api/assets/<id>`; use the protected write endpoint only for temporary uploads.

This server does not mint NFTs, verify wallet ownership, process payments, or provide blockchain security. For an NFT game, store public metadata JSON in the assets folder and link the game's UI to the chain/marketplace contract using its canonical network and contract address. Do not store wallet private keys or signing secrets on this server. Validate ownership and transactions through the relevant chain or a separately audited service.
