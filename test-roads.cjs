const fs = require('node:fs');
const vm = require('node:vm');
const assert = require('node:assert/strict');
const context = vm.createContext({});
vm.runInContext(fs.readFileSync('roads.js', 'utf8') + '\nthis.api = {corridorData, matchesCorridor, CORRIDORS, routeCode};', context);
const {corridorData, matchesCorridor, CORRIDORS, routeCode} = context.api;
const now = Date.parse('2026-12-12T03:00:00Z');
assert.equal(routeCode('CO 131B'), 'CO131');
assert.equal(routeCode('I-70W'), 'I70');
const feature = (properties, coords) => ({properties, geometry:{type:'MultiPoint', coordinates:coords}});
assert.equal(matchesCorridor(feature({routeName:'US-40E',startMarker:139,endMarker:146.5}, [[-106.8,40.4],[-106.7,40.3]]), CORRIDORS[0]), false, 'Rabbit Ears traction laws must not leak into Gore Pass');
assert.equal(matchesCorridor(feature({routeName:'I-70W',startMarker:128.4,endMarker:127}), CORRIDORS[2]), true);
assert.equal(matchesCorridor(feature({routeName:'I-70W',startMarker:128.4,endMarker:127}), CORRIDORS[3]), false);
assert.equal(matchesCorridor(feature({routeName:'I-70W',startMarker:291,endMarker:289}), CORRIDORS[3]), false, 'Exclude Aurora past dashboard Denver endpoint');
const report = feature({id:'137',routeName:'CO 131B',currentConditions:[
  {sourceType:'OPERATOR',conditionDescription:'snow, icy',confirmationTime:now-60000},
  {sourceType:'NDFD',conditionDescription:'forecast text included',additionalData:'Snow tomorrow',confirmationTime:now}
]});
const feeds = Object.fromEntries(['roadConditions','incidents','plannedEvents','weatherStations'].map(n=>[n,{complete:true,fetchedAt:new Date(now).toISOString(),features:[]} ]));
feeds.roadConditions.features=[report,report];
let d=corridorData({feeds},1,now);
assert.equal(d.roads.length,1,'Deduplicate by official ID');
assert.equal(d.roads[0].observations.length,1);
assert.equal(d.roads[0].forecasts.length,1,'Forecast remains separate');
assert.equal(d.roadCoverage,true);
report.properties.currentConditions[0].confirmationTime=now-3*3600000;
assert.equal(corridorData({feeds},1,now).roadCoverage,false,'Stale pavement cannot be verified');
feeds.incidents.complete=false;
assert.ok(corridorData({feeds},1,now).missing.includes('incidents'));
feeds.roadConditions.fetchedAt=new Date(now-16*60000).toISOString();
assert.equal(corridorData({feeds},1,now).roads.length,0,'Stale feed withheld');
feeds.plannedEvents.features=[feature({id:'future',routeName:'I-70E',startMarker:253,endMarker:262,startTime:new Date(now+60000).toISOString(),clearTime:new Date(now+3600000).toISOString()}), feature({id:'ended',routeName:'I-70E',startMarker:253,endMarker:262,clearTime:new Date(now-60000).toISOString()})];
d=corridorData({feeds},3,now);
assert.equal(d.events.length,1);
assert.equal(d.events[0].future,true);
assert.equal(d.events[0].scheduled,true);
console.log('Passed corridor boundaries, route aliases, deduplication, forecast separation, stale-data guards, partial failures, scheduled and expired events.');
