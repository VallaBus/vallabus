const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const api=fs.readFileSync(__dirname+'/../js/api.js','utf8');
const read=(start,end)=>api.slice(api.indexOf(start),api.indexOf(end,api.indexOf(start)));
const now=Date.parse('2026-12-25T19:54:20Z');
function setup(fetchApi=async()=>({ok:true,json:async()=>[]})) {
 let clock=now; const timers=[];
 const date=class extends Date {static now(){return clock;}};
 const c=vm.createContext({Date:date,Map,WeakMap,console:{error(){}},fetchApi,cleanMatricula:x=>x,
  setTimeout:(f,ms)=>{timers.push({f,ms});return timers.length;},clearTimeout(){}});
 vm.runInContext(read('const BUS_OCCUPANCY_LABELS','// Obtener todas los avisos'),c);
 vm.runInContext(read('const vehicleSnapshots =','function markArrivalFreshness('),c);
 return {c,timers,advance:ms=>clock+=ms};
}
const rt={tripId:'trip-a',vehicleId:'345',matricula:'ABC',ocupacion:'MANY_SEATS_AVAILABLE',fechaHoraLlegada:'2026-12-25T20:04:20Z'};
test('current exact realtime occupancy is normalized without inventing unknown statuses',()=>{
 const {c}=setup();assert.equal(c.normalizeBusOccupancy('MANY_SEATS_AVAILABLE'),'many');
 for(const value of [null,undefined,'unknown','',123,'MALICIOUS_HTML'])assert.equal(c.normalizeBusOccupancy(value),null);
 assert.equal(c.normalizeBusOccupancy('NO_DATA_AVAILABLE'),'no');
 const a=c.selectedCardVehicle(null,'trip-a',rt,now,now);
 assert.equal(a.record.ocupacion,'many');assert.equal(a.explicit,true);assert.equal(a.record.expires,now+90000);
 assert.equal(c.selectedCardVehicle(null,'trip-b',rt,now,now).record,null);
 const placeholder=c.selectedCardVehicle(null,'trip-a',{...rt,fechaHoraLlegada:null,ocupacion:null},now,now);
 assert.equal(placeholder.record,null);assert.equal(placeholder.explicit,false);
});
test('omitted occupancy preserves only same confirmed trip/vehicle and original expiry; explicit absence clears',()=>{
 const {c}=setup();const first=c.selectedCardVehicle(null,'trip-a',rt,now,now).record;
 const omitted={...rt,ocupacion:undefined};
 const retained=c.selectedCardVehicle(first,'trip-a',omitted,now+50000,now+50000);
 assert.equal(retained.record,first);assert.equal(retained.record.expires,now+90000);assert.equal(retained.explicit,false);
 assert.equal(c.selectedCardVehicle(first,'trip-a',{...omitted,vehicleId:'other'},now+50000,now+50000).record.ocupacion,null);
 assert.equal(c.selectedCardVehicle(first,'trip-a',{...omitted,vehicleId:undefined},now+50000,now+50000).record.ocupacion,null);
 assert.equal(c.selectedCardVehicle(first,'trip-a',{...rt,ocupacion:null},now+50000,now+50000).record.ocupacion,null);
 assert.equal(c.selectedCardVehicle(first,'trip-a',omitted,now+91000,now+91000).record.ocupacion,null);
 assert.equal(c.selectedCardVehicle(first,'trip-a',null,now+1000,now+1000).record,null);
});
test('source receipt/measurement age bounds expiry without renewal',()=>{
 const {c}=setup();
 assert.equal(c.vehicleObservationExpiry({},now,now),now+90000);
 assert.equal(c.vehicleObservationExpiry({timestamp:(now-30000)/1000},now,now),now+60000);
 assert.equal(c.vehicleObservationExpiry({timestamp:(now-91000)/1000},now,now),0);
 assert.equal(c.vehicleObservationExpiry({timestamp:'nonsense'},now,now),0);
 assert.equal(c.vehicleObservationExpiry({receivedAt:new Date(now-35000).toISOString()},now,now),now+55000);
 assert.equal(c.vehicleObservationExpiry({},now-90000,now),0);
});
test('position result distinguishes empty, mismatch and transport failure; encodes exact trip',async()=>{
 const calls=[];let data=[];
 const {c}=setup(async url=>{calls.push(url);if(data==='error')throw Error('offline');return {ok:true,json:async()=>data};});
 assert.equal((await c.fetchBusInfoResult('EXT:x/a')).status,'absent');
 assert.equal(calls[0],'/v2/busPosition/EXT%3Ax%2Fa');
 data=[{tripId:'wrong',ocupacion:'MANY_SEATS_AVAILABLE'}];assert.equal((await c.fetchBusInfoResult('EXT:x/a')).status,'absent');
 data='error';assert.equal((await c.fetchBusInfoResult('EXT:x/a')).status,'error');
 data=[{tripId:'EXT:x/a',ocupacion:'MANY_SEATS_AVAILABLE',vehicleId:'v'}];const ok=await c.fetchBusInfoResult('EXT:x/a');assert.equal(ok.status,'ok');assert.equal(ok.info.ocupacion,'many');
});
test('combineBusData carries exact realtime occupancy and original timestamp',()=>{
 const c=vm.createContext({selectRouteRows:data=>data.lineas});
 vm.runInContext(read('function combineBusData(','// Combina los datos programados y tiempo real de dos días'),c);
 const data={lineas:[{linea:'3',realtime:[{trip_id:'trip-a',ocupacion:'MANY_SEATS_AVAILABLE',vehicleId:'345',timestamp:123}]}]};
 const r=c.combineBusData(data)['3']['trip-a'].realTime;
 assert.equal(r.ocupacion,'MANY_SEATS_AVAILABLE');assert.equal(r.vehicleId,'345');assert.equal(r.timestamp,123);
});
test('card paints only matching trip, expiry clears icon/vehicle and obsolete timers cannot affect new record',()=>{
 const {c,timers,advance}=setup();const line={dataset:{tripId:'trip-a'}},occupancy={className:'ocupacion null'};
 const card={isConnected:true,querySelector:s=>s==='.linea'?line:occupancy};
 const first=c.selectedCardVehicle(null,'trip-a',rt,now,now).record;
 c.setCardVehicleSnapshot(card,first);assert.equal(occupancy.className,'ocupacion many');assert.equal(line.dataset.vehicleId,'345');assert.equal(timers[0].ms,90000);
 advance(30000);line.dataset.tripId='trip-b';
 const second=c.selectedCardVehicle(null,'trip-b',{...rt,tripId:'trip-b',vehicleId:'777'},now+30000,now+30000).record;
 c.setCardVehicleSnapshot(card,second);timers[0].f();assert.equal(line.dataset.vehicleId,'777');
 advance(90000);timers[1].f();assert.equal(occupancy.className,'ocupacion null');assert.equal(line.dataset.vehicleId,undefined);
});
test('position response selects exact known vehicle, rejects conflicting/ambiguous matches and known absence object',async()=>{
 let data=[{tripId:'trip-a',vehicleId:'other',ocupacion:'FULL'},{tripId:'trip-a',vehicleId:'345',ocupacion:'MANY_SEATS_AVAILABLE'}];
 const {c}=setup(async()=>({ok:true,json:async()=>data}));
 const match=await c.fetchBusInfoResult('trip-a',undefined,'345');assert.equal(match.info.vehicleId,'345');assert.equal(match.info.ocupacion,'many');
 assert.equal((await c.fetchBusInfoResult('trip-a')).status,'absent');
 assert.equal((await c.fetchBusInfoResult('trip-a',undefined,'missing')).status,'absent');
 data=[{tripId:'trip-a',vehicleId:'345',ocupacion:'FULL'},{tripId:'trip-a',vehicleId:'345',ocupacion:'MANY_SEATS_AVAILABLE'}];
 assert.equal((await c.fetchBusInfoResult('trip-a',undefined,'345')).status,'absent');
 data={error:'No hay datos disponibles en tiempo real para el viaje trip-a.'};
 assert.equal((await c.fetchBusInfoResult('trip-a',undefined,'345')).status,'absent');
 data={error:'No hay datos disponibles en tiempo real para el viaje trip-b.'};
 assert.equal((await c.fetchBusInfoResult('trip-a',undefined,'345')).status,'error');
});

test('restoring detached scheduled fallback cannot revive an expired occupancy observation',()=>{
 const {c,advance}=setup();const line={dataset:{tripId:'trip-a'}},occupancy={className:'ocupacion null'};
 const card={isConnected:true,querySelector:s=>s==='.linea'?line:occupancy};
 const first=c.selectedCardVehicle(null,'trip-a',rt,now,now).record;
 c.setCardVehicleSnapshot(card,first);assert.equal(occupancy.className,'ocupacion many');
 advance(91000);c.restoreVehicleOnObservedFallback(card);
 assert.equal(occupancy.className,'ocupacion null');assert.equal(line.dataset.vehicleId,undefined);
});
