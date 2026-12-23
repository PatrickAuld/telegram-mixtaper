import { SpotifyTokenManager } from "./spotify-token-manager.js";

const api = "https://api.spotify.com/v1";
const scopes = ["playlist-modify-public", "playlist-modify-private", "playlist-read-private", "user-read-private"];
const bearer = token => ({ Authorization: "Bearer " + token });

async function connect(request, url, env) {
  const redirect_uri = url.origin + "/spotify/callback";
  const headers = new Headers({ "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" });
  if (url.pathname === "/spotify/link") {
    const state = crypto.randomUUID();
    headers.set("Set-Cookie", "__Host-mixtape=" + state + "; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=600");
    headers.set("Location", "https://accounts.spotify.com/authorize?" + new URLSearchParams({
      response_type: "code", client_id: env.SPOTIFY_CLIENT_ID, redirect_uri,
      scope: scopes.join(" "), state, show_dialog: "true",
    }));
    return new Response(null, { status: 302, headers });
  }
  const code = url.searchParams.get("code");
  const state = url.searchParams.get("state");
  const cookie = request.headers.get("cookie")?.match(/(?:^|;\s*)__Host-mixtape=([^;]+)/)?.[1];
  if (!code || !state || state !== cookie)
    return new Response("Sign-in canceled or expired. Start again at /spotify/link.", { status: 400, headers });
  headers.set("Set-Cookie", "__Host-mixtape=; Path=/; Secure; HttpOnly; Max-Age=0");
  const manager = new SpotifyTokenManager(env);
  const data = await manager.exchange({ grant_type: "authorization_code", code, redirect_uri });
  const options = { headers: bearer(data.access_token) };
  const profile = await fetch(api + "/me", options);
  if (!profile.ok || !env.SPOTIFY_USER_ID || (await profile.json()).id !== env.SPOTIFY_USER_ID)
    return new Response("Only the configured Spotify owner can connect.", { status: 403, headers });
  const playlist = await fetch(api + "/playlists/" + env.SPOTIFY_PLAYLIST_ID + "?fields=public", options);
  if (!playlist.ok) throw new Error("playlist lookup " + playlist.status);
  const required = (await playlist.json()).public ? "playlist-modify-public" : "playlist-modify-private";
  if (!data.scope?.split(" ").includes(required)) throw new Error("missing playlist permission");
  await manager.save(data);
  return new Response("Spotify connected. Playlist access verified. You can close this tab.", { headers });
}

async function tracks(message) {
  const entities = [...(message.entities || []), ...(message.caption_entities || [])];
  const text = [message.text, message.caption, ...entities.map(e => e.url)].join(" ");
  const direct = /(?:https?:\/\/open\.spotify\.com\/(?:intl-[a-z-]+\/)?(?:embed\/)?track\/|spotify:track:)([a-z0-9]{22})\b/i;
  const links = new RegExp(direct.source + "|https?://spotify\\.link/[a-z0-9_-]+", "gi");
  const ids = new Set();
  for (const [link, id] of text.matchAll(links)) {
    if (id) ids.add(id);
    else {
      const response = await fetch(link.replace(/^http:/i, "https:"), { redirect: "manual" });
      const location = response.headers.get("location") || "";
      const resolved = location.match(direct);
      if (resolved?.index === 0) ids.add(resolved[1]);
    }
  }
  return Array.from(ids, id => "spotify:track:" + id);
}

async function submit(update, env) {
  const message = update.message || update.channel_post;
  if (!message) return;
  const uris = await tracks(message);
  if (!uris.length) return;
  const key = Number.isSafeInteger(update.update_id) ? "added:" + update.update_id : null;
  if (key && await env.SPOTIFY_TOKENS.get(key)) return;
  const manager = new SpotifyTokenManager(env);
  let token = await manager.getAccessToken();
  while (uris.length) {
    const batch = uris.splice(-100);
    const add = () => fetch(api + "/playlists/" + env.SPOTIFY_PLAYLIST_ID + "/items", {
      method: "POST", headers: { ...bearer(token), "Content-Type": "application/json" },
      body: JSON.stringify({ uris: batch, position: 0 }),
    });
    let response = await add();
    if (response.status === 401) {
      token = await manager.getAccessToken(true);
      response = await add();
    }
    if (!response.ok) throw new Error("playlist write " + response.status);
    console.log("Added tracks", batch.length);
  }
  if (key) await env.SPOTIFY_TOKENS.put(key, "1", { expirationTtl: 172800 })
    .catch(() => console.warn("Could not save delivery receipt"));
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    try {
      if (request.method === "GET" && url.pathname === "/") return new Response("OK");
      if (request.method === "GET" && ["/spotify/link", "/spotify/callback"].includes(url.pathname))
        return await connect(request, url, env);
      if (request.method !== "POST" || url.pathname !== "/webhook") return new Response("Not found", { status: 404 });
      if (env.TELEGRAM_WEBHOOK_SECRET && request.headers.get("X-Telegram-Bot-Api-Secret-Token") !== env.TELEGRAM_WEBHOOK_SECRET)
        return new Response("Forbidden", { status: 403 });
      await submit(await request.json(), env);
      return new Response("OK");
    } catch (error) {
      console.error("Mixtaper", /^(owner must reconnect Spotify|invalid_grant|missing playlist permission|(playlist write|playlist lookup|token endpoint) \d{3})$/.test(error.message) ? error.message : "request failed");
      return new Response("Spotify unavailable. The owner can reconnect at /spotify/link.", { status: 503 });
    }
  },
};
