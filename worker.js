/**
 * Cloudflare Worker — CORS Proxy for Bardufoss–Senja Ski Touring Dashboard
 *
 * DEPLOYMENT STEPS:
 * ─────────────────────────────────────────────────────────────
 * 1. Go to https://dash.cloudflare.com → Workers & Pages → Create
 * 2. Choose "Create Worker" → paste this entire file → Save & Deploy
 * 3. Your worker gets a URL like: https://ski-proxy.YOUR-SUBDOMAIN.workers.dev
 * 4. In the dashboard HTML, set PROXY_BASE to that URL.
 *
 * WHAT IT PROXIES:
 *   /varsom/*   → https://api01.nve.no/hydrology/forecast/avalanche/v6.3.0/*
 *   /openmeteo/* → https://api.open-meteo.com/v1/*
 *   /vegvesen/* → https://www.vegvesen.no/api/*
 *   /yr/*       → https://api.met.no/weatherapi/*
 *
 * All responses get correct CORS headers so your browser dashboard works.
 * ─────────────────────────────────────────────────────────────
 */

const ROUTES = {
  '/varsom/':    'https://api01.nve.no/hydrology/forecast/avalanche/v6.3.0/',
  '/openmeteo/': 'https://api.open-meteo.com/v1/',
  '/vegvesen/':  'https://www.vegvesen.no/api/',
  '/yr/':        'https://api.met.no/weatherapi/',
};

const CORS_HEADERS = {
  'Access-Control-Allow-Origin':  '*',
  'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Accept',
  'Access-Control-Max-Age':       '86400',
};

// Cache TTL per route (seconds)
const CACHE_TTL = {
  '/varsom/':    1800, // 30 min — bulletins update once/day
  '/openmeteo/': 600,  // 10 min
  '/vegvesen/':  300,  // 5 min
  '/yr/':        600,  // 10 min
};

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const path = url.pathname;

    // ── Handle preflight CORS
    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    }

    // ── Only allow GET / HEAD
    if (!['GET', 'HEAD'].includes(request.method)) {
      return new Response('Method Not Allowed', { status: 405, headers: CORS_HEADERS });
    }

    // ── Root — health check
    if (path === '/' || path === '') {
      return new Response(JSON.stringify({
        status: 'ok',
        service: 'Ski Touring Dashboard Proxy',
        routes: Object.keys(ROUTES),
        timestamp: new Date().toISOString()
      }), {
        headers: { 'Content-Type': 'application/json', ...CORS_HEADERS }
      });
    }

    // ── Match route prefix
    let upstream = null;
    let ttl = 600;
    for (const [prefix, target] of Object.entries(ROUTES)) {
      if (path.startsWith(prefix)) {
        const rest = path.slice(prefix.length);
        upstream = target + rest + (url.search || '');
        ttl = CACHE_TTL[prefix] || 600;
        break;
      }
    }

    if (!upstream) {
      return new Response(JSON.stringify({ error: 'Unknown route', path }), {
        status: 404,
        headers: { 'Content-Type': 'application/json', ...CORS_HEADERS }
      });
    }

    // ── Try Cloudflare Cache first
    const cacheKey = new Request(upstream, { method: 'GET' });
    const cache    = caches.default;
    let response   = await cache.match(cacheKey);

    if (!response) {
      // Fetch from upstream
      try {
        const upstreamRes = await fetch(upstream, {
          headers: {
            'Accept':     'application/json',
            'User-Agent': 'SkiTouringDashboard/1.0 (CORS-proxy; Cloudflare Worker)',
          },
          cf: { cacheTtl: ttl, cacheEverything: true }
        });

        // Clone and add CORS headers
        const body    = await upstreamRes.arrayBuffer();
        const headers = new Headers(upstreamRes.headers);
        Object.entries(CORS_HEADERS).forEach(([k, v]) => headers.set(k, v));
        headers.set('X-Cache',       'MISS');
        headers.set('X-Upstream',    upstream);
        headers.set('Cache-Control', `public, max-age=${ttl}`);

        response = new Response(body, {
          status:  upstreamRes.status,
          headers,
        });

        // Store in cache (only cache successful responses)
        if (upstreamRes.status === 200) {
          ctx.waitUntil(cache.put(cacheKey, response.clone()));
        }

      } catch (err) {
        return new Response(JSON.stringify({
          error:    'Upstream fetch failed',
          upstream,
          message:  err.message
        }), {
          status: 502,
          headers: { 'Content-Type': 'application/json', ...CORS_HEADERS }
        });
      }
    } else {
      // Cache hit — add header
      const headers = new Headers(response.headers);
      headers.set('X-Cache', 'HIT');
      response = new Response(response.body, { status: response.status, headers });
    }

    return response;
  }
};
