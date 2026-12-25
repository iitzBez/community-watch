// Entry point. Cloudflare serves the files in /public itself; only /api, /hub and /i come here.
export { Watch } from './watch.js';

// Answers from here are data, never pages: nothing in them may run, load or be framed. The report page sets its own, looser policy.
const HEADERS = {
  'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'", 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'no-referrer',
  'Cross-Origin-Resource-Policy': 'same-origin', 'Strict-Transport-Security': 'max-age=31536000', 'X-Robots-Tag': 'noindex'
};
const refuse = (error, status) => Response.json({ error }, { status, headers: { ...HEADERS, 'Cache-Control': 'no-store' } });

export default {
  async fetch(request, env) {
    const url = new URL(request.url), write = !['GET', 'HEAD'].includes(request.method), origin = request.headers.get('Origin');
    // Passwords and cookies only ever travel encrypted. Browsers already insist on that for .dev addresses.
    if (url.protocol === 'http:' && !['localhost', '127.0.0.1'].includes(url.hostname)) return refuse('Use https.', 403);
    // Cross-site protection: writes need a header other sites cannot send, and requests carrying an Origin must come from this site.
    if (origin !== null && origin !== url.origin) return refuse('Not allowed.', 403);
    if (write && request.headers.get('X-Watch') !== '1') return refuse('Not allowed.', 403);
    try {
      // One object holds the database and all live connections. The hint asks for the location nearest to Africa.
      const response = await env.WATCH.get(env.WATCH.idFromName('main'), { locationHint: 'afr' }).fetch(request);
      if (response.status === 101) return response;
      const out = new Response(response.body, response);
      for (const [name, value] of Object.entries(HEADERS)) if (!out.headers.has(name)) out.headers.set(name, value);
      if (!out.headers.has('Cache-Control')) out.headers.set('Cache-Control', 'no-store');
      return out;
    } catch (e) {
      console.error(e);
      return refuse('The watch server is not available right now. Please try again.', 503);
    }
  }
};
