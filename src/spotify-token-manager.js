export class SpotifyTokenManager {
  constructor(env) {
    this.env = env;
    this.kv = env.SPOTIFY_TOKENS;
  }

  async exchange(params) {
    const { SPOTIFY_CLIENT_ID, SPOTIFY_CLIENT_SECRET } = this.env;
    const response = await fetch("https://accounts.spotify.com/api/token", {
      method: "POST",
      headers: { Authorization: "Basic " + btoa(SPOTIFY_CLIENT_ID + ":" + SPOTIFY_CLIENT_SECRET) },
      body: new URLSearchParams(params),
    });
    const data = await response.json();
    if (!response.ok) {
      if (data.error === "invalid_grant") throw new Error("invalid_grant");
      throw new Error("token endpoint " + response.status);
    }
    if (!data.access_token || !data.expires_in) throw new Error("invalid token response");
    return data;
  }

  async save(data, previous) {
    const refresh_token = data.refresh_token || previous;
    if (!refresh_token) throw new Error("missing refresh token");
    await this.kv.put("spotify_oauth", JSON.stringify({
      access_token: data.access_token, refresh_token,
      expires_at: Date.now() + data.expires_in * 1000,
      updated_at: new Date().toISOString(), ownerOnly: true,
    }));
    return data.access_token;
  }

  async getAccessToken(force = false) {
    const cached = await this.kv.get("spotify_oauth", "json");
    if (!force && cached?.access_token && cached.expires_at > Date.now() + 60000)
      return cached.access_token;
    const candidates = new Set([cached?.refresh_token]);
    if (!cached?.ownerOnly) candidates.add(this.env.SPOTIFY_REFRESH_TOKEN);
    for (const refresh_token of candidates) {
      if (!refresh_token) continue;
      try {
        const data = await this.exchange({ grant_type: "refresh_token", refresh_token });
        return await this.save(data, refresh_token);
      } catch (error) {
        if (error.message !== "invalid_grant") throw error;
      }
    }
    throw new Error("owner must reconnect Spotify");
  }
}
