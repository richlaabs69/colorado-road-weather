// Backend only. Set CDOT_API_KEY as an encrypted Cloudflare Worker Secret.
const ORIGIN = 'https://richlaabs69.github.io';
const WEATHER_POINTS = [
  "40.15,-106.91",
  "40.06,-106.9",
  "40.08,-106.56",
  "40.06,-106.39",
  "39.88,-106.69",
  "39.86,-106.65",
  "39.7,-106.68",
  "39.06,-108.55",
  "39.2,-108.3",
  "39.53,-107.78",
  "39.55,-107.32",
  "39.56,-107.18",
  "39.65,-106.83",
  "39.64,-106.59",
  "39.63,-106.52",
  "39.64,-106.37",
  "39.53,-106.22",
  "39.5,-106.15",
  "39.57,-106.1",
  "39.63,-106.07",
  "39.68,-105.92",
  "39.71,-105.7",
  "39.74,-105.51",
  "39.72,-105.4",
  "39.74,-104.99",
  "41.14,-104.82",
  "41,-104.91",
  "40.58,-105",
  "40.4,-104.99",
  "39.37,-104.86",
  "39.1,-104.86",
  "38.83,-104.83",
  "38.27,-104.61",
  "37.63,-104.77",
  "37.17,-104.5",
  "36.9944,-104.4805"
];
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
// District Comments is a distinct official table, not the pavement table.
// WYDOT 2024 Vehicle Miles Book documents Cheyenne south urban limits at MP 7.03.
// Only MPs before that verified boundary are automatically inside the southern approach;
// comments elsewhere with an explicit Cheyenne/state-line reference remain uncertain.
const WY_SOUTH_URBAN_MP=7.03;
function parseWyomingIncidents(html) {
  const text=plainText(html);
  const districtRows=[...html.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)]
    .map(row=>[...row[1].matchAll(/<t[dh]\b[^>]*>([\s\S]*?)<\/t[dh]>/gi)].map(c=>plainText(c[1])))
    .filter(c=>c[0]?.match(/^District 1\s*\(Southeast\)$/i));
  if(!/District Comments/i.test(text)||districtRows.length!==1||districtRows[0].length<2)
    return {complete:false,events:[],uncertain:[],error:'district_comments_unverified'};
  const messages=districtRows[0].slice(1).join(' ');
  const chunks=[...messages.matchAll(/\b((?:I|US|WY)\s*-?\s*\d+)\s*:\s*([\s\S]*?)(?=\b(?:I|US|WY)\s*-?\s*\d+\s*:|$)/gi)];
  const events=[],uncertain=[];
  for(const c of chunks) {
    if(c[1].replace(/[-\s]/g,'').toUpperCase()!=='I25')continue;
    const message=c[2].trim();
    if(!message)continue;
    const mp=[...message.matchAll(/\bmile\s*(?:post|marker)s?\s*(\d+(?:\.\d+)?)/gi)].map(m=>Number(m[1]));
    const direction=message.match(/\b(NORTHBOUND|SOUTHBOUND|BOTH DIRECTIONS)\b/i)?.[1].toLowerCase()||null;
    const entry={message,milepost:mp.length===1?mp[0]:null,direction,reportedAt:null};
    if(mp.length===1&&mp[0]>=0&&mp[0]<WY_SOUTH_URBAN_MP) events.push(entry);
    else if(mp.length!==1||/\bCheyenne\b|Colorado state line/i.test(message)) uncertain.push(entry);
  }
  // Unexpected non-empty comments without recognizable route prefixes are not an all-clear.
  if(messages.trim()&&!chunks.length&&!/^(none|no comments)[.!]?$/i.test(messages.trim()))
    return {complete:false,events,uncertain,error:'district_comments_unrecognized'};
  return {complete:true,events,uncertain};
}
async function readWyoming(signal) {
  try {
    const response = await fetch(WYDOT_URL, {signal, redirect:'manual'});
    if (!response.ok) throw Error('upstream_unavailable');
    const html=await response.text();
    const incidents=parseWyomingIncidents(html);
    let report=null;
    try {report=parseWyoming(html);}catch{}
    return { source:'WYDOT 511', sourceUrl:WYDOT_URL, complete:!!report, fetchedAt:new Date().toISOString(), report, incidents,
      ...(!report?{error:'wydot_pavement_unverified'}:{}) };
  } catch {
    return { source:'WYDOT 511', sourceUrl:WYDOT_URL, complete:false, error:'wydot_unavailable_or_invalid', report:null,incidents:{complete:false,events:[],uncertain:[]} };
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
    let response;
    for(let attempt=0;attempt<2;attempt++){
      try{response=await fetch(url,{signal,redirect:'manual'});}
      catch(e){if(page===0&&attempt===0&&!signal.aborted&&e instanceof TypeError)continue;throw e;}
      const retryAfter=response.headers.get('Retry-After');
      if(page===0&&attempt===0&&(response.status===429||response.status>=500)&&(!retryAfter||Number(retryAfter)<=1)){
        await new Promise(resolve=>setTimeout(resolve,retryAfter?Number(retryAfter)*1000:250));continue;
      }
      break;
    }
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


const cacheRequest=(origin,name)=>new Request(origin+'/internal-cache/phase1/'+encodeURIComponent(name));
async function cacheRead(origin,name) {
  try {const r=await caches.default.match(cacheRequest(origin,name));return r?await r.json():null;}catch{return null;}
}
async function cacheWrite(origin,name,value,ctx,seconds=86400) {
  const task=Promise.resolve().then(()=>caches.default.put(cacheRequest(origin,name),new Response(JSON.stringify(value),{headers:{'Content-Type':'application/json','Cache-Control':'public, max-age='+seconds}}))).catch(()=>{});
  ctx.waitUntil(task);
  await task;
}
function errorCode(e) {
  return /^(upstream_http_\d{3}|invalid_schema|pagination_loop|pagination_limit|upstream_authentication_rejected|upstream_invalid_json|upstream_timeout|upstream_network_error|upstream_dns_error|upstream_tls_error|upstream_connection_error|upstream_resource_limit|upstream_redirect_rejected|upstream_rate_limited|upstream_batch_deadline)$/.test(e?.message)
    ? e.message : e?.name==='AbortError'?'upstream_timeout':e?.name==='TypeError'?'upstream_network_error':'upstream_unavailable';
}
async function cachedSource(origin,name,ttlMs,ctx,load,inFlight=new Map()) {
  const old=await cacheRead(origin,name);
  const age=Date.now()-Date.parse(old?.fetchedAt);
  if(old?.complete&&age>=0&&age<=ttlMs)return {...old,cache:'hit'};
  const key=origin+'/'+name;
  if(inFlight.has(key))return inFlight.get(key);
  const pending=(async()=>{
    try {
      const result=await load();
      if(!result?.complete)throw Error(result?.error||'invalid_schema');
      await cacheWrite(origin,name,result,ctx);
      return {...result,cache:'miss'};
    }catch(e){return {complete:false,error:errorCode(e),lastGood:old?.complete?old:null};}
  })();
  inFlight.set(key,pending);
  try{return await pending;}finally{inFlight.delete(key);}
}
// Keep NWS calls bounded and report only allowlisted error categories. Never
// return exception messages, response bodies, redirect URLs, or credentials.
const NWS_ORIGIN='https://api.weather.gov';
const NWS_UA='ColoradoRoadWeatherCommandCenter/phase1.2 (https://richlaabs69.github.io/colorado-road-weather/)';
const NWS_BATCH_MS=32000;
const NWS_TIMEOUT_MS=5000;
const NWS_WORKERS=2;
const NWS_BATCH_SIZE=4;
function nwsURL(input) {
  let u;
  try {u=new URL(input);}catch{throw Error('invalid_schema');}
  if(u.origin!==NWS_ORIGIN||u.username||u.password||u.hash)throw Error('invalid_schema');
  if(/^\/points\/-?\d+(?:\.\d+)?,-?\d+(?:\.\d+)?$/.test(u.pathname)&&!u.search)return u;
  if(/^\/gridpoints\/[A-Z]{3}\/\d+,\d+\/forecast\/hourly$/.test(u.pathname)&&!u.search)return u;
  if(u.pathname==='/alerts/active'&&[...u.searchParams].length===1&&/^-?\d+(?:\.\d+)?,-?\d+(?:\.\d+)?$/.test(u.searchParams.get('point')||''))return u;
  throw Error('invalid_schema');
}
function nwsIdentity(u) {
  const coords=v=>v.split(',').map(Number).join(',');
  if(u.pathname.startsWith('/points/'))return 'points:'+coords(u.pathname.slice(8));
  if(u.pathname==='/alerts/active')return 'alerts:'+coords(u.searchParams.get('point'));
  return u.pathname;
}
function nwsTransportCode(e) {
  if(e?.name==='AbortError'||e?.name==='TimeoutError')return 'upstream_timeout';
  // Match locally; never expose the raw runtime message.
  const m=String(e?.message||'');
  if(/subrequest|resource limit|too many connections/i.test(m))return 'upstream_resource_limit';
  if(/DNS|resolve host|ENOTFOUND|EAI_AGAIN/i.test(m))return 'upstream_dns_error';
  if(/TLS|SSL|certificate/i.test(m))return 'upstream_tls_error';
  if(/connection (?:lost|reset|refused)|ECONNRESET|ECONNREFUSED/i.test(m))return 'upstream_connection_error';
  return 'upstream_network_error';
}
async function discardNwsBody(r) {try{await r.body?.cancel();}catch{}}
async function timedNws(url,validator,budget) {
  const original=nwsURL(url);
  for(let attempt=0;attempt<2;attempt++){
    if(budget.rateLimited)throw Error('upstream_rate_limited');
    const remaining=budget.deadline-Date.now();
    if(remaining<=0)throw Error('upstream_batch_deadline');
    const c=new AbortController(),timer=setTimeout(()=>c.abort(),Math.min(NWS_TIMEOUT_MS,remaining));
    let retry=false, retryDelay=0;
    try {
      let target=original;
      for(let hop=0;hop<=1;hop++){
        let r;
        try{
          r=await fetch(target.href,{signal:c.signal,redirect:'manual',headers:{
            'User-Agent':NWS_UA,'Accept':'application/geo+json'}});
        }catch(e){throw Error(nwsTransportCode(e));}
        if([301,302,303,307,308].includes(r.status)){
          const location=r.headers.get('Location');
          await discardNwsBody(r);
          let next;
          try{if(location)next=nwsURL(new URL(location,target).href);}catch{}
          // Only follow a single redirect to the same provider, resource and
          // coordinates. No arbitrary URL proxy or cross-host request.
          if(hop||!next||nwsIdentity(next)!==nwsIdentity(original))throw Error('upstream_redirect_rejected');
          target=next;continue;
        }
        if(!r.ok){
          const retryAfter=r.headers.get('Retry-After');
          if(retryAfter){const seconds=Number(retryAfter);retryDelay=Number.isFinite(seconds)&&seconds>=0?seconds*1000:Math.max(0,Date.parse(retryAfter)-Date.now());if(!Number.isFinite(retryDelay))retryDelay=Infinity;}
          await discardNwsBody(r);
          if(r.status===429){budget.rateLimited=true;throw Error('upstream_rate_limited');}
          throw Error('upstream_http_'+r.status);
        }
        let body;
        try{body=await r.json();}catch(e){throw Error(c.signal.aborted?'upstream_timeout':e?.name==='SyntaxError'?'upstream_invalid_json':nwsTransportCode(e));}
        try{return {complete:true,fetchedAt:new Date().toISOString(),...validator(body)};}
        catch{throw Error('invalid_schema');}
      }
      throw Error('upstream_redirect_rejected');
    }catch(e){
      const code=errorCode(e);
      retry=attempt===0&&!budget.rateLimited&&retryDelay<=1000&&budget.deadline-Date.now()>1500+retryDelay&&
        /^(upstream_timeout|upstream_network_error|upstream_connection_error|upstream_http_50[0234])$/.test(code);
      if(!retry)throw Error(code);
    }finally{clearTimeout(timer);}
    if(retry)await new Promise(resolve=>setTimeout(resolve,Math.max(retryDelay,500+Math.floor(Math.random()*250))));
  }
  throw Error('upstream_unavailable');
}
function validHourly(body){
  const p=body?.properties;
  if(!Array.isArray(p?.periods)||!p.periods.length||p.periods.some(x=>!Number.isFinite(Date.parse(x.startTime))||!Number.isFinite(Date.parse(x.endTime))))throw Error('invalid_schema');
  return {issuedAt:p.updateTime||p.generatedAt||null,periods:p.periods.slice(0,48).map(x=>Object.fromEntries(['startTime','endTime','temperature','temperatureUnit','shortForecast','windSpeed','windDirection','probabilityOfPrecipitation'].filter(k=>k in x).map(k=>[k,x[k]])))};
}
function validAlerts(body){
  if(!Array.isArray(body?.features)||body?.pagination?.next||body.features.some(x=>typeof x?.properties?.event!=='string'))throw Error('invalid_schema');
  return {features:body.features.map(x=>({id:x.id||x.properties.id||null,event:x.properties.event,severity:x.properties.severity||null,expires:x.properties.expires||null}))};
}
async function weatherBatch(origin,batch,ctx){
  const inFlight=new Map(),budget={deadline:Date.now()+NWS_BATCH_MS,rateLimited:false};
  const keys=WEATHER_POINTS.slice(batch*NWS_BATCH_SIZE,(batch+1)*NWS_BATCH_SIZE),points=new Array(keys.length);
  let cursor=0;
  // A point pipeline runs its cache and network operations sequentially.
  // Two pipelines leave headroom under the platform's connection limit.
  async function run(){
    while(cursor<keys.length){
      const i=cursor++,key=keys[i];
      const meta=await cachedSource(origin,'nws-point-'+key,86400000,ctx,()=>timedNws(NWS_ORIGIN+'/points/'+key,b=>{
        const u=nwsURL(b?.properties?.forecastHourly);
        if(!u.pathname.startsWith('/gridpoints/'))throw Error('invalid_schema');
        return {hourly:u.href};
      },budget),inFlight);
      // Alert checks remain independent of forecast/mapping success.
      const alerts=await cachedSource(origin,'nws-alerts-'+key,120000,ctx,()=>timedNws(NWS_ORIGIN+'/alerts/active?point='+key,validAlerts,budget),inFlight);
      const usable=meta.complete?meta:meta.lastGood;
      const forecast=usable?await cachedSource(origin,'nws-grid-'+usable.hourly,900000,ctx,()=>timedNws(usable.hourly,validHourly,budget),inFlight):{complete:false,error:'point_lookup_failed'};
      points[i]={key,forecast:meta.complete?forecast:{complete:false,error:'point_mapping_unverified',lastGood:forecast.complete?forecast:forecast.lastGood||null},alerts,
        diagnostics:{mapping:meta.complete?'ok':meta.error,forecast:forecast.complete?'ok':forecast.error,alerts:alerts.complete?'ok':alerts.error}};
    }
  }
  await Promise.all(Array.from({length:NWS_WORKERS},run));
  return {source:'NWS',adapter:'phase1.2',fetchedAt:new Date().toISOString(),points};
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
    if(url.pathname==='/api/weather'){
      const b=url.searchParams.get('batch');
      if(!/^[0-8]$/.test(b||'')||[...url.searchParams].length!==1)return reply({error:'invalid_batch'},400);
      return reply(await weatherBatch(url.origin,Number(b),ctx));
    }
    if (url.pathname !== '/api/feeds' || url.search) return reply({ error: 'not_found' }, 404);
    if (!env.CDOT_API_KEY) return reply({ error: 'CDOT_API_KEY_not_configured' }, 503);
    // Preserve last successful snapshots separately. A failed attempt cannot replace
    // any individual good feed. Edge cache is best effort, not durable storage.
    const resultsPending=Promise.all(FEEDS.map(async name=>{
      const result=await cachedSource(url.origin,'cdot-'+name,300000,ctx,async()=>{
        const c=new AbortController(),timer=setTimeout(()=>c.abort(),20000);
        try{return await readFeed(name,env.CDOT_API_KEY,c.signal);}finally{clearTimeout(timer);}
      });
      return [name,result.complete?result:{...result,status:'unavailable',features:[]}];
    }));
    const wyoming=await (async()=>{
      const old=await cacheRead(url.origin,'wydot-road');
      const oldEvents=await cacheRead(url.origin,'wydot-incidents');
      const age=Date.now()-Date.parse(old?.fetchedAt);
      const incidentAge=Date.now()-Date.parse(oldEvents?.fetchedAt);
      if(old?.complete&&age>=0&&age<=300000&&oldEvents?.complete&&incidentAge>=0&&incidentAge<=300000)
        return {...old,incidents:oldEvents};
      const c=new AbortController(),timer=setTimeout(()=>c.abort(),20000);
      try{
        const result=await readWyoming(c.signal);
        if(result.complete)await cacheWrite(url.origin,'wydot-road',{...result,incidents:undefined},ctx);
        if(result.incidents.complete){
          result.incidents.fetchedAt=result.fetchedAt;
          await cacheWrite(url.origin,'wydot-incidents',result.incidents,ctx);
        }else result.incidents.lastGood=oldEvents?.complete?oldEvents:null;
        if(!result.complete)result.lastGood=old?.complete?old:null;
        return result;
      }finally{clearTimeout(timer);}
    })();
    const feeds=Object.fromEntries(await resultsPending);
    const complete=Object.values(feeds).every(f=>f.complete);
    return reply({source:'CDOT COtrip',fetchedAt:new Date().toISOString(),complete,feeds,wyoming},complete?200:502);
  }
};
