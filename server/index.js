// Entry point. Cloudflare serves the files in /public itself; only /api, /hub and /i come here.
export { Watch } from './watch.js';

const refuse = (error, status) => Response.json({ error }, { status });

export default {
  async fetch(request, env) {
    const url = new URL(request.url), write = !['GET', 'HEAD'].includes(request.method), origin = request.headers.get('Origin');
    // Cross-site protection: writes need a header other sites cannot send, and requests carrying an Origin must come from this site.
    if (origin !== null && origin !== url.origin) return refuse('Not allowed.', 403);
    if (write && request.headers.get('X-Watch') !== '1') return refuse('Not allowed.', 403);
    try {
      // One object holds the database and all live connections. The hint asks for the location nearest to Africa.
      const response = await env.WATCH.get(env.WATCH.idFromName('main'), { locationHint: 'afr' }).fetch(request);
      if (response.status === 101) return response;
      const out = new Response(response.body, response);
      out.headers.set('X-Content-Type-Options', 'nosniff');
      if (!out.headers.has('Cache-Control')) out.headers.set('Cache-Control', 'no-store');
      return out;
    } catch (e) {
      console.error(e);
      return refuse('The watch server is not available right now. Please try again.', 503);
    }
  }
};
