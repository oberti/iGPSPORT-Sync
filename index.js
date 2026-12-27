// Cloudflare Workers starter. No credentials or activity data are stored.
export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === '/api/status') {
      return Response.json({stage:'starter', igpsport:'not_connected', intervals:'not_connected', dropbox:'not_connected', planned_upload:'not_implemented'}, {headers:{'Cache-Control':'no-store'}});
    }
    if (url.pathname.startsWith('/api/')) {
      return Response.json({error:'Integration not yet enabled. Configure authentication and API connectors before syncing.'},{status:501,headers:{'Cache-Control':'no-store'}});
    }
    return env.ASSETS.fetch(request);
  }
};
