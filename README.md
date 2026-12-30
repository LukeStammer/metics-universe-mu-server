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

The included `render.yaml` defines a free Render web service. In Render, choose **New → Blueprint**, connect this GitHub repository, and approve the service created from the blueprint. Render builds with `npm install` and starts with `npm start`.

After deployment, check the service's `/healthz` URL and `/api/network`. Free Render services can sleep when idle and have ephemeral local storage, so files uploaded through `POST /api/assets/:id` are not durable and may disappear after a restart or deploy. Keep important assets in Git or configure durable external storage before relying on uploads. Configure `ALLOWED_ORIGINS` in Render if browser clients will connect from origins other than the built-in domain list.

Both write endpoints (`POST /api/assets/:id` and `POST /api/github-sync`) require an `Authorization: Bearer <token>` header. Set a strong `API_WRITE_TOKEN` secret in Render before using them; until then, they return `503` and remain disabled.
