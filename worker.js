// Backend only. Set CDOT_API_KEY as an encrypted Cloudflare Worker Secret.
const ORIGIN = 'https://richlaabs69.github.io';
const FEEDS = ['roadConditions', 'incidents', 'plannedEvents', 'weatherStations'];
const WYDOT_URL = 'https://wyoroad.info/pls/Browse/WRR.RoutesResults?SelectedRoute=I25';

function plainText(html) {
  return html.replace(/<[^>]*>/g, ' ').replace(/&#(x[0-9a-f]+|\d+);/gi, (_, n) => String.fromCodePoint(n[0].toLowerCase() === 'x' ? parseInt(n.slice(1), 16) : Number(n)))
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/\s+/g, ' ').trim();
}
function mountainTime(text) {
  const m = text.match(/^([A-Z][a-z]{2}) (\d{1,2}), (\d{4}), (\d{1,2}):(\d{2}) (AM|PM)$/);
  if (!m) throw Error('invalid_schema');
  const month = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'].indexOf(m[1]);
  const hour = Number(m[4]) % 12 + (m[6] === 'PM' ? 12 : 0);
  if (month < 0) throw Error('invalid_schema');
  const local = Date.UTC(Number(m[3]), month, Number(m[2]), hour, Number(m[5]));
  const fmt = new Intl.DateTimeFormat('en-US', {timeZone:'America/Denver',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
  const candidates = [6,7].map(offset => local + offset * 3600000).filter(t => {
    const p = Object.fromEntries(fmt.formatToParts(t).map(x => [x.type, x.value]));
    return Number(p.year) === Number(m[3]) && Number(p.month) === month + 1 && Number(p.day) === Number(m[2]) && Number(p.hour) === hour && Number(p.minute) === Number(m[5]);
  });
  // An ambiguous fall-back hour cannot be given a verified timestamp.
  return candidates.length === 1 ? new Date(candidates[0]).toISOString() : null;
}
function parseWyoming(html) {
  const rows = [...html.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)];
  const matches = [];
  for (const row of rows) {
    const cells = [...row[1].matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/gi)].map(c => plainText(c[1]));
    const index = cells.indexOf('Between the Colorado State Line and Cheyenne');
    if (index < 0) continue;
    const [location, conditions, advisories, restrictions, reportedTimeMountain] = cells.slice(index, index + 5);
    if (![conditions, advisories, restrictions, reportedTimeMountain].every(Boolean)) throw Error('invalid_schema');
    matches.push({ location, conditions, advisories, restrictions, reportedTimeMountain,
      reportedAt: mountainTime(reportedTimeMountain), direction: null });
  }
  if (matches.length !== 1) throw Error('invalid_schema');
  return matches[0];
}
async function readWyoming(signal) {
  try {
    const response = await fetch(WYDOT_URL, {signal, redirect:'manual'});
    if (!response.ok) throw Error('upstream_unavailable');
    const report = parseWyoming(await response.text());
    return { source:'WYDOT 511', sourceUrl:WYDOT_URL, complete:true, fetchedAt:new Date().toISOString(), report };
  } catch {
    return { source:'WYDOT 511', sourceUrl:WYDOT_URL, complete:false, error:'wydot_unavailable_or_invalid', report:null };
  }
}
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
    const cacheKey = new Request(url.origin + '/internal-cache/feeds-v2');
    const cached = await caches.default.match(cacheKey);
    if (cached) return cached;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 20000);
    try {
      const wyomingPending = readWyoming(controller.signal);
      const results = await Promise.all(FEEDS.map(async name => {
        try { return [name, await readFeed(name, env.CDOT_API_KEY, controller.signal)]; }
        catch (e) {
          const code = /^(upstream_http_\d{3}|invalid_schema|pagination_loop|pagination_limit|upstream_authentication_rejected|upstream_invalid_json)$/.test(e.message)
            ? e.message : e.name === 'AbortError' ? 'upstream_timeout' : e.name === 'TypeError' ? 'upstream_network_error' : 'upstream_unavailable';
          return [name, { status: 'unavailable', complete: false, error: code, features: [] }];
        }
      }));
      const feeds = Object.fromEntries(results);
      const wyoming = await wyomingPending;
      const complete = Object.values(feeds).every(feed => feed.complete);
      const response = reply({ source: 'CDOT COtrip', fetchedAt: new Date().toISOString(),
        complete, feeds, wyoming }, complete ? 200 : 502);
      if (complete && wyoming.complete) {
        response.headers.set('Cache-Control', 'public, max-age=300');
        ctx.waitUntil(caches.default.put(cacheKey, response.clone()));
      }
      return response;
    } finally { clearTimeout(timer); }
  }
};
