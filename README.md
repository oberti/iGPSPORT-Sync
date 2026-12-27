# iGPSPORT Sync v2 - Intervals.icu read-only
Replace only `src/index.js` and `public/index.html` in the existing GitHub repository, preserving the existing `wrangler.jsonc` and `package.json`.

The Cloudflare Worker reads `INTERVALS_API_KEY` from its secret environment binding and calls the official Intervals.icu API with Basic authentication (username `API_KEY`). The key never appears in browser responses. `GET /api/activities?days=30` reads completed activities; `GET /api/planned?days=7` reads future calendar workouts.

IMPORTANT: Keep Cloudflare Access configured for **All traffic**, including production and preview, with only your own email allowed. This starter relies on Cloudflare Access enforcement at the edge. No write/upload functionality is enabled.

After committing changes, inspect the Cloudflare deployment. If the secret was added to the wrong environment, add `INTERVALS_API_KEY` as a Secret for production. Never commit it to GitHub.

Known limitations: dates use UTC (may differ by one day at midnight local time); response data is raw, with no pagination; planned workouts are only displayed, not uploaded to iGPSPORT. No real account testing was possible here.
