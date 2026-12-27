const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const base=__dirname+'/../js/';
const spec=fs.readFileSync(base+'route-positions.js','utf8');
const routeSource=fs.readFileSync(base+'route-metadata.js','utf8');
const mapa=fs.readFileSync(base+'mapa.js','utf8');
const routeId='EXT:feed:route',shapeId='EXT:feed:shape',stopId='EXT:feed:stop';
const meta={lineaId:routeId,linea:'L01',observations:{predictions:true,positions:true,shapePositions:true,stopIds:[stopId],demand:true}};
const epoch=Date.parse('2026-12-25T17:35:20.955Z');
function fixture(received=epoch){return {lineaId:routeId,shapeId,tripId:null,vehicleId:'EXT:feed:284',latitud:41.5845086,longitud:-4.7256491,receivedAt:new Date(received).toISOString(),ageSeconds:0,timestamp:null};}
const body=(positions=[],state='fresh')=>({version:1,state,positions});
function harness(handler=async()=>body([fixture()])){
 let now=epoch,timerId=0;const timers=new Map(),calls=[],layers=new Set(),label={textContent:'',get innerHTML(){return this.textContent;},set innerHTML(value){this.textContent=value;}},listeners={};let visible=true;
 class Clock extends Date {constructor(...a){super(...(a.length?a:[now]));}static now(){return now;}}
 const document={visibilityState:'visible',querySelector:()=>visible?{}:null,getElementById:()=>label,createElement:()=>({textContent:''}),addEventListener:(event,fn)=>listeners[event]=fn};
 const L={layerGroup:()=>{const markers=new Set();return {markers,addTo(map){layers.add(this);return this;},addLayer(m){markers.add(m);},removeLayer(m){markers.delete(m);}};},marker:([lat,lng],o)=>({lat,lng,options:o,getLatLng(){return{lat:this.lat,lng:this.lng};},setLatLng([lat,lng]){this.lat=lat;this.lng=lng;},bindPopup(p,o){this.popup=p.textContent;return this;}})};
 const c=vm.createContext({Date:Clock,AbortController,URLSearchParams,Map,Set,document,window:{},L,myMap:{removeLayer:l=>layers.delete(l)},
  setTimeout:(fn,delay)=>{timers.set(++timerId,{fn,delay});return timerId;},clearTimeout:id=>timers.delete(id),
  apiEndPoint:'',boundedFetch:async(url,signal,timeout,options)=>{calls.push({url,signal,timeout,options});const p=await handler(url,signal,calls.length);return {ok:true,json:async()=>p};},
  crearIconoBus:(number,route)=>({number,route}),isMapSession:s=>s===c.mapSession&&!s.controller.signal.aborted});
 vm.runInContext(routeSource,c);vm.runInContext(mapa.slice(mapa.indexOf('function validMapPoint('),mapa.indexOf('function validBusMapPosition(')),c);vm.runInContext(spec,c);
 function session(route=meta,overrides={}){const s={routeOnly:true,routeGeometryReady:true,routeId,shapeId,observationStopId:stopId,favoriteId:'favorite',controller:new AbortController(),...overrides};c.mapSession=s;c.initializeRouteVehiclePositions(s,route,'L01');return s;}
 const advance=ms=>{now+=ms;};
 const fire=async(delay)=>{const entry=[...timers].find(([,t])=>t.delay===delay);if(!entry)return false;timers.delete(entry[0]);entry[1].fn();await Promise.resolve();await Promise.resolve();await Promise.resolve();return true;};
 return {c,session,calls,timers,layers,label,advance,fire,listeners,document,hide:()=>{visible=false;document.visibilityState='hidden';listeners.visibilitychange();},show:()=>{visible=true;document.visibilityState='visible';listeners.visibilitychange();}};
}
test('new explicit capability only; old API, normal trip, unknown shape and unverified stop make no GPS request',async()=>{
 const h=harness();const old={...meta,observations:{...meta.observations,shapePositions:false}};
 for(const [route,over] of [[old,{}],[meta,{routeOnly:false}],[meta,{shapeId:null}],[meta,{observationStopId:'unknown'}],[meta,{routeGeometryReady:false}],[meta,{shapeId:'bad,shape'}]]){
  const s=h.session(route,over);await h.c.refreshRouteVehiclePositions(s);
 }
 const oldSession=h.session(old);h.label.textContent='existing footer';h.c.clearRouteVehiclePositions(oldSession);h.c.revalidateRoutePositionsForFavorite({id:'favorite'},old,h.c.validatedRouteObservations(old));assert.equal(h.label.textContent,'existing footer');
 assert.equal(h.calls.length,0);assert.equal(h.c.validatedRouteObservations(old).shapePositions,undefined);
 assert.equal(h.c.validatedRouteObservations(meta).shapePositions,true);
});
test('one exact variant demand per minute; pending one pure recheck; reopen uses cached-only',async()=>{
 const h=harness(async(url,signal,n)=>n===1?body([],'pending'):body([fixture()]));let s=h.session();
 await h.c.refreshRouteVehiclePositions(s);assert.equal(h.calls.length,1);assert.equal(h.calls[0].url,'/v2/linePositions/EXT%3Afeed%3Aroute?shapeId=EXT%3Afeed%3Ashape&demand=1');
 assert.equal(h.calls[0].options.cache,'no-store');await h.c.refreshRouteVehiclePositions(s);assert.equal(h.calls.length,1);
 h.advance(5500);assert.equal(await h.fire(5500),true);assert.equal(h.calls.length,2);assert.equal(h.calls[1].url,'/v2/linePositions/EXT%3Afeed%3Aroute?shapeId=EXT%3Afeed%3Ashape');
 await Promise.resolve();assert.equal(await h.fire(5500),false);
 h.c.clearRouteVehiclePositions(s);s.controller.abort();s=h.session();await h.c.refreshRouteVehiclePositions(s);assert.equal(h.calls.length,3);assert.ok(!h.calls[2].url.includes('demand='));
 h.advance(60000);await h.c.refreshRouteVehiclePositions(s);assert.equal(h.calls.length,4);assert.match(h.calls[3].url,/demand=1$/);
});
test('strict route shape vehicle trip-null identity, coordinates and original source receipt',()=>{
 const h=harness(),s=h.session(),row=fixture();
 const invalid=[{...row,lineaId:'foreign'},{...row,shapeId:'foreign'},{...row,tripId:'certified-other'}, {...row,tripId:undefined},{...row,trip_id:'foreign'}, {...row,vehicleId:''},{...row,latitud:91},{...row,longitud:' '},{...row,latitud:'41.5'},{...row,ageSeconds:undefined},{...row,ageSeconds:NaN},{...row,ageSeconds:-1},{...row,ageSeconds:90},{...row,ageSeconds:'3'},{...row,receivedAt:'bad'},{...row,receivedAt:new Date(epoch+1).toISOString()},{...row,receivedAt:new Date(epoch-90000).toISOString()}];
 const got=h.c.validatedRouteVehicleRows(body([row,...invalid]),s,epoch);assert.equal(got.records.size,1);assert.equal(got.records.get(row.vehicleId).expires,epoch+90000);assert.equal(got.records.get(row.vehicleId).lat,row.latitud);
 for(const p of invalid)assert.equal(h.c.validatedRouteVehicleRows(body([p]),s,epoch).records.size,0);
 assert.equal(h.c.validatedRouteVehicleRows([row],s,epoch),null);
 const skew=h.c.validatedRouteVehicleRows(body([{...row,receivedAt:new Date(epoch-20000).toISOString(),ageSeconds:60}]),s,epoch);assert.equal(skew.records.get(row.vehicleId).expires,epoch+30000);
 const receipt=h.c.validatedRouteVehicleRows(body([{...row,receivedAt:new Date(epoch-50000).toISOString(),ageSeconds:5}]),s,epoch);assert.equal(receipt.records.get(row.vehicleId).expires,epoch+40000);
});
test('independent markers and footer only, multi vehicles, original expiry, same receipt conflict fail closed',async()=>{
 const h=harness(),s=h.session(),a=fixture(),b={...a,vehicleId:'EXT:feed:285',latitud:41.59};h.c.applyRouteVehiclePositions(body([a,b]),s);
 assert.equal(s.routeVehicleState.markers.size,2);assert.equal(h.layers.size,1);assert.match(h.label.textContent,/La más antigua, recibida hace 0s/);
 const marker=s.routeVehicleState.markers.get(a.vehicleId);assert.equal(marker.options.icon.number,'L01');assert.match(marker.popup,/sin viaje identificado/);
 h.advance(20000);h.c.applyRouteVehiclePositions(body([a,b]),s);assert.equal(s.routeVehicleState.records.get(a.vehicleId).expires,epoch+90000);assert.equal(s.routeVehicleState.markers.get(a.vehicleId),marker);
 const conflict={...a,latitud:41.6};h.c.applyRouteVehiclePositions(body([conflict,b]),s);assert.ok(!s.routeVehicleState.markers.has(a.vehicleId));h.c.applyRouteVehiclePositions(body([a,b]),s);assert.ok(!s.routeVehicleState.markers.has(a.vehicleId));
 const renewed={...conflict,receivedAt:new Date(epoch+20000).toISOString()};h.c.applyRouteVehiclePositions(body([renewed,b]),s);assert.equal(s.routeVehicleState.markers.size,2);
 h.advance(70001);h.c.paintRouteVehiclePositions(s);assert.equal(s.routeVehicleState.markers.size,1);h.advance(20000);h.c.paintRouteVehiclePositions(s);assert.equal(s.routeVehicleState.markers.size,0);assert.equal(h.layers.size,0);assert.match(h.label.textContent,/no hay datos/);
});
test('pending preserves only coherent verified prior; fresh empty/unavailable clears; hidden/close/capability loss cancels',async()=>{
 const h=harness(async()=>body([],'pending')),s=h.session();h.c.applyRouteVehiclePositions(body([fixture()]),s);h.c.applyRouteVehiclePositions(body([],'pending'),s);assert.equal(s.routeVehicleState.markers.size,1);
 h.c.applyRouteVehiclePositions(body([],'fresh'),s);assert.equal(s.routeVehicleState.markers.size,0);
 h.c.applyRouteVehiclePositions(body([fixture()]),s);h.c.applyRouteVehiclePositions(body([fixture()],'unavailable'),s);assert.equal(s.routeVehicleState.markers.size,0);
 await h.c.refreshRouteVehiclePositions(s);assert.equal(h.calls.length,1);assert.ok([...h.timers.values()].some(t=>t.delay===5500));h.hide();assert.equal(await h.fire(5500),false);assert.equal(h.calls.length,1);h.show();
 h.c.revalidateRoutePositionsForFavorite({id:'other'},null,null);assert.equal(s.routePositionsAllowed,true);
 h.c.revalidateRoutePositionsForFavorite({id:'favorite'},null,null);assert.equal(s.routePositionsAllowed,false);assert.equal(h.layers.size,0);
});
test('late response on hidden or replaced map cannot paint new session',async()=>{
 let resolve;const h=harness(async()=>new Promise(r=>resolve=r)),a=h.session();const p=h.c.refreshRouteVehiclePositions(a);
 const ctrl=a.routeVehicleState.controller;h.c.clearRouteVehiclePositions(a);a.controller.abort();const b=h.session(meta,{shapeId:'EXT:feed:other'});resolve(body([fixture()]));await p;
 assert.equal(ctrl.signal.aborted,true);assert.equal(a.routeVehicleState.markers.size,0);assert.equal(b.routeVehicleState.markers.size,0);assert.equal(h.layers.size,0);
});

test('first verified independent GPS fits boarding and all offscreen markers once, never zooms inward or follows later movement',()=>{
 const h=harness(),s=h.session(meta,{viewIntent:{userInteracted:false,initialFitDone:false,initialZoom:15}});const fits=[];
 h.c.paradaMarker={getLatLng:()=>({lat:41.6183921,lng:-4.7260639})};h.c.myMap.getSize=()=>({x:430,y:720});h.c.myMap.getZoom=()=>14;
 h.c.myMap.latLngToContainerPoint=([lat])=>({x:215,y:lat<41.6?900:360});h.c.L.latLngBounds=points=>points;h.c.myMap.fitBounds=(points,options)=>fits.push({points,options});
 const a=fixture(),b={...a,vehicleId:'EXT:feed:285',latitud:41.59};h.c.applyRouteVehiclePositions(body([a,b]),s);
 assert.equal(fits.length,1);assert.equal(fits[0].points.length,3);assert.equal(fits[0].options.maxZoom,14);assert.equal(fits[0].options.animate,false);assert.equal(s.viewIntent.initialFitDone,true);
 h.advance(5000);h.c.applyRouteVehiclePositions(body([{...a,latitud:41.58,receivedAt:new Date(epoch+5000).toISOString()}]),s);assert.equal(fits.length,1);
});
test('no initial fit after trusted map intent, nor later if first set already inside view',()=>{
 for(const userInteracted of [true,false]){
  const h=harness(),s=h.session(meta,{viewIntent:{userInteracted,initialFitDone:false,initialZoom:15}});let fits=0;
  h.c.paradaMarker={getLatLng:()=>({lat:41.6183921,lng:-4.7260639})};h.c.myMap.getSize=()=>({x:430,y:720});h.c.myMap.getZoom=()=>15;
  h.c.myMap.latLngToContainerPoint=()=>({x:215,y:userInteracted?900:360});h.c.L.latLngBounds=points=>points;h.c.myMap.fitBounds=()=>fits++;
  h.c.applyRouteVehiclePositions(body([fixture()]),s);assert.equal(s.viewIntent.initialFitDone,true);assert.equal(fits,0);
  h.c.myMap.latLngToContainerPoint=()=>({x:215,y:1000});h.advance(1000);h.c.applyRouteVehiclePositions(body([fixture(epoch+1000)]),s);assert.equal(fits,0);
 }
});

test('route GPS footer ages original receipts without requests, conservative oldest and pending replay; clears at expiry',async()=>{
 const h=harness(),s=h.session(),a=fixture(),b={...a,vehicleId:'EXT:feed:285',receivedAt:new Date(epoch-25000).toISOString(),ageSeconds:30};
 h.c.applyRouteVehiclePositions(body([a,b]),s);assert.match(h.label.innerHTML,/La más antigua, recibida hace 30s/);
 h.advance(1000);assert.ok(await h.fire(1000));assert.match(h.label.innerHTML,/31s/);
 h.c.applyRouteVehiclePositions(body([a,b],'pending'),s);assert.match(h.label.innerHTML,/31s/);
 h.advance(59001);h.c.paintRouteVehiclePositions(s);assert.equal(s.routeVehicleState.markers.size,1);assert.match(h.label.innerHTML,/Recibida hace 1 min 0s/);
 h.advance(30000);h.c.paintRouteVehiclePositions(s);assert.equal(s.routeVehicleState.markers.size,0);assert.match(h.label.textContent,/no hay datos/);assert.equal(h.calls.length,0);
});

test('scheduled GPS scope only exact current selected primary row and unique opaque stop, no future or linked tracking',()=>{
 const h=harness(),row={shapeId,stopId,tripId:'trip-exact',stopSequence:9,llegada:'18:40:00',fechaHoraLlegada:'2026-12-25T18:40:00+01:00'};
 const receipt={realtime:false,scheduled:Date.parse(row.fechaHoraLlegada)};
 const get=(r=row,t=row.tripId,m=meta,v=receipt)=>h.c.scheduledRoutePositionScope(r,t,m,v,'favorite',epoch);
 assert.equal(get().shapeId,shapeId);assert.equal(get().stopSequence,9);
 assert.equal(get(row,'different'),null);assert.equal(get({...row,shapeId:undefined}),null);assert.equal(get({...row,stopSequence:'9'}),null);
 assert.equal(get({...row,stopId:'other'}),null);assert.equal(get(row,row.tripId,{...meta,observations:{...meta.observations,stopIds:[stopId,'other']}}),null);
 assert.equal(get(row,row.tripId,meta,{...receipt,realtime:true}),null);assert.equal(get(row,row.tripId,meta,{...receipt,scheduled:receipt.scheduled+1000}),null);
 const future={...row,fechaHoraLlegada:'2026-12-26T18:40:00+01:00'};assert.equal(get(future,future.tripId,meta,{...receipt,scheduled:Date.parse(future.fechaHoraLlegada)}),null);
 h.c.window.rideTracking={getState:()=>({active:true})};assert.equal(get(),null);
});
test('scheduled map scope waits for exact geometry and absence of linked position, then one independent request; linked clears and hidden/close cancels',async()=>{
 const h=harness(),s=h.session(meta,{routeOnly:false,scheduledShapeScope:{arrival:epoch+100000},routeGeometryReady:false});
 assert.ok(s.routeVehicleState);await h.c.refreshRouteVehiclePositions(s);assert.equal(h.calls.length,0);
 s.routeGeometryReady=true;await h.c.refreshRouteVehiclePositions(s);assert.equal(h.calls.length,0);
 s.linkedPositionKnown=true;s.linkedPosition=false;await h.c.refreshRouteVehiclePositions(s);assert.equal(h.calls.length,1);assert.equal(s.routeVehicleState.markers.size,1);
 await h.c.refreshRouteVehiclePositions(s);assert.equal(h.calls.length,1);
 s.linkedPosition=true;h.c.clearRouteVehiclePositions(s);assert.equal(s.routeVehicleState.markers.size,0);
 await h.c.refreshRouteVehiclePositions(s);assert.equal(h.calls.length,1);
 s.linkedPosition=false;h.c.window.rideTracking={getState:()=>({active:true})};await h.c.refreshRouteVehiclePositions(s);assert.equal(h.calls.length,1);
 h.c.window.rideTracking={getState:()=>({active:false})};h.hide();await h.c.refreshRouteVehiclePositions(s);assert.equal(h.calls.length,1);
});

test('scheduled map initial position read is one-shot across repeated linked loss; only favorite cadence resumes',async()=>{
 const h=harness(),s=h.session(meta,{routeOnly:false,scheduledShapeScope:{arrival:epoch+100000},routeGeometryReady:true,linkedPositionKnown:false});
 h.c.maybeStartScheduledRoutePositions(s);assert.equal(h.calls.length,0);assert.equal(s.scheduledInitialPositionStarted,undefined);
 s.linkedPositionKnown=true;s.linkedPosition=false;h.c.maybeStartScheduledRoutePositions(s);assert.equal(h.calls.length,1);assert.equal(s.scheduledInitialPositionStarted,true);
 // Repeated normal-trip polls with linked takeover clear state.lastRead.
 for(let i=0;i<3;i++){
  await Promise.resolve();await Promise.resolve();s.linkedPosition=true;h.c.clearRouteVehiclePositions(s);
  s.linkedPosition=false;h.advance(5000);h.c.maybeStartScheduledRoutePositions(s);assert.equal(h.calls.length,1);
 }
 h.c.revalidateRoutePositionsForFavorite({id:'favorite'},meta,h.c.validatedRouteObservations(meta));assert.equal(h.calls.length,2);
 assert.ok(!h.calls[1].url.includes('demand='));
 h.hide();h.show();h.c.maybeStartScheduledRoutePositions(s);assert.equal(h.calls.length,2);
});
const retainedBody=(positions,reason='http',state='retained')=>({version:1,state,coverage:[{sourceCoverage:'unknown',partial:true,retained:true,retainedReason:reason}],positions});
test('typed retained positive opens a new map with original receipt and expiry, pending typed cohort replaces unrelated old rows',()=>{
 const h=harness(),s=h.session(),a=fixture(),other={...a,vehicleId:'EXT:feed:999'};
 h.advance(61000);const pending=retainedBody([{...a,ageSeconds:61}],'pending','pending');
 h.c.applyRouteVehiclePositions(body([{...a,ageSeconds:61},{...other,ageSeconds:61}]),s);
 assert.equal(s.routeVehicleState.markers.size,2);
 h.c.applyRouteVehiclePositions(pending,s);assert.equal(s.routeVehicleState.markers.size,1);assert.ok(s.routeVehicleState.markers.has(a.vehicleId));
 const original=s.routeVehicleState.records.get(a.vehicleId).expires;
 // A queued retry after previous typed HTTP failure may keep that reason.
 assert.equal(h.c.applyRouteVehiclePositions(retainedBody([{...a,ageSeconds:61}],'http','pending'),s),true);
 assert.equal(s.routeVehicleState.records.get(a.vehicleId).expires,original);
 h.advance(6000);h.c.applyRouteVehiclePositions(retainedBody([{...a,ageSeconds:67}]),s);
 assert.equal(s.routeVehicleState.records.get(a.vehicleId).expires,original);assert.match(h.label.innerHTML,/Recibida hace 1 min 7s/);
 h.advance(1000);h.c.applyRouteVehiclePositions(retainedBody([{...a,ageSeconds:3}]),s);
 assert.equal(s.routeVehicleState.records.get(a.vehicleId).expires,original);
 h.c.clearRouteVehiclePositions(s);const opened=h.session();
 h.c.applyRouteVehiclePositions(retainedBody([{...a,ageSeconds:68}]),opened);
 assert.equal(opened.routeVehicleState.markers.size,1);assert.equal(opened.routeVehicleState.records.get(a.vehicleId).expires,original);
 h.advance(22000);h.c.paintRouteVehiclePositions(opened);assert.equal(opened.routeVehicleState.markers.size,0);assert.match(h.label.textContent,/no hay datos/);assert.equal(h.calls.length,0);
});
test('retained proof is exact, whole positive cohort only; malformed/conflicting/empty clears, never merges',()=>{
 const a=fixture(),b={...a,vehicleId:'EXT:feed:285'},invalid=[
  retainedBody([]),{...retainedBody([a]),positions:null},{...retainedBody([a]),version:2},retainedBody([a],'mystery'),retainedBody([a],'http','fresh'),
  {...retainedBody([a]),coverage:[]},{...retainedBody([a]),coverage:[{sourceCoverage:'unknown',partial:false,retained:true,retainedReason:'http'}]},
  retainedBody([a,{...b,shapeId:'foreign'}]),retainedBody([a,a]),
  retainedBody([a,{...b,receivedAt:new Date(epoch-1000).toISOString()}]),
  retainedBody([a,{...a,latitud:41.6}]),retainedBody([{...a,timestamp:123}]),
  {...retainedBody([a],'pending','pending'),coverage:[{sourceCoverage:'unknown',partial:true,retained:false}]},
  {...retainedBody([a],'pending','pending'),coverage:[{sourceCoverage:'unknown',partial:true,retainedReason:'unknown'}]}
 ];
 for(const raw of invalid){const h=harness(),s=h.session();h.c.applyRouteVehiclePositions(body([a]),s);assert.equal(h.c.applyRouteVehiclePositions(raw,s),false);assert.equal(s.routeVehicleState.markers.size,0);}
 const h=harness(),s=h.session();h.c.applyRouteVehiclePositions(body([a]),s);
 h.c.applyRouteVehiclePositions(retainedBody([{...a,latitud:41.6}]),s);assert.equal(s.routeVehicleState.markers.size,0);
 h.c.applyRouteVehiclePositions(retainedBody([a]),s);assert.equal(s.routeVehicleState.markers.size,0);
 const h2=harness(),s2=h2.session();h2.c.applyRouteVehiclePositions(retainedBody([a,{...a,latitud:41.6}]),s2);
 h2.c.applyRouteVehiclePositions(retainedBody([{...a,receivedAt:new Date(epoch-1000).toISOString()}]),s2);assert.equal(s2.routeVehicleState.rejected.get(a.vehicleId),epoch);
 h2.c.applyRouteVehiclePositions(retainedBody([a]),s2);assert.equal(s2.routeVehicleState.markers.size,0);
});
test('authoritative fresh empty and newer positive prevent older retained resurrection; unknown unavailable clears',()=>{
 const h=harness(),s=h.session(),a=fixture();h.c.applyRouteVehiclePositions(body([a]),s);
 h.advance(10000);h.c.applyRouteVehiclePositions(body([]),s);assert.equal(s.routeVehicleState.markers.size,0);
 assert.equal(h.c.applyRouteVehiclePositions(retainedBody([{...a,ageSeconds:10}]),s),false);assert.equal(s.routeVehicleState.markers.size,0);
 h.advance(10000);const next=fixture(epoch+20000);h.c.applyRouteVehiclePositions(body([next]),s);assert.equal(s.routeVehicleState.markers.size,1);
 assert.equal(h.c.applyRouteVehiclePositions(retainedBody([{...a,ageSeconds:20}]),s),false);assert.equal(s.routeVehicleState.records.get(next.vehicleId).received,epoch+20000);
 h.c.applyRouteVehiclePositions(body([],'unavailable'),s);assert.equal(s.routeVehicleState.markers.size,0);
});

test('merged scheduled GPS and retention share one cadence, linked takeover clears and authoritative empty survives reopen of scoped state',async()=>{
 const h=harness(async(url,signal,n)=>n===1?body([fixture()]):retainedBody([{...fixture(),ageSeconds:30}]));
 const s=h.session(meta,{routeOnly:false,scheduledShapeScope:{arrival:epoch+100000},routeGeometryReady:true,linkedPositionKnown:true,linkedPosition:false});
 h.c.maybeStartScheduledRoutePositions(s);await new Promise(resolve=>setImmediate(resolve));
 assert.equal(h.calls.length,1);assert.equal(s.routeVehicleState.markers.size,1);
 s.linkedPosition=true;h.c.clearRouteVehiclePositions(s);assert.equal(s.routeVehicleState.markers.size,0);
 h.advance(30000);s.linkedPosition=false;h.c.maybeStartScheduledRoutePositions(s);assert.equal(h.calls.length,1);
 h.c.revalidateRoutePositionsForFavorite({id:'favorite'},meta,h.c.validatedRouteObservations(meta));
 await new Promise(resolve=>setImmediate(resolve));
 assert.equal(h.calls.length,2);assert.ok(!h.calls[1].url.includes('demand='));assert.equal(s.routeVehicleState.markers.size,1);
 assert.equal(s.routeVehicleState.records.get(fixture().vehicleId).expires,epoch+90000);
 h.c.applyRouteVehiclePositions(body([]),s);assert.equal(s.routeVehicleState.markers.size,0);
 s.linkedPosition=true;h.c.clearRouteVehiclePositions(s);s.linkedPosition=false;
 assert.equal(h.c.applyRouteVehiclePositions(retainedBody([{...fixture(),ageSeconds:30}]),s),false);
 assert.equal(s.routeVehicleState.markers.size,0);assert.equal(h.calls.length,2);
});

test('scheduled GPS uses explicit exact service day, date-specific previous and malformed rows remain ineligible',()=>{
 const h=harness(),row={shapeId,stopId,tripId:'trip-exact',stopSequence:9,llegada:'01:50:00',fechaHoraLlegada:'2027-10-31T02:50:00+02:00',serviceDate:'20271031'};
 const now=Date.parse('2027-10-31T00:40:00Z'),receipt={realtime:false,scheduled:Date.parse(row.fechaHoraLlegada)};
 assert.equal(h.c.scheduledRoutePositionScope(row,row.tripId,meta,receipt,'favorite',now).shapeId,shapeId);
 assert.equal(h.c.scheduledRoutePositionScope({...row,serviceDate:'20271030'},row.tripId,meta,receipt,'favorite',now),null);
 assert.equal(h.c.scheduledRoutePositionScope({...row,serviceDate:'bad'},row.tripId,meta,receipt,'favorite',now),null);
});
