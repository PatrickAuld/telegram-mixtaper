# Telegram Mixtaper

The Cloudflare Worker adds Spotify track links and URIs from Telegram messages and channel posts to the top of one playlist. It accepts captions, hidden links and spotify.link redirects. It ignores other services, commands, albums and playlists.

Run `npm test` and deploy with `npm run deploy`. Set SPOTIFY_CLIENT_ID and SPOTIFY_CLIENT_SECRET as Worker secrets. Configure SPOTIFY_USER_ID and SPOTIFY_PLAYLIST_ID in wrangler.toml. Register the HTTPS Worker URL ending in /spotify/callback in Spotify’s developer dashboard. Visit /spotify/link as the configured owner to authorize or renew access. Only that account can replace the spotify_oauth record in SPOTIFY_TOKENS. The legacy SPOTIFY_REFRESH_TOKEN is a bootstrap fallback until the first successful refresh or sign-in.

Point Telegram at /webhook. Set TELEGRAM_WEBHOOK_SECRET to match Telegram’s setWebhook secret_token when configuring authenticated delivery. Failed Spotify writes return 503 for Telegram retries. KV delivery receipts suppress recent redeliveries on a best-effort basis.

The separate local polling scripts are development tools. Use the Worker for production.
