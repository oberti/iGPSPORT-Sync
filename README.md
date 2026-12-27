# iGPSPORT Sync - Cloudflare starter

Deployable **website shell**, not a working synchronization service yet. It deliberately does not accept credentials, fetch activities, or upload workouts until authentication, D1 persistence, and private API validation are implemented.

## Upload to GitHub
1. Extract this ZIP locally.
2. In your GitHub repository, choose Add file > Upload files.
3. Upload the contents of this directory **at repository root**, including `wrangler.jsonc`, `package.json`, `src/index.js`, and `public/index.html` (preserve folders).
4. Commit changes. Do not upload API keys or passwords.

## Cloudflare build settings
Project name: `igpsport-sync`
Build command: leave empty
Deploy command: `npx wrangler deploy`
Preview command: leave default
Protect with Cloudflare Access: enable before sharing a deployment link; configure an email allowlist for your own address.

The Worker serves static assets and `/api/status`. All other `/api/*` endpoints return 501 until implemented. This avoids a misleading or insecure 'working' sync button.

Next development milestones: Cloudflare Access policy, D1 binding/schema, secret storage, read-only iGPSPORT/Intervals integrations, robust deduplication, Dropbox OAuth, planned workout write API validation (including HR targets on BiNavi Ultra), then enable sync buttons.
