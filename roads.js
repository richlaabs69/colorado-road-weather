/* CDOT data comes from the backend. No credentials belong in this file. */
const CDOT_ENDPOINT = (typeof API_BASE==='string'?API_BASE:'')+'/api/feeds';
const CORRIDORS = [
  { ids: ['137', '140', '202'], routes: ['CO131', 'CO134', 'US40'], box: [-106.94, 40.04, -106.37, 40.17] },
  { ids: ['137'], routes: ['CO131'], box: [-106.94, 39.69, -106.63, 40.17] },
  { ids: ['261', '262', '483', '484'], routes: ['I70'], mp: [30.48, 157] },
  { ids: ['484', '456', '457', '458', '459', '270', '271', '272', '273', '274'], routes: ['I70'], mp: [157, 274.08] },
  // Expected official reporting IDs verified against CDOT; extents come from each live feature.
  { ids: ['250', '251', '252', '253', '254', '255', '257', '258', '259'], routes: ['I25'], mp: [0, 298.8789999876317], dynamic: true }
];

function routeCode(name = '') {
  const m = name.toUpperCase().match(/^(I|US|CO)[ -]*(\d+)/);
  return m ? m[1] + Number(m[2]) : '';
}
function overlap(a, b, c, d) { return Math.max(a, b) >= c && Math.min(a, b) <= d; }
function matchesCorridor(feature, corridor) {
  const p = feature.properties || {};
  if (!corridor.routes.includes(routeCode(p.routeName))) return false;
  if (!hasLocation(feature,corridor)) return false;
  if (corridor.mp) {
    const a = Number(p.startMarker ?? p.marker), b = Number(p.endMarker ?? p.startMarker ?? p.marker);
    return Number.isFinite(a) && Number.isFinite(b) && overlap(a, b, ...corridor.mp);
  }
  const coordinates = feature.geometry?.coordinates;
  if (!Array.isArray(coordinates) || !coordinates.length) return false;
  const points = typeof coordinates[0] === 'number' ? [coordinates] : coordinates.flat(Infinity).reduce((out, n, i, all) => {
    if (i % 2 === 0) out.push([n, all[i + 1]]);
    return out;
  }, []);
  const [west, south, east, north] = corridor.box;
  return overlap(Math.min(...points.map(p => p[0])), Math.max(...points.map(p => p[0])), west, east)
    && overlap(Math.min(...points.map(p => p[1])), Math.max(...points.map(p => p[1])), south, north);
}
function hasLocation(f,corridor){
  const p=f.properties||{};
  if(corridor.mp)return [p.startMarker??p.marker,p.endMarker??p.startMarker??p.marker].every(x=>x!==null&&x!==undefined&&x!==''&&Number.isFinite(Number(x)));
  return Array.isArray(f.geometry?.coordinates)&&f.geometry.coordinates.length>0;
}
function timeValue(value) {
  if (value === null || value === undefined || value === '') return NaN;
  return typeof value === 'number' ? value : Date.parse(value);
}
function fresh(value, now, minutes) {
  const t = timeValue(value);
  return Number.isFinite(t) && t <= now + 60000 && now - t <= minutes * 60000;
}
function activeCondition(c, now) {
  const start = timeValue(c.startTime), end = timeValue(c.endTime);
  return (!Number.isFinite(start) || start <= now) && (!Number.isFinite(end) || end > now);
}
function distinct(features) {
  return [...new Map(features.map(f => [String(f.properties.id), f])).values()];
}
function eventClassification(p) {
  const msg=[p.type,p.travelerInformationMessage,JSON.stringify(p.additionalImpacts||''),JSON.stringify(p.laneImpacts||'')].join(' ').toLowerCase();
  // Prefer qualified closures over broad keywords. When scope is ambiguous,
  // do not upgrade it into a general highway closure.
  if(/high.profile|blowover|blow over|commercial vehicles|\bGVW\b/i.test(msg)&&/clos|restrict|prohibit/.test(msg))return 'Vehicle-specific restriction';
  if(/ramp|off-ramp|on-ramp|exit ramp|entrance ramp|shoulder/.test(msg)&&/clos|block/.test(msg))return 'Ramp / shoulder closure — verify limits';
  if(/all lanes (?:are )?(?:closed|blocked)|road closed|highway closed|full closure|closed in both directions/.test(msg))return 'Reported road closure — verify extent';
  if(/lane[s]?\s+(?:is |are )?(?:closed|blocked)|(?:left|right|one|two|three|multiple) lane|lane closure/.test(msg))return 'Lane closure — verify limits';
  if(/chain law|traction law|chains required|traction restriction/.test(msg))return 'Traction / chain restriction';
  if(/clos|block/.test(msg))return 'Closure reported — scope unverified';
  if(/crash|collision/.test(msg))return 'Crash / incident';
  return 'Incident / advisory';
}
function mergeSnapshots(previous,incoming) {
  const feeds={};
  for(const name of ['roadConditions','incidents','plannedEvents','weatherStations']){
    const f=incoming?.feeds?.[name],old=previous?.feeds?.[name];
    if(f?.complete===true&&Array.isArray(f.features)&&Number.isFinite(timeValue(f.fetchedAt))) feeds[name]=f;
    else feeds[name]={complete:false,features:[],error:f?.error||'refresh_failed',lastGood:f?.lastGood?.complete?f.lastGood:old?.complete?old:old?.lastGood||null};
  }
  const w=incoming?.wyoming,old=previous?.wyoming;
  const wyoming=w?.complete&&w.report?{...w}:{...w,complete:false,report:null,lastGood:w?.lastGood?.complete?w.lastGood:old?.complete?old:old?.lastGood||null};
  const e=w?.incidents,oe=old?.incidents;
  wyoming.incidents=e?.complete?e:{...e,complete:false,events:[],uncertain:[],lastGood:e?.lastGood?.complete?e.lastGood:oe?.complete?oe:oe?.lastGood||null};
  return {fetchedAt:incoming?.fetchedAt||previous?.fetchedAt||null,feeds,wyoming};
}
function corridorData(data, i, now = Date.now()) {
  const corridor = CORRIDORS[i], feeds = data.feeds || {};
  const usable = name => feeds[name]?.complete === true && fresh(feeds[name].fetchedAt, now, 15);
  const roads = usable('roadConditions') ? distinct(feeds.roadConditions.features).filter(f => corridor.dynamic
    ? corridor.routes.includes(routeCode(f.properties.routeName))
    : corridor.ids.includes(String(f.properties.id))) : [];
  if (corridor.dynamic) roads.sort((a, b) => Number(b.properties.primaryMP) - Number(a.properties.primaryMP));
  const roadReports = roads.map(f => {
    const conditions = (f.properties.currentConditions || []).filter(c => activeCondition(c, now));
    const observations = conditions.filter(c => c.sourceType === 'OPERATOR' || c.sourceType === 'MDSS');
    return { ...f.properties, observations, forecasts: conditions.filter(c => c.sourceType === 'NDFD'),
      fresh: observations.length > 0 && observations.every(c => fresh(c.confirmationTime || c.updateTime, now, 120)) };
  });
  const events = [], unlocated = [];
  for (const name of ['incidents', 'plannedEvents']) {
    if (!usable(name)) continue;
    const all=distinct(feeds[name].features);
    for (const f of all.filter(f=>corridor.routes.includes(routeCode(f.properties.routeName)) && !hasLocation(f,corridor))) unlocated.push({name, ...f.properties});
    for (const f of all.filter(f => matchesCorridor(f, corridor))) {
      const p = f.properties, end = timeValue(p.clearTime), start = timeValue(p.startTime);
      if (Number.isFinite(end) && end <= now) continue;
      events.push({ ...p, scheduled: name === 'plannedEvents', future: Number.isFinite(start) && start > now, classification:eventClassification(p) });
    }
  }
  const stations = usable('weatherStations') ? distinct(feeds.weatherStations.features).filter(f => matchesCorridor(f, corridor)).map(f => ({
    ...f.properties, fresh: f.properties.communicationStatus === 'operational' && fresh(f.properties.lastUpdated, now, 30)
  })) : [];
  if(usable('weatherStations')) for(const f of distinct(feeds.weatherStations.features).filter(f=>corridor.routes.includes(routeCode(f.properties.routeName))&&!hasLocation(f,corridor))) unlocated.push({name:'weatherStations',...f.properties});
  return { roads: roadReports, events, stations, unlocated,
    missing: ['roadConditions', 'incidents', 'plannedEvents', 'weatherStations'].filter(n => !usable(n)),
    roadCoverage: corridor.ids.every(id => roadReports.some(r => String(r.id) === id)) && roadReports.every(r => r.fresh) };
}

const WYDOT_URL = 'https://wyoroad.info/pls/Browse/WRR.RoutesResults?SelectedRoute=I25';
function wyomingData(data, now = Date.now()) {
  const w = data.wyoming;
  if (!w || !w.complete || !fresh(w.fetchedAt, now, 15) || !w.report) return null;
  return { ...w.report, fresh: fresh(w.report.reportedAt, now, 120) };
}

function mountRoads() {
  const sections = [...document.querySelectorAll('#routes > section')];
  const panels = sections.map(section => {
    const panel = document.createElement('div');
    panel.className = 'road-panel';
    section.querySelector('.unknown')?.replaceWith(panel);
    return panel;
  });
  const banner = document.querySelector('aside');
  const add = (parent, tag, text, className = '') => {
    const e = document.createElement(tag); e.textContent = text; e.className = className; parent.append(e); return e;
  };
  const stamp = value => Number.isFinite(timeValue(value)) ? new Date(timeValue(value)).toLocaleString('en-US', { timeZone: 'America/Denver', timeZoneName: 'short' }) : 'Unknown';
  const direction = p => p.direction ? p.direction + 'bound' : 'direction not specified';
  let snapshot = null, loading = false, lastFailure = false;
  function render() {
    const now = Date.now();
    for (const [i, panel] of panels.entries()) {
      panel.replaceChildren();
      if (!snapshot) { add(panel, 'p', 'CDOT road data unavailable — conditions and restrictions unverified.', 'unknown'); continue; }
      const d = corridorData(snapshot, i, now);
      if (i === 4) {
        add(panel, 'h3', 'Official WYDOT report · Colorado state line–Cheyenne');
        const w = wyomingData(snapshot, now);
        const link = add(panel, 'a', 'WYDOT I-25 conditions'); link.href = WYDOT_URL;
        if (w) {
          add(panel, 'p', w.location + '\nConditions: ' + w.conditions + '\nAdvisories: ' + w.advisories + '\nRestrictions: ' + w.restrictions + '\nWYDOT reported: ' + stamp(w.reportedAt) + (w.fresh ? '' : ' · STALE / unverified') + '\nDirection: not specified by WYDOT. This report does not establish current opening status.', 'road-report warning');
        } else {add(panel, 'p', 'WYDOT coverage unavailable or stale — verify the official report before travel.', 'unknown');
          const last=snapshot.wyoming?.complete?snapshot.wyoming:snapshot.wyoming?.lastGood;
          if(last?.report)add(panel,'p','Previously reported (current status unverified): '+last.report.restrictions+' · '+stamp(last.report.reportedAt),'warning');
        }
      }
      if(i===4){
        const we=snapshot.wyoming?.incidents;
        const current=we?.complete&&fresh(we.fetchedAt,now,15);
        add(panel,'h4','WYDOT district incident comments');
        if(!current)add(panel,'p','WYDOT incident coverage unavailable or stale. No current opening or incident clearance can be inferred.','warning');
        else if(!we.events.length)add(panel,'p','No matching southern-approach messages returned; not an all-clear.');
        for(const e of (current?we.events:we?.lastGood?.events)||[])add(panel,'p',(current?'Official WYDOT comment':'Previously listed — current status unverified')+' · MP '+e.milepost+' · '+(e.direction||'direction unknown')+' · '+e.message+' · incident timestamp not supplied','road-report warning');
        for(const e of (current?we.uncertain:we?.lastGood?.uncertain)||[])add(panel,'p','Possible I-25 corridor impact — location unverified: '+e.message,'warning');
      }
      add(panel, 'h3', 'Official CDOT reports');
      add(panel, 'p', (lastFailure ? 'Refresh failed. Showing last received reports. ' : '') + 'Feed retrieved: ' + stamp(snapshot.fetchedAt) + '. ' + (d.roadCoverage ? 'Reports available for monitored road segments.' : 'Pavement coverage incomplete or stale — verify with COtrip.'), d.roadCoverage && !lastFailure ? '' : 'warning');
      if (d.missing.length) add(panel, 'p', 'Unavailable or stale feeds: ' + d.missing.join(', '), 'warning');
      for(const name of d.missing){
        const current=snapshot.feeds[name],last=current?.complete?current:current?.lastGood;
        if(last?.fetchedAt){
          add(panel,'p',name+' last successful retrieval: '+stamp(last.fetchedAt)+' — not verified current.','warning');
          if(name==='incidents') for(const f of distinct(last.features||[]).filter(f=>matchesCorridor(f,CORRIDORS[i])))add(panel,'p','Previously listed — current status unverified: '+f.properties.travelerInformationMessage,'road-report warning');
        }
      }
      if(d.unlocated.length)add(panel,'p',d.unlocated.length+' route-matching records lack usable location data; corridor assignment unverified.','warning');
      for (const report of d.roads) {
        const details = document.createElement('details'); panel.append(details);
        const summary = add(details, 'summary', report.name + ' — ' + (report.observations.map(c => c.conditionDescription).join('; ') || 'Pavement unknown') + (report.fresh ? '' : ' · STALE'));
        summary.className = report.fresh ? '' : 'warning';
        add(details, 'p', 'CDOT section ' + report.id + ' · Official extent: MP ' + Number(report.primaryMP).toFixed(3) + '–' + Number(report.secondaryMP).toFixed(3) + '. The named reporting area may extend beyond this corridor. Direction: not specified by this road-condition feed.');
        for (const c of report.observations) add(details, 'p', c.conditionDescription + (c.additionalData ? ' · ' + c.additionalData : '') + '\nConfirmed: ' + stamp(c.confirmationTime || c.updateTime) + (fresh(c.confirmationTime || c.updateTime, now, 120) ? '' : ' · STALE / timestamp unknown'), 'road-report');
        if (!report.observations.length) add(details, 'p', 'No current pavement observation returned.', 'unknown');
        for (const c of report.forecasts) add(details, 'p', 'CDOT forecast — not a pavement observation: ' + (c.additionalData || c.conditionDescription));
      }
      add(panel, 'h4', 'Incidents and restrictions');
      const incidents = d.events.filter(e => !e.scheduled && !e.future);
      if (!incidents.length) add(panel, 'p', d.missing.includes('incidents') ? 'Incident and traction restrictions unverified.' : 'No matching active incidents or traction restrictions returned. This does not establish that the road is open or unrestricted.');
      for (const e of incidents) {
        add(panel, 'p', e.classification + ' · ' + e.type + ' · ' + direction(e) + '\n' + e.travelerInformationMessage + '\nCDOT updated: ' + stamp(e.lastUpdated), 'road-report warning');
      }
      const planned = d.events.filter(e => e.scheduled || e.future).sort((a, b) => timeValue(a.startTime) - timeValue(b.startTime));
      const plans = document.createElement('details'); panel.append(plans);
      add(plans, 'summary', 'Scheduled work and closures (' + planned.length + ')');
      for (const e of planned) add(plans, 'p', (e.future ? 'Future-dated event — not active' : 'Within scheduled window — actual activation unverified') + ' · ' + direction(e) + '\n' + e.travelerInformationMessage + '\nSchedule: ' + stamp(e.startTime) + ' to ' + stamp(e.clearTime) + '\nCDOT updated: ' + stamp(e.lastUpdated));
      const stations = document.createElement('details'); panel.append(stations);
      add(stations, 'summary', 'Road weather stations (' + d.stations.filter(s => s.fresh).length + ' current / ' + d.stations.length + ' returned)');
      if (!d.stations.length) add(stations, 'p', 'No matching station readings available for this corridor.');
      for (const s of d.stations) {
        const surfaceError = (s.sensors || []).some(x => x.type === 'road surface sensor error' && x.currentReading !== 'none');
        const readings = (s.sensors || []).filter(x => ['temperature', 'road surface temperature', 'average wind speed', 'gust wind speed', 'visibility'].includes(x.type) && x.currentReading !== '' && Number.isFinite(Number(x.currentReading)) && !(surfaceError && x.type === 'road surface temperature')); 
        add(stations, 'p', (s.publicName || s.name) + ' · ' + direction(s) + '\n' + (s.fresh ? readings.map(x => x.type + ': ' + x.currentReading + (x.type.includes('temperature') ? ' °C' : x.type.includes('speed') ? ' m/s' : ' m')).join(' · ') : 'Readings withheld: station is stale, offline, or has an unknown timestamp.') + (surfaceError ? '\nSurface temperature withheld: sensor reports an error.' : '') + '\nReported: ' + stamp(s.lastUpdated), s.fresh ? '' : 'unknown');
      }
    }
    banner.replaceChildren();
    add(banner, 'span', snapshot && !lastFailure && Object.values(snapshot.feeds).every(f=>fresh(f.fetchedAt,now,15)) ? 'Official CDOT feeds connected. Review segment timestamps and coverage below. ' : 'One or more road feeds unavailable, stale or degraded. Check provider status below. ');
    const link = add(banner, 'a', 'Check COtrip before departure'); link.href = 'https://www.cotrip.org/';
    add(banner, 'span', ' or call 511. Forecasts are not road observations. Use only while parked.');
  }
  async function refreshRoads() {
    if (loading) return;
    loading = true;
    const controller = new AbortController(), timer = setTimeout(() => controller.abort(), 25000);
    try {
      const response = await fetch(CDOT_ENDPOINT, { signal: controller.signal });
      const data = await response.json();
      if (!data.feeds || !data.fetchedAt || !Object.values(data.feeds).every(f => Array.isArray(f.features))) throw Error('Invalid feed');
      snapshot = mergeSnapshots(snapshot,data); lastFailure = !response.ok || Object.values(snapshot.feeds).some(f=>!f.complete) || !snapshot.wyoming?.complete || !snapshot.wyoming?.incidents?.complete;
    } catch { snapshot = mergeSnapshots(snapshot,null); lastFailure = true; }
    finally { clearTimeout(timer); loading = false; render(); }
  }
  document.querySelector('#refresh').addEventListener('click', refreshRoads);
  render(); refreshRoads(); setInterval(refreshRoads, 900000); setInterval(render, 60000);
}
if (typeof document !== 'undefined') mountRoads();
