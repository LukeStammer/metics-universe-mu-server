# Metics Universe MU Network Server

Node.js server for the Metics Universe network portal, JSON assets, HTML5 games, and Socket.IO state updates.

## Run locally

Requires Node.js 18 or newer.

```sh
npm ci
npm start
```

Open `http://localhost:3000`. The home page is served from `config/public/index.html`. Put game folders under `config/public/games/<game-name>/` and JSON assets under `config/public/data/assets/`.

## Render rollout plan

The same repository build is used for the initial test and a later paid upgrade. There is no separate production game build checked in yet: `config/worlds.json` is the saved world-map/catalog, and its destinations remain marked `planned` until actual game builds are added.

### Initial free test

The included `render.yaml` defines a free Render web service. In Render, choose **New → Blueprint**, connect this GitHub repository, and approve the service created from the blueprint. Render installs the locked dependencies with `npm ci` and starts with `npm start`.

Render supplies `PORT`; the server listens on `0.0.0.0`. After deployment, check `/healthz`, `/api/network`, `/api/worlds`, and `/api/search` on the generated service URL. Then add `www.derics.biz` in Render's custom-domain settings and apply the DNS records Render shows. Configure `ALLOWED_ORIGINS` with the exact HTTPS origins for each MU site. Set `API_WRITE_TOKEN` only if you intend to use protected write endpoints.

The free service can sleep while idle, making its first request slow, and local storage is ephemeral. Files written through `POST /api/assets/:id` can disappear after restarts or deploys; keep important assets in Git or use durable external storage.

### Later paid upgrade

Keep the same `npm ci`, `npm start`, `/healthz`, world IDs, and game URLs when upgrading the Render service plan. A paid always-on single instance removes free-tier sleeping but does not by itself make Socket.IO state shared or durable. Before running multiple instances, add a shared Socket.IO adapter (such as Redis), configure sticky sessions if polling transport is enabled, and move durable user/game data to a database or object store. Back up that data and load-test with the actual game clients before increasing traffic.

This Node.js process hosts static browser files and relays small multiplayer state messages; it does not render 3D scenes. For older devices, optimize each game build (asset size, texture resolution, draw calls, and client update frequency). Keep messages under the server's 64 KiB state limit and send state deltas rather than full worlds. Do not expect the free server to run an MU Layer 1/2/3 chain: integrate a separately hosted chain/RPC and audited contracts if Web3 features are added.

Both write endpoints (`POST /api/assets/:id` and `POST /api/github-sync`) require an `Authorization: Bearer <token>` header. Set a strong `API_WRITE_TOKEN` secret in Render before using them; until then, they return `503` and remain disabled. Set `ALLOWED_ORIGINS` to a comma-separated list of the exact origins hosting browser clients.

## Hosting games and multiplayer

Put each static HTML5 game at `config/public/games/<game-name>/index.html`; it will be available at `/games/<game-name>/`. This works for browser games whose assets are served as static files. The Socket.IO server relays game state only between clients that joined the same room: call `socket.emit('join-node', roomName)` and then send `socket.emit('sync-state', { room: roomName, payload })`. Room names may contain letters, numbers, `_` and `-`, and each state payload is limited to 64 KiB. Clients receive `state-updated` or `sync-error`.

The free service is one sleeping instance, not a horizontally scaled game cluster. Socket.IO room state is in-memory and is not shared across instances or retained when the service restarts. This is suitable for testing and small, casual sessions; reliable multi-instance scaling, persistent state, and high availability need a paid always-on service plus shared storage/pub-sub (for example Redis) and a durable database.

Run the HTTP/API regression tests with `npm test`.

## MU connected-world map

`GET /api/worlds` serves the editable destination graph in `config/worlds.json`. The current map records HyperEarth as the Derics travel entry, the Multiverse hub, City Streets, the orbital casino/space station, and space docks. Its `planned` statuses are intentional: the graph is a navigation/catalog contract, not a claim that those 3D worlds have been built. MU Forge is listed as a planned creator service.

World clients can join a shared world room with `socket.emit('join-world', worldId)` and relay bounded state using `socket.emit('sync-state', { room: worldId, payload })`. Use the same stable world ID in the catalog and client. The server relays state; it does not render worlds, persist sessions, or provide L1/L2/L3 chain infrastructure.

## World saves and demo chat

The owner-only save API stores JSON snapshots at `PUT /api/saves/:id`, reads them at `GET /api/saves/:id`, and exports a gzip-compressed JSON backup at `GET /api/saves/:id/export.gz`. All three routes require `Authorization: Bearer <API_WRITE_TOKEN>`. Saves are limited to 1 MiB. Keep this secret on a trusted server/admin tool—never put it in a browser game. This is not customer login, per-user permissions, or a production account system.

Set `DATA_DIR` to the storage root; the server writes snapshots under `DATA_DIR/world-saves/`. The default is local `data/`. Render Free storage is temporary, so snapshots can disappear after restarts or deploys. A paid host needs a persistent disk or external object/database storage, with `DATA_DIR` set to its mounted path. The current backup is `.json.gz`, not a ZIP archive; the server intentionally does not extract untrusted ZIP files. Large world assets should live in object storage/CDN rather than being posted as JSON.

The portal includes anonymous room chat using `chat-message` after joining a world. It is a demo relay, limited per connection, not moderated, not persisted, and not tied to verified player accounts. Add account authentication, moderation, and abuse controls before exposing it as a customer service.

## Linking MU games, assets, and NFTs

The home page automatically lists each game folder that contains an `index.html`; add a build under `config/public/games/<slug>/` and it appears at `/games/<slug>/`. Keep each build's client assets inside that folder or use versioned public URLs. `GET /api/search` returns hosted game URLs and JSON assets. Add an asset JSON file under `config/public/data/assets/` and it is served at `/api/assets/<id>`; use the protected write endpoint only for temporary uploads.

This server does not mint NFTs, verify wallet ownership, process payments, or provide blockchain security. For an NFT game, store public metadata JSON in the assets folder and link the game's UI to the chain/marketplace contract using its canonical network and contract address. Do not store wallet private keys or signing secrets on this server. Validate ownership and transactions through the relevant chain or a separately audited service.

There is no quantum storage in this build. Standard JSON snapshots, gzip compression, a SHA-256 archive checksum, and backups are the practical portable storage path.

## Web3 integration research

Public GitHub project documentation reviewed on 2026-12-30:

- [MUD](https://github.com/latticexyz/mud) describes itself as a framework for autonomous worlds and EVM applications, including storage, upgrades, delegation, and frontend data sync. Consider it if MU chooses an EVM-compatible chain.
- [Dojo](https://github.com/dojoengine/dojo) targets provable games and applications using Cairo/Starknet. It is an alternative to MUD, not an add-on to install alongside it.
- [thirdweb's TypeScript SDK](https://github.com/thirdweb-dev/js) provides browser/mobile wallet and contract tooling, including account abstraction. A client ID/provider configuration is required; server secret keys must stay server-side.
- [IPFS Kubo](https://github.com/ipfs/kubo) is content-addressed file storage, not a realtime game database. Its README recommends at least 6 GB RAM and 2 CPU cores for optimal operation, so do not run a Kubo node on the Render Free game service.

Recommended separation: keep movement, chat, and live inputs on the realtime server; use Redis for cross-instance Socket.IO delivery when scaling; keep scores, missions, inventory, and save records in a durable database; serve large 3D assets through object storage/CDN or pinned IPFS CIDs. Put only ownership, trades, and selected reward/achievement proofs on a chosen low-cost chain. Do not write every player movement/frame on-chain. Store asset CIDs and hashes so builds can be checked and moved between hosts.

No wallet provider or chain has been selected, so this repository does not yet include a wallet SDK, smart contracts, NFT minting, or AI provider. Choose one chain and test wallet flow, fees, indexing, recovery, and moderation before adding dependencies or real-money/play-to-earn behavior. A free AI plan is not a dependable production service; keep AI generation optional, protect provider keys, and never send wallet secrets or private player data to a model.
