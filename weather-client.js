// NWS results are independent of road reports. Keep last-good data in memory
// but never present a failed retrieval as current coverage.
const weatherLast = new Map();
function mergeWeather(key, incoming, now=Date.now()) {
  const previous = weatherLast.get(key) || {};
  const out = {};
  for (const kind of ['forecast','alerts']) {
    const value = incoming?.[kind];
    if (value?.complete && Date.parse(value.fetchedAt) <= now+60000) out[kind]=value;
    else {
      const last = value?.lastGood?.complete ? value.lastGood : previous[kind]?.complete ? previous[kind] : previous[kind]?.lastGood;
      out[kind]={complete:false,error:value?.error||'request_failed',lastGood:last||null};
    }
  }
  weatherLast.set(key,out);
  return out;
}
function forecastText(record, now=Date.now()) {
  const f=record.forecast;
  const a=record.alerts;
  const recent=(v,minutes)=>v?.complete && Number.isFinite(Date.parse(v.fetchedAt)) && now-Date.parse(v.fetchedAt)<=minutes*60000 && Date.parse(v.fetchedAt)<=now+60000;
  const lines=[];
  if(recent(f,30)){
    const periods=f.periods.filter(x=>Date.parse(x.endTime)>now);
    const n=periods.find(x=>Date.parse(x.startTime)<=now)||periods[0];
    if(n) {
      lines.push('Hourly forecast (not observation): '+n.temperature+'°'+n.temperatureUnit+' · '+n.shortForecast,'Wind: '+n.windSpeed+' '+n.windDirection,'Precipitation probability: '+(n.probabilityOfPrecipitation?.value==null?'Unknown':n.probabilityOfPrecipitation.value+'%'));
      for(const h of [6,12,24]) {const x=periods.find(x=>Date.parse(x.startTime)>=now+h*3600000);lines.push('+'+h+'h: '+(x?x.temperature+'°'+x.temperatureUnit+' · '+x.shortForecast:'Unavailable'));}
      lines.push('Forecast issued: '+(f.issuedAt?fmt(f.issuedAt):'Unknown'));
    } else lines.push('No current forecast period — unverified');
  } else lines.push('Forecast unavailable or stale'+(f?.lastGood?' · last successful retrieval '+fmt(f.lastGood.fetchedAt):'')+' — use official forecast link.');
  if(recent(a,5)) {
    const alerts=a.features.filter(x=>!x.expires||Date.parse(x.expires)>now);
    lines.push('NWS alerts: '+(alerts.length?alerts.map(x=>x.event+' · expires '+(x.expires?fmt(x.expires):'Unknown')).join('; '):'None returned for this point; not a corridor-wide all-clear'));
  } else {
    lines.push('NWS alert coverage unverified'+(a?.lastGood?' · last successful retrieval '+fmt(a.lastGood.fetchedAt):''));
    for(const x of (a?.complete?a.features:a?.lastGood?.features)||[]) lines.push('Previously listed (current status unverified): '+x.event);
  }
  return {text:lines.join('\n'),warning:recent(a,5)&&a.features.some(x=>!x.expires||Date.parse(x.expires)>now),ok:recent(f,30)&&f.periods.some(x=>Date.parse(x.endTime)>now),alertsOK:recent(a,5)};
}
let busy=false;
async function refresh(){
  if(busy)return;
  busy=true; status.textContent='Refreshing official NWS forecasts and alerts…';
  try{
    const entries=[...nodes]; let ok=0, alertOK=0;
    // Nine fixed batches of four points; at most two in flight. No arbitrary URLs from the client.
    for(let i=0;i<9;i+=2) await Promise.all([i,i+1].filter(batch=>batch<9).map(async batch=>{
      let records=[];
      const c=new AbortController(),timer=setTimeout(()=>c.abort(),45000);
      try{
        const response=await fetch(API_BASE+'/api/weather?batch='+batch,{signal:c.signal});
        if(!response.ok)throw Error('weather_http');
        const body=await response.json();
        if(!Array.isArray(body.points))throw Error('weather_schema');
        records=body.points;
      }catch{}finally{clearTimeout(timer);}
      for(const [key,els] of entries.slice(batch*4,batch*4+4)){
        const state=mergeWeather(key,records.find(x=>x.key===key));
        const rendered=forecastText(state);
        if(rendered.ok)ok++;
        if(rendered.alertsOK)alertOK++;
        for(const e of els){e.textContent=rendered.text;e.className=rendered.warning?'warning':rendered.ok&&rendered.alertsOK?'':'unknown';}
      }
    }));
    status.textContent='NWS refresh: '+fmt(Date.now())+' · '+ok+'/'+entries.length+' forecasts · '+alertOK+'/'+entries.length+' alert queries verified. Road reports are separate.';
  }finally{busy=false;}
}
document.querySelector('#refresh').addEventListener('click',refresh);
refresh();setInterval(refresh,300000);
setInterval(()=>{for(const [key,els] of nodes){if(!weatherLast.has(key))continue;const rendered=forecastText(weatherLast.get(key));for(const e of els){e.textContent=rendered.text;e.className=rendered.warning?'warning':rendered.ok&&rendered.alertsOK?'':'unknown';}}},60000);
