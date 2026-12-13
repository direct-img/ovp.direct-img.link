// OpenVerse Proxy: forwards direct-img's Openverse searches from this server, so they come from its own IP instead of
// the one IP every Cloudflare Worker shares (2a06:98c0:3600::103), which Openverse keeps rate limiting.
import { timingSafeEqual } from "node:crypto";

const OV = "https://api.openverse.org";
const { OPENVERSE_CLIENT_ID: id, OPENVERSE_CLIENT_SECRET: secret, OVP_KEY: key, PORT = 8080 } = process.env;
if (!key) throw new Error("OVP_KEY is required");
// Only these are forwarded, so the proxy can't be used to reach the rest of the API
const PATHS = new Set(["/v1/images/", "/v1/rate_limit/"]);
// A token lasts 12h. A new one is fetched 10 min before that, and a failed sign-in is retried at most once a minute.
const MARGIN = 10 * 60e3, RETRY = 60e3, TIMEOUT = 15e3;
const UA = "ovp.direct-img.link/1.0 (https://direct-img.link; contact@direct-img.link)";
let token = null, exp = 0, failedAt = 0, pending = null;

const signIn = async () => {
  const res = await fetch(`${OV}/v1/auth_tokens/token/`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", "User-Agent": UA },
    body: new URLSearchParams({ grant_type: "client_credentials", client_id: id, client_secret: secret }),
    signal: AbortSignal.timeout(TIMEOUT),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`);
  const { access_token, expires_in } = await res.json();
  [token, exp] = [access_token, Date.now() + expires_in * 1e3];
  console.log(`Signed in to Openverse, token valid for ${expires_in}s`);
};

// The current token, signing in again when it's near expiry (or right away when fresh, after a 401). null without
// credentials or while signing in fails, so requests still go out, just anonymous (and still from this server's IP).
async function getToken(fresh) {
  if (!id || !secret) return null;
  if (fresh) exp = 0;
  const now = Date.now();
  if (now < exp - MARGIN || now - failedAt < RETRY) return now < exp ? token : null;
  await (pending ??= signIn()
    .catch(e => (failedAt = Date.now(), console.error(`Openverse sign-in failed: ${e.message}`)))
    .finally(() => pending = null));
  return Date.now() < exp ? token : null;
}

// Renews the token in the background, so a search never waits on a sign-in
getToken();
setInterval(getToken, 60e3);

const json = (status, data) => Response.json(data, { status });
const authorized = h => {
  const a = Buffer.from(h || ""), b = Buffer.from(key);
  return a.length === b.length && timingSafeEqual(a, b);
};
// Openverse's own status, type and rate limit headers go back as is, so errors (e.g. a 429) still say what happened
const pick = h => new Headers([...h].filter(([k]) => /^(content-type|retry-after|x-ratelimit-)/.test(k)));

Bun.serve({
  port: PORT,
  async fetch(req) {
    const url = new URL(req.url);
    if (url.pathname === "/health") return json(200, { ok: true, signedIn: Date.now() < exp });
    if (!authorized(req.headers.get("x-ovp-key"))) return json(401, { error: "Missing or wrong X-OVP-Key" });
    if (req.method !== "GET" || !PATHS.has(url.pathname)) return json(404, { error: "Not found" });
    // Openverse's CDN caches /v1/rate_limit/ regardless of the token (for days), so it would show another app's info
    const qs = url.pathname === "/v1/rate_limit/" ? `?_=${Date.now()}` : url.search;
    const send = t => fetch(OV + url.pathname + qs, {
      headers: { "User-Agent": req.headers.get("user-agent") || UA, ...(t && { Authorization: `Bearer ${t}` }) },
      signal: AbortSignal.timeout(TIMEOUT),
    });
    try {
      const t = await getToken();
      let res = await send(t);
      if (res.status === 401 && t) res = await send(await getToken(true));
      if (!res.ok) console.warn(`Openverse ${res.status} for ${url.pathname}${url.search}`);
      return new Response(res.body, { status: res.status, headers: pick(res.headers) });
    } catch (e) {
      return json(502, { error: `Openverse: ${e.message}` });
    }
  },
});
console.log(`Listening on ${PORT}, ${id && secret ? "with" : "without"} Openverse credentials`);
