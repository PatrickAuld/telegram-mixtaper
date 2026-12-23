import test from "node:test";
import assert from "node:assert/strict";
import worker from "./src/worker.js";

const id = "4iV5W9uYEdYUVa79Axb7Rh";
const link = "https://open.spotify.com/intl-us/track/" + id + "?si=x";
const base = "https://bot.example";
function setup(t, handle) {
  const store = new Map();
  const env = {
    SPOTIFY_PLAYLIST_ID: "list", SPOTIFY_USER_ID: "owner", SPOTIFY_REFRESH_TOKEN: "secret",
    SPOTIFY_TOKENS: {
      get: async (key, type) => type === "json" ? JSON.parse(store.get(key) || "null") : store.get(key),
      put: async (key, value) => store.set(key, value),
    },
  };
  t.mock.method(globalThis, "fetch", handle);
  const post = update => worker.fetch(new Request(base + "/webhook", {
    method: "POST", body: JSON.stringify({ update_id: 45, ...update }),
  }), env);
  return { store, env, post };
}
const tokens = { access_token: "fresh", expires_in: 3600, refresh_token: "rotated", scope: "playlist-modify-public" };
test("channel caption and hidden links use one owner write, even on redelivery", async t => {
  let writes = 0;
  const { post, store } = setup(t, (url, opts) => {
    if (url.endsWith("/token")) {
      assert.equal(opts.body.get("refresh_token"), "secret");
      return Response.json(tokens);
    }
    assert.equal(url, "https://api.spotify.com/v1/playlists/list/items");
    assert.equal(opts.headers.Authorization, "Bearer fresh");
    assert.deepEqual(JSON.parse(opts.body), { uris: ["spotify:track:" + id], position: 0 });
    writes++;
    return Response.json({}, { status: 201 });
  });
  store.set("spotify_user_oauth:2", JSON.stringify({ access_token: "other", expires_at: Date.now()+999999 }));
  const update = { channel_post: { from: { id: 2 }, caption: link, caption_entities: [{ url: link }] } };
  assert.equal((await post(update)).status, 200);
  assert.equal((await post(update)).status, 200);
  assert.equal(writes, 1);
  assert.equal(JSON.parse(store.get("spotify_oauth")).refresh_token, "rotated");
});
test("ignored messages never contact Spotify", async t => {
  const { post } = setup(t, () => assert.fail());
  assert.equal((await post({ message: { text: "/link https://open.spotify.com/album/" + id } })).status, 200);
});
test("refresh rejection never uses a stale access token", async t => {
  const { post, env, store } = setup(t, () => Response.json({ error: "invalid_grant" }, { status: 400 }));
  env.SPOTIFY_ACCESS_TOKEN = "expired";
  assert.equal((await post({ message: { text: link } })).status, 503);
  assert.equal(fetch.mock.callCount(), 1);
  assert.equal(store.size, 0);
});
test("retry once on 401, keep failed writes retryable", async t => {
  const { post, store } = setup(t, url => url.endsWith("/token") ? Response.json(tokens) : new Response(null, { status: 401 }));
  store.set("spotify_oauth", JSON.stringify({ access_token: "old", expires_at: Date.now()+999999 }));
  assert.equal((await post({ message: { entities: [{ url: link }] } })).status, 503);
  assert.equal(fetch.mock.callCount(), 3);
  assert.ok(!store.has("added:45"));
});
for (const user of ["owner", "stranger"]) test("reconnect as " + user, async t => {
  const { env, store } = setup(t, url => Response.json(url.endsWith("/token") ? tokens : url.endsWith("/me") ? { id: user } : { public: true }));
  const start = await worker.fetch(new Request(base + "/spotify/link"), env);
  const state = new URL(start.headers.get("location")).searchParams.get("state");
  const url = base + "/spotify/callback?code=x&state=" + state;
  assert.equal((await worker.fetch(new Request(url), env)).status, 400);
  const response = await worker.fetch(new Request(url, { headers: { cookie: start.headers.get("set-cookie").split(";")[0] } }), env);
  assert.equal(response.status, user === "owner" ? 200 : 403);
  assert.equal(store.has("spotify_oauth"), user === "owner");
});
