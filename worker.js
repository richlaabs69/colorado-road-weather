// Backend only. Set CDOT_API_KEY as an encrypted Cloudflare Worker Secret.
const ORIGIN = 'https://richlaabs69.github.io';
const FEEDS = ['roadConditions', 'incidents', 'plannedEvents', 'weatherStations'];
const FIELDS = ['id', 'name', 'publicName', 'routeName', 'routeId', 'primaryMP',
  'secondaryMP', 'primaryLatitude', 'primaryLongitude', 'secondaryLatitude',
  'secondaryLongitude', 'marker', 'startMarker', 'endMarker', 'direction',
  'lastUpdated', 'status', 'severity', 'type', 'startTime', 'clearTime',
  'travelerInformationMessage', 'additionalImpacts', 'laneImpacts',
  'communicationStatus'];

function clean(feature) {
  const source = feature.properties;
  if (!source || typeof source !== 'object') throw new Error('invalid_schema');
  const properties = Object.fromEntries(FIELDS.filter(k => k in source).map(k => [k, source[k]]));
  if (Array.isArray(source.currentConditions)) {
    properties.currentConditions = source.currentConditions.map(c =>
      Object.fromEntries(['id', 'conditionDescription', 'startTime', 'endTime',
        'confirmationTime', 'updateTime', 'sourceType', 'additionalData']
        .filter(k => k in c).map(k => [k, c[k]])));
  }
  if (Array.isArray(source.sensors)) {
    properties.sensors = source.sensors.map(s =>
      Object.fromEntries(['id', 'name', 'type', 'currentReading']
        .filter(k => k in s).map(k => [k, s[k]])));
  }
  return { type: 'Feature', geometry: feature.geometry || null, properties };
}

async function readFeed(name, key, signal) {
  const features = [], seen = new Set();
  let offset = '', timestamp = null;
  for (let page = 0; page < 10; page++) {
    const url = new URL('https://data.cotrip.org/api/v1/' + name);
    url.searchParams.set('apiKey', key);
    url.searchParams.set('limit', '500');
    if (name === 'roadConditions') url.searchParams.set('skipGeometry', 'true');
    if (offset) url.searchParams.set('offset', offset);
    const response = await fetch(url, { signal, redirect: 'manual' });
    if (!response.ok) throw new Error('upstream_http_' + response.status);
    const text = await response.text();
    if (/^Not Authorized/i.test(text)) throw new Error('upstream_authentication_rejected');
    let body;
    try { body = JSON.parse(text); } catch { throw new Error('upstream_invalid_json'); }
    if (body.type !== 'FeatureCollection' || !Array.isArray(body.features)) {
      throw new Error('invalid_schema');
    }
    features.push(...body.features.map(clean));
    timestamp ||= response.headers.get('Timestamp');
    const next = response.headers.get('Next-Offset');
    if (!next || /^(none|null)$/i.test(next)) {
      return { status: 'available', complete: true, fetchedAt: new Date().toISOString(),
        upstreamTimestamp: timestamp, features };
    }
    if (seen.has(next)) throw new Error('pagination_loop');
    seen.add(next);
    offset = next;
  }
  throw new Error('pagination_limit');
}

export default {
  async fetch(request, env, ctx) {
    const headers = { 'Content-Type': 'application/json; charset=utf-8',
      'Access-Control-Allow-Origin': ORIGIN, 'Vary': 'Origin',
      'Access-Control-Allow-Methods': 'GET, OPTIONS',
      'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-store' };
    const reply = (body, status = 200) => new Response(JSON.stringify(body), { status, headers });
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers });
    if (request.method !== 'GET') return reply({ error: 'method_not_allowed' }, 405);
    const url = new URL(request.url);
    if (url.pathname === '/api/health') {
      return reply({ service: 'Colorado Road Watch API', configured: Boolean(env.CDOT_API_KEY) });
    }
    if (url.pathname !== '/api/feeds' || url.search) return reply({ error: 'not_found' }, 404);
    if (!env.CDOT_API_KEY) return reply({ error: 'CDOT_API_KEY_not_configured' }, 503);
    const cacheKey = new Request(url.origin + '/internal-cache/feeds-v1');
    const cached = await caches.default.match(cacheKey);
    if (cached) return cached;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 20000);
    try {
      const results = await Promise.all(FEEDS.map(async name => {
        try { return [name, await readFeed(name, env.CDOT_API_KEY, controller.signal)]; }
        catch (e) {
          const code = /^(upstream_http_\d{3}|invalid_schema|pagination_loop|pagination_limit|upstream_authentication_rejected|upstream_invalid_json)$/.test(e.message)
            ? e.message : e.name === 'AbortError' ? 'upstream_timeout' : e.name === 'TypeError' ? 'upstream_network_error' : 'upstream_unavailable';
          return [name, { status: 'unavailable', complete: false, error: code, features: [] }];
        }
      }));
      const feeds = Object.fromEntries(results);
      const complete = Object.values(feeds).every(feed => feed.complete);
      const response = reply({ source: 'CDOT COtrip', fetchedAt: new Date().toISOString(),
        complete, feeds }, complete ? 200 : 502);
      if (complete) {
        response.headers.set('Cache-Control', 'public, max-age=300');
        ctx.waitUntil(caches.default.put(cacheKey, response.clone()));
      }
      return response;
    } finally { clearTimeout(timer); }
  }
};
