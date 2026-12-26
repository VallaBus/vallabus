const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const c = vm.createContext({});
vm.runInContext(fs.readFileSync(__dirname+'/../js/route-metadata.js','utf8'), c);
const mapa=fs.readFileSync(__dirname+'/../js/mapa.js','utf8');
vm.runInContext(mapa.slice(mapa.indexOf('function validMapPoint('),mapa.indexOf('function validBusMapPosition(')),c);
const now=Date.parse('2026-12-25T17:35:21Z');
const route={lineaId:'M12-exact',linea:'L01',observations:{predictions:true,positions:true,stopIds:['exact-stop']}};
const cap=c.validatedRouteObservations(route);
const actual={routeId:'M12-exact',stopId:'exact-stop',predictionId:'p1',receivedAt:'2026-12-25T17:35:16.620Z',arrivalTime:'2026-12-25T17:37:42.627Z',ageSeconds:5};
const gps={lineaId:'M12-exact',tripId:null,vehicleId:'284',latitud:41.58450861111111,longitud:-4.725649166666667,receivedAt:'2026-12-25T17:35:12.000Z',timestamp:null};
const payload=predictions=>({version:1,predictions});
test('capabilities require exact IDs and strict flags; old API and urban do not query',()=>{
 assert.equal(c.validatedRouteObservations({linea:'L01'}),null);
 assert.equal(c.validatedRouteObservations({lineaId:'M12-exact',observations:{predictions:'true',stopIds:['exact-stop']}}),null);
 assert.equal(c.validatedRouteObservations({lineaId:'M12-exact',observations:{predictions:true,stopIds:[]}}),null);
 assert.equal(cap.routeId,'M12-exact');
 assert.equal(cap.stopIds[0],'exact-stop');
});
test('observed ETA uses exact route/opaque stop, earliest valid arrival, and original source expiry',()=>{
 const result=c.selectObservedArrival(payload([actual,{...actual,arrivalTime:'2026-12-25T17:38:00Z'},{...actual,stopId:'other',arrivalTime:'2026-12-25T17:35:30Z'},{...actual,routeId:'other',arrivalTime:'2026-12-25T17:35:30Z'}]),cap,now);
 assert.equal(result.arrival,Date.parse(actual.arrivalTime));
 assert.equal(result.expires,now+85000);
 assert.equal(c.selectObservedArrival(payload([actual]),cap,now+91000),null);
 for(const p of [{ageSeconds:91},{receivedAt:null},{receivedAt:'2026-12-25T17:36:00Z'},{arrivalTime:'2026-12-25T17:35:20Z'},{ageSeconds:null},{predictionId:''},{stopId:'exact-stop-2'}])
   assert.equal(c.selectObservedArrival(payload([{...actual,...p}]),cap,now),null,JSON.stringify(p));
});
test('duplicate public M13 routes are never mixed; capability uses exact identity',()=>{
 const rows=[{...route,linea:'M13',lineaId:'M13-a'},{...route,linea:'M13',lineaId:'M13-b'}];
 assert.equal(c.selectRouteRows({lineas:rows},'M13',null).length,0);
 const selected=c.selectRouteRows({lineas:rows},'M13','M13-b');
 const metadata=c.validatedRouteObservations(selected[0]);
 assert.equal(metadata.routeId,'M13-b');
 assert.equal(c.selectObservedArrival(payload([{...actual,routeId:'M13-a'}]),metadata,now),null);
});
test('late shared prediction response cannot paint removed card or old generation',async()=>{
 const api=fs.readFileSync(__dirname+'/../js/api.js','utf8');
 const ctx=vm.createContext({
  WeakMap, Map, AbortController, document:{visibilityState:'visible'}, Date,
  validatedRouteObservations:()=>cap, selectObservedArrival:()=>({arrival:now+120000,expires:now+85000}),
  currentCard:(card,g,signal)=>card.isConnected && g===ctx.refreshState.generation && !signal?.aborted,
  setTimeout:()=>0,clearTimeout(){},fetchApi:()=>new Promise(resolve=>ctx.complete=resolve),
  refreshState:{generation:1,receipts:new WeakMap(),active:{controller:new AbortController(),auxiliary:[]}}
 });
 vm.runInContext(api.slice(api.indexOf('const observedCards ='),api.indexOf('const cardListeners =')),ctx);
 const card={isConnected:true,querySelector:()=>null};
 ctx.queueObservedArrival(card,route,1);
 const work=ctx.refreshState.active.auxiliary[0](new AbortController().signal);
 card.isConnected=false;ctx.refreshState.generation++;
 ctx.complete({json:async()=>payload([actual])});
 await work;
 assert.equal(vm.runInContext('observedCards.has(globalThis.card)',Object.assign(ctx,{card})),false);
});
test('the card uses the original green realtime class, not additional UI or guessed trip actions',()=>{
 const api=fs.readFileSync(__dirname+'/../js/api.js','utf8');
 const block=api.slice(api.indexOf('function paintIndependentArrival('),api.indexOf('function queueObservedArrival('));
 assert.match(block,/card.classList.add\('realtime'\)/);
 assert.match(block,/delete lineCopy.dataset.tripId/);
 assert.match(block,/clearCardVehicleSnapshot\(card\)/);
 assert.match(block,/delete lineCopy.dataset.vehicleId/);
 assert.match(block,/createInfoPanel\(\[\],card.dataset.stopNumber,card.dataset.lineNumber,null/);
 assert.doesNotMatch(block,/En directo|line-observation|linePositions/);
});
test('existing linked trip is preferred over an independent line ETA',()=>{
 const api=fs.readFileSync(__dirname+'/../js/api.js','utf8');
 const ctx=vm.createContext({WeakMap,Map,Date,document:{visibilityState:'visible'},clearTimeout(){},
  refreshState:{generation:1,receipts:new WeakMap()}, lineAlertsByLine:new Map()});
 vm.runInContext(api.slice(api.indexOf('const observedCards ='),api.indexOf('const cardListeners =')),ctx);
 const card={isConnected:true,querySelector:()=>null};ctx.card=card;
 vm.runInContext('observedCards.set(card,{generation:1,arrival:{expires:Date.now()+10000}});refreshState.receipts.set(card,{realtime:true})',ctx);
 assert.equal(ctx.paintIndependentArrival(card),false);
 assert.equal(vm.runInContext('observedCards.has(card)',ctx),false);
});
test('expiry restores previously rendered scheduled nodes and does not invent a trip',()=>{
 const api=fs.readFileSync(__dirname+'/../js/api.js','utf8');
 const ctx=vm.createContext({WeakMap,Map,Date,clearTimeout(){},restoreVehicleOnObservedFallback(){},lineAlertsByLine:new Map()});
 vm.runInContext(api.slice(api.indexOf('const observedCards ='),api.indexOf('const cardListeners =')),ctx);
 const surface={}, fallbackNodes=[{original:'genuine scheduled trip'}];let restored=null;
 const card={querySelector:s=>s==='.hora-tiempo'?surface:null,replaceChildren:(...n)=>restored=n,removeAttribute(){},dataset:{lineNumber:'L01'}};
 ctx.card=card;ctx.surface=surface;ctx.fallbackNodes=fallbackNodes;
 vm.runInContext("observedCards.set(card,{surface,fallback:{nodes:fallbackNodes,className:'line-info programado',title:null}})",ctx);
 ctx.clearObservedArrival(card);
 assert.deepEqual(restored,fallbackNodes); assert.equal(card.className,'line-info programado');
 assert.equal(vm.runInContext('observedCards.has(card)',ctx),false);
});
test('destination comes only from optional validated shape metadata, not schedule or opaque prediction identity',()=>{
 const verified={...actual,shapeId:'shape-exact',destination:'VALLADOLID'};
 const selected=c.selectObservedArrival(payload([verified]),cap,now);
 assert.equal(selected.destination,'VALLADOLID');
 for(const p of [{...actual,destination:'VALLADOLID'},{...actual,shapeId:'shape-exact'},
  {...actual,shapeId:' ',destination:'VALLADOLID'},{...verified,destination:'\ninvalid'}, {...verified,destination:'x'.repeat(257)}])
   assert.equal(c.selectObservedArrival(payload([p]),cap,now).destination,null);
 assert.equal(c.selectObservedArrival(payload([{...verified,routeId:'wrong'}]),cap,now),null);
 assert.equal(c.selectObservedArrival(payload([verified]),cap,now+91000),null);
 assert.equal(c.selectObservedArrival(payload([verified,{...verified,predictionId:'p2',destination:'LAGUNA DE DUERO'}]),cap,now).destination,null);
 // Different earlier prediction without verified destination remains blank.
 assert.equal(c.selectObservedArrival(payload([verified,{...actual,arrivalTime:'2026-12-25T17:36:00Z'}]),cap,now).destination,null);
});
test('demand capability is strict optional; exact opaque IDs batch in sorted groups of eight',()=>{
 assert.equal(cap.demand,false);
 assert.equal(c.validatedRouteObservations({...route,observations:{...route.observations,demand:'true'}}).demand,false);
 assert.equal(c.validatedRouteObservations({...route,observations:{...route.observations,demand:true}}).demand,true);
 const ids=['z','a','b','c','d','e','f','g','h','a'];
 assert.deepEqual(JSON.parse(JSON.stringify(c.predictionDemandStopBatches(ids))),[['a','b','c','d','e','f','g','h'],['z']]);
 assert.equal(c.predictionDemandStopBatches(['x,y']).length,0);
 assert.equal(c.predictionDemandStopBatches([' x']).length,0);
});
function demandHarness(fetchHandler=async()=>({json:async()=>payload([])})) {
 const api=fs.readFileSync(__dirname+'/../js/api.js','utf8');
 const calls=[],timers=new Map();let timerId=0;
 const ctx=vm.createContext({
  WeakMap, Map, Set, AbortController, document:{visibilityState:'visible',querySelector:()=>null,elementFromPoint:()=>({visible:true})}, window:{innerHeight:900,innerWidth:430}, Date,
  currentCard:(card,g,signal)=>card.isConnected && g===ctx.refreshState.generation && !signal?.aborted,
  setTimeout:(fn,delay)=>{timers.set(++timerId,{fn,delay});return timerId;},clearTimeout:id=>timers.delete(id),
  apiEndPoint:'', boundedFetch:async(url,signal,timeout,options)=>{calls.push({url,fallback:false,signal,options});return {ok:true,...await fetchHandler(url,false,signal)};},
  fetchApi:(url,fallback,signal)=>{calls.push({url,fallback,signal});return fetchHandler(url,fallback,signal);},
  refreshState:{generation:1,receipts:new WeakMap(),active:{controller:new AbortController(),auxiliary:[]}}
 });
 vm.runInContext(fs.readFileSync(__dirname+'/../js/route-metadata.js','utf8'),ctx);
 vm.runInContext(api.slice(api.indexOf('const observedCards ='),api.indexOf('const cardListeners =')),ctx);
 const card=(top=200)=>({isConnected:true,querySelector:()=>null,contains:node=>node?.visible===true,getBoundingClientRect:()=>({top,bottom:top+70,left:5,right:425,width:420,height:70})});
 const metadata=(ids,demand=true,id='EXT:feed:route')=>({lineaId:id,linea:'M13',observations:{predictions:true,positions:false,stopIds:ids,demand}});
 const drain=()=>Promise.all(ctx.refreshState.active.auxiliary.map(task=>task(new AbortController().signal)));
 const queue=(card,ids,demand=true,id)=>ctx.queueObservedArrival(card,metadata(ids,demand,id),1);
 const fire=async()=>{const t=[...timers].find(([,v])=>v.delay===5500);if(!t)return false;timers.delete(t[0]);t[1].fn();await Promise.resolve();await Promise.resolve();const state=ctx.refreshState.active.demandObservationStates?.get('EXT:feed:route');if(state?.inFlight)await state.inFlight;return true;};
 return {ctx,calls,timers,card,metadata,drain,queue,fire};
}
test('visible favorites share one exact-route demand with union of opaque IDs; hidden/offscreen excluded',async()=>{
 const h=demandHarness();
 h.queue(h.card(),['EXT:feed:stop-b']);
 h.queue(h.card(300),['EXT:feed:stop-a','EXT:feed:stop-b']);
 h.queue(h.card(1000),['EXT:feed:offscreen']);
 const removed=h.card(400);h.queue(removed,['EXT:feed:removed']);removed.isConnected=false;
 await h.drain();
 assert.equal(h.calls.length,1);
 assert.equal(h.calls[0].url,'/v2/linePredictions/EXT%3Afeed%3Aroute?stopIds=EXT%3Afeed%3Astop-a%2CEXT%3Afeed%3Astop-b');
 assert.equal(h.calls[0].fallback,false);
 assert.equal(h.calls[0].signal,h.ctx.refreshState.active.controller.signal);
});
test('more than eight visible exact stop IDs split only as needed and never truncate silently',async()=>{
 const h=demandHarness(),ids=Array.from({length:9},(_,i)=>'EXT:feed:stop-'+i);
 h.queue(h.card(),ids);await h.drain();
 assert.equal(h.calls.length,2);
 const batches=h.calls.map(call=>decodeURIComponent(call.url.split('stopIds=')[1]).split(','));
 assert.deepEqual(batches.map(batch=>batch.length),[8,1]);
 assert.deepEqual(batches.flat(),ids);
});
test('hidden foreground change, irrelevant capabilities, and malformed demand never trigger interest',async()=>{
 const h=demandHarness();
 h.queue(h.card(),['EXT:feed:a']);
 h.ctx.document.visibilityState='hidden';await h.drain();assert.equal(h.calls.length,0);
 const off=demandHarness();off.queue(off.card(1000),['EXT:feed:b']);await off.drain();assert.equal(off.calls.length,0);
 const bad=demandHarness();bad.queue(bad.card(),['EXT:feed:x,y']);bad.ctx.queueObservedArrival(bad.card(),{lineaId:'urban',linea:'5'},1);await bad.drain();assert.equal(bad.calls.length,0);
});
test('legacy optional capability uses cached-only endpoint; public-code collisions keep exact demand routes separate',async()=>{
 const h=demandHarness();
 h.queue(h.card(),['EXT:feed:stop-a'],false,'EXT:feed:old');
 h.queue(h.card(300),['EXT:feed:stop-a'],true,'EXT:feed:one');
 h.queue(h.card(400),['EXT:feed:stop-a'],true,'EXT:feed:two');
 await h.drain();
 assert.equal(h.calls.length,3);
 assert.ok(h.calls.some(call=>call.url==='/v2/linePredictions/EXT%3Afeed%3Aold'));
 assert.ok(h.calls.some(call=>call.url.includes('EXT%3Afeed%3Aone?stopIds=')));
 assert.ok(h.calls.some(call=>call.url.includes('EXT%3Afeed%3Atwo?stopIds=')));
 const api=fs.readFileSync(__dirname+'/../js/api.js','utf8');
 assert.match(api,/if \(!futurePass\) queueObservedArrival\(/);
});
test('pending initially falls back, unavailable/transport error never schedule a recheck',async()=>{
 for(const handler of [
  async()=>({json:async()=>({version:1,state:'pending',predictions:[]})}),
  async()=>({json:async()=>({version:1,state:'unavailable',predictions:[actual]})}),
  async()=>{throw Error('503');}
 ]) {
  const h=demandHarness(handler),card=h.card();
  h.queue(card,['EXT:feed:stop-a']);await h.drain();
  assert.equal(h.calls.length,1);
  h.ctx.card=card;
  assert.equal(vm.runInContext('observedCards.has(card)',h.ctx),false);
 }
});
test('pending route response preserves current rows for requested stops only, without retrying',async()=>{
 const rows=[{...actual,routeId:'EXT:feed:route',stopId:'EXT:feed:a'},{...actual,routeId:'EXT:feed:route',stopId:'EXT:feed:other'}];
 const h=demandHarness(async()=>({json:async()=>({version:1,state:'pending',predictions:rows})}));
 const card=h.card();
 h.queue(card,['EXT:feed:a']);
 const body=await h.ctx.requestDemandPredictions(h.ctx.refreshState.active,'EXT:feed:route',1);
 assert.equal(h.calls.length,1);assert.equal(body.predictions.length,1);assert.equal(body.predictions[0].stopId,'EXT:feed:a');
});
test('a favorite behind a map or occluding dialog is not a visible demand',async()=>{
 const map=demandHarness();map.queue(map.card(),['EXT:feed:a']);
 map.ctx.document.querySelector=selector=>selector==='#mapContainer.show'?{}:null;
 await map.drain();assert.equal(map.calls.length,0);
 const dialog=demandHarness();dialog.queue(dialog.card(),['EXT:feed:a']);
 dialog.ctx.document.elementFromPoint=()=>({visible:false});
 await dialog.drain();assert.equal(dialog.calls.length,0);
 const visible=demandHarness();visible.queue(visible.card(),['EXT:feed:a']);
 await visible.drain();assert.equal(visible.calls.length,1);
});

test('map interest applies only to its exact visible route AND boarding favorite; no store',async()=>{
 const h=demandHarness();
 const a=h.card(),b=h.card(),c=h.card();
 a.dataset={stopNumber:'470375'};b.dataset={stopNumber:'470376'};c.dataset={stopNumber:'470375'};
 h.queue(a,['EXT:feed:a','EXT:feed:alias']);h.queue(b,['EXT:feed:b']);h.queue(c,['EXT:feed:c'],true,'EXT:feed:other');
 h.ctx.document.querySelector=selector=>selector==='#mapContainer.show'?{}:null;
 h.ctx.mapSession={routeOnly:true,observationStopId:'EXT:feed:a',routeId:'EXT:feed:route',stopId:'470375',controller:new AbortController()};
 await h.drain();assert.equal(h.calls.length,1);assert.match(h.calls[0].url,/stopIds=EXT%3Afeed%3Aa$/);
 assert.equal(h.calls[0].options.cache,'no-store');
 const normal=demandHarness(),d=normal.card();d.dataset={stopNumber:'470375'};normal.queue(d,['EXT:feed:a']);
 normal.ctx.document.querySelector=selector=>selector==='#mapContainer.show'?{}:null;normal.ctx.mapSession={routeOnly:false,routeId:'EXT:feed:route',stopId:'470375',controller:new AbortController()};await normal.drain();assert.equal(normal.calls.length,0);
});
test('same receipt cannot renew expiry, and conflicts fail closed',()=>{
 const h=demandHarness(),prev={received:100,expires:190,arrival:300,predictionId:'p',stopId:'s',shapeId:'a',destination:'X'};
 assert.equal(h.ctx.observationUpdate(prev,{...prev,expires:200}).expires,190);
 assert.equal(h.ctx.observationUpdate(prev,{...prev,received:90,expires:190}),prev);
 assert.equal(h.ctx.observationUpdate(prev,{...prev,shapeId:'b'}),null);
 assert.equal(h.ctx.observationUpdate(prev,{...prev,received:101,expires:191}).expires,191);
});
test('propagated ETA requires explicit validated shape and different source stop; direct wins',()=>{
 const propagated={...actual,shapeId:'shape-a',destination:'VALLADOLID',predictionType:'propagated',sourceStopId:'upstream'};
 const p=c.selectObservedArrival(payload([propagated]),cap,now);assert.equal(p.predictionType,'propagated');assert.equal(p.sourceStopId,'upstream');
 assert.equal(c.selectObservedArrival(payload([{...propagated,sourceStopId:'exact-stop'}]),cap,now),null);
 assert.equal(c.selectObservedArrival(payload([{...propagated,shapeId:null}]),cap,now),null);
 assert.equal(c.selectObservedArrival(payload([propagated,{...actual,arrivalTime:'2026-12-25T17:39:00Z'}]),cap,now).predictionType,'direct');
 assert.equal(c.selectObservedArrival(payload([propagated]),cap,now+91000),null);
});
test('equal ETA for distinct opaque alias-group stops is pin-only, no arbitrary map demand',()=>{
 const exact=c.validatedRouteObservations({lineaId:'M12-exact',observations:{predictions:true,demand:true,stopIds:['exact-stop','second']}});
 const a={...actual,shapeId:'shape-a',destination:'VALLADOLID'};
 const selected=c.selectObservedArrival(payload([a,{...a,stopId:'second',predictionId:'p2'}]),exact,now);
 assert.equal(selected.stopId,null);assert.equal(selected.shapeId,null);assert.equal(selected.destination,null);assert.equal(selected.ambiguousStop,true);
 const h=demandHarness(),card=h.card();card.dataset={stopNumber:'470375'};
 assert.equal(h.ctx.sameObservationCapability({capability:exact,arrival:selected},exact),true);
 assert.equal(h.ctx.sameObservationCapability({capability:exact,arrival:selected},{...exact,stopIds:['exact-stop']}),false);
 h.ctx.document.querySelector=selector=>selector==='#mapContainer.show'?{}:null;
 h.ctx.mapSession={routeOnly:true,observationStopId:selected.stopId,routeId:exact.routeId,stopId:'470375',controller:new AbortController()};
 assert.equal(h.ctx.visiblePredictionFavorite(card,exact),false);
});
test('scheduled favorite map only queries its exact unique stop, never linked, followed, ambiguous or another favorite',async()=>{
 const h=demandHarness(),a=h.card(),b=h.card();
 a.id='fav-a';a.dataset={stopNumber:'470415'};b.id='fav-b';b.dataset={stopNumber:'470416'};
 h.queue(a,['EXT:feed:a']);h.queue(b,['EXT:feed:b']);
 h.ctx.document.querySelector=selector=>selector==='#mapContainer.show'?{}:null;
 h.ctx.mapSession={routeOnly:false,routeId:'EXT:feed:route',stopId:'470415',controller:new AbortController(),
  independentInterest:{favoriteId:'fav-a',routeId:'EXT:feed:route',stopId:'EXT:feed:a'}};
 const cap=h.ctx.validatedRouteObservations(h.metadata(['EXT:feed:a']));
 assert.equal(h.ctx.activeMapPredictionStop(a,cap,h.ctx.mapSession),'EXT:feed:a');
 assert.equal(h.ctx.activeMapPredictionStop(b,cap,h.ctx.mapSession),null);
 assert.equal(h.ctx.activeMapPredictionStop(a,{...cap,stopIds:['EXT:feed:a','EXT:feed:b']},h.ctx.mapSession),null);
 h.ctx.refreshState.receipts.set(a,{realtime:true});
 assert.equal(h.ctx.activeMapPredictionStop(a,cap,h.ctx.mapSession),null);
 h.ctx.refreshState.receipts.delete(a);h.ctx.window.rideTracking={getState:()=>({active:true})};
 assert.equal(h.ctx.activeMapPredictionStop(a,cap,h.ctx.mapSession),null);
 h.ctx.window.rideTracking={getState:()=>({active:false})};await h.drain();
 assert.equal(h.calls.length,1);assert.match(h.calls[0].url,/stopIds=EXT%3Afeed%3Aa$/);
});

test('retained observations demote on the exact original receipt without renewing and never defeat direct payload',()=>{
 const retained={...actual,shapeId:'shape-a',destination:'VALLADOLID',predictionType:'retained'};
 const prior=c.selectObservedArrival(payload([{...retained,predictionType:'direct'}]),cap,now);
 const next=c.selectObservedArrival(payload([retained]),cap,now);
 assert.equal(next.predictionType,'retained');assert.equal(next.sourceStopId,null);
 const h=demandHarness(),demoted=h.ctx.observationUpdate(prior,{...next,expires:next.expires+50000});
 assert.equal(demoted.predictionType,'retained');assert.equal(demoted.received,prior.received);assert.equal(demoted.expires,prior.expires);
 assert.equal(h.ctx.observationUpdate(prior,{...next,received:prior.received-1}),prior);
 assert.equal(h.ctx.observationUpdate(demoted,{...prior,received:prior.received+1}).predictionType,'direct');
 assert.equal(h.ctx.observationUpdate(prior,{...next,shapeId:'bad'}),null);
 assert.equal(c.selectObservedArrival(payload([retained,{...retained,predictionType:'direct',arrivalTime:'2026-12-25T17:39:00Z'}]),cap,now).predictionType,'direct');
 assert.equal(c.selectObservedArrival(payload([retained]),cap,now+91000),null);
});


test('pending recheck coalesces two visible stops once, never repeats or polls on hidden/old generation',async()=>{
 const pending=async()=>({json:async()=>({version:1,state:'pending',predictions:[]})});
 const h=demandHarness(pending);h.queue(h.card(),['EXT:feed:a']);h.queue(h.card(300),['EXT:feed:b']);await h.drain();
 assert.equal(h.calls.length,1);assert.equal(h.timers.size,1);assert.equal(await h.fire(),true);
 assert.equal(h.calls.length,2);assert.equal(h.calls[0].url,h.calls[1].url);assert.equal(await h.fire(),false);
 for(const cancel of [h=>h.ctx.document.visibilityState='hidden',h=>h.ctx.refreshState.generation++,h=>h.ctx.refreshState.active.controller.abort()]){
  const h=demandHarness(pending);h.queue(h.card(),['EXT:feed:a']);await h.drain();cancel(h);await h.fire();assert.equal(h.calls.length,1);
 }
 for(const handler of [async()=>({json:async()=>({version:1,state:'unavailable',predictions:[]})}),async()=>{throw Error('503')}]){
  const h=demandHarness(handler);h.queue(h.card(),['EXT:feed:a']);await h.drain();assert.equal(h.timers.size,0);
 }
});
test('pending partial retains direct subset, retries only missing currently visible stop',async()=>{
 let count=0;
 const h=demandHarness(async()=>({json:async()=>({version:1,state:'pending',predictions:++count===1?[{...actual,routeId:'EXT:feed:route',stopId:'EXT:feed:a',receivedAt:new Date().toISOString(),arrivalTime:new Date(Date.now()+180000).toISOString(),ageSeconds:0}]:[]})}));
 h.ctx.applyObservedPayload=()=>{};h.queue(h.card(),['EXT:feed:a']);h.queue(h.card(300),['EXT:feed:b']);await h.drain();
 assert.equal(await h.fire(),true);assert.equal(h.calls.length,2);assert.match(h.calls[1].url,/stopIds=EXT%3Afeed%3Ab$/);
});
test('opening exact scheduled map immediately requests only previously unqueried stop and never duplicates',async()=>{
 const h=demandHarness(),a=h.card(),b=h.card(1000);a.id='a';a.dataset={stopNumber:'470183'};b.id='b';b.dataset={stopNumber:'470166'};
 h.queue(a,['EXT:feed:a']);h.queue(b,['EXT:feed:b']);await h.drain();assert.equal(h.calls.length,1);
 h.ctx.refreshState.demandOwner=h.ctx.refreshState.active;
 h.ctx.document.querySelector=selector=>selector==='#mapContainer.show'?{}:null;
 h.ctx.mapSession={routeOnly:false,routeId:'EXT:feed:route',stopId:'470166',controller:new AbortController(),independentInterest:{favoriteId:'b',routeId:'EXT:feed:route',stopId:'EXT:feed:b'}};
 h.ctx.startOpenedMapDemand(h.ctx.mapSession);await h.ctx.refreshState.active.demandObservationStates.get('EXT:feed:route').inFlight;
 assert.equal(h.calls.length,2);assert.match(h.calls[1].url,/stopIds=EXT%3Afeed%3Ab$/);
 h.ctx.startOpenedMapDemand(h.ctx.mapSession);assert.equal(h.calls.length,2);
});
test('departing nonactive map cannot occlude home demands; other overlays still can',async()=>{
 const h=demandHarness(),card=h.card(),mapHit={visible:false,map:true},visible={visible:true};h.queue(card,['EXT:feed:a']);
 h.ctx.document.querySelector=selector=>selector==='#mapContainer:not(.show):not(.ride-tracking-active)'?{contains:x=>x.map===true}:null;
 h.ctx.document.elementFromPoint=()=>mapHit;h.ctx.document.elementsFromPoint=()=>[mapHit,visible];
 await h.drain();assert.equal(h.calls.length,1);
 const other=demandHarness(),c=other.card();other.queue(c,['EXT:feed:b']);other.ctx.document.querySelector=h.ctx.document.querySelector;
 other.ctx.document.elementsFromPoint=()=>[mapHit,{visible:false},visible];await other.drain();assert.equal(other.calls.length,0);
});
