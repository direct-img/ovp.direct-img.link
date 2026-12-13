# ovp.direct-img.link

OpenVerse Proxy. It forwards [direct-img](https://github.com/direct-img/direct-img.link)'s [Openverse](https://openverse.org) searches (behind `free.direct-img.link`) from this server instead of from the Worker.

## Why

Every Cloudflare Worker calls a site on Cloudflare, such as `api.openverse.org`, from the same IP, `2a06:98c0:3600::103`. Openverse limits requests by IP, so all Workers share one limit, and it keeps running out: searches get HTTP 429, either Openverse's own `Request was throttled` or Cloudflare's error 1015. So does the sign-in for an API token. From this server, the limits apply to direct-img alone.

## API

```
GET /v1/images/?q=steam+locomotive&license=cc0,pdm
X-OVP-Key: $OVP_KEY
```

- `GET /v1/images/` and `GET /v1/rate_limit/` are forwarded to `https://api.openverse.org` with their query strings. Anything else is 404, so the proxy can't reach the rest of the API.
- `/v1/rate_limit/` gets a cache-busting parameter instead, since Openverse's CDN caches it for days without regard to the token, and would show another app's info (e.g. `"verified": false`).
- Openverse's status, `Content-Type`, `Retry-After` and `X-RateLimit-*` headers come back unchanged, so a 429 still says how long to wait.
- 401 without the right `X-OVP-Key`, and 502 if Openverse doesn't answer within 15s.
- `GET /health` returns `{"ok":true,"signedIn":true}` without the key. `signedIn` is whether it holds an Openverse token.

## Openverse token

With `OPENVERSE_CLIENT_ID` and `OPENVERSE_CLIENT_SECRET`, requests are sent with an Openverse access token. A token lasts 12h, and the proxy keeps it in memory and fetches a new one in the background 10 min before it expires, or right away if Openverse answers 401. If signing in fails, it tries again after a minute, and requests go out without a token until then.

Openverse counts a token against its app's own limit (10,000 a day, 100 a minute) only once the app's email is verified. Otherwise, and without credentials, requests count as anonymous: 1,000 a day and 100 a minute for this server's IP. `GET /v1/rate_limit/` shows whether the app is verified.

## Environment

| Variable | Description | Required |
|---|---|---|
| `OVP_KEY` | Shared key that callers send in `X-OVP-Key`. The worker has it as its `OVP_KEY` secret | Yes |
| `OPENVERSE_CLIENT_ID` | Openverse app client ID | No |
| `OPENVERSE_CLIENT_SECRET` | Openverse app client secret | No |
| `PORT` | Port to listen on (default `8080`) | No |

## Deploy

It runs on Dokploy in the `direct-img` project. Dokploy gets this repo through its GitHub App for the `direct-img` org and builds the `Dockerfile` on the server, and a push to `main` redeploys it. `ovp.direct-img.link` is an A record to the server, not proxied by Cloudflare, with a Let's Encrypt certificate from Dokploy.

Run it locally with `OVP_KEY=dev bun server.js`.
