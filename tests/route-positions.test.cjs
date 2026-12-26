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
 let now=epoch,timerId=0;const timers=new Map(),calls=[],layers=new Set(),label={textContent:''},listeners={};let visible=true;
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
 assert.equal(s.routeVehicleState.markers.size,2);assert.equal(h.layers.size,1);assert.match(h.label.textContent,/sin viaje identificado/);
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
