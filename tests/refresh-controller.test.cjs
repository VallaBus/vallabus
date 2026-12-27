const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const source = fs.readFileSync(__dirname + '/../js/api.js', 'utf8');
const section = (a,b) => source.slice(source.indexOf(a), source.indexOf(b, source.indexOf(a)));
function setup() {
    const storage = {busLines:'[]', fixedStops:'[]'};
    const calls = [];
    const context = vm.createContext({
        AbortController, setTimeout, clearTimeout, console, Date,
        document:{visibilityState:'visible'},
        localStorage:{getItem:k => storage[k]},
        favoriteElementId:l => l.stopNumber + '-' + l.lineNumber,
        runBusRefresh:(snapshot, generation, controller) => new Promise(resolve => calls.push({snapshot,generation,controller,resolve}))
    });
    vm.runInContext(section('const refreshState =', 'async function runBusRefresh('), context);
    return {context, storage, calls};
}
test('joins actual work; changed snapshot aborts old generation; finally does not clear new work', async () => {
    const {context:c,storage,calls} = setup();
    storage.busLines = JSON.stringify([{stopNumber:'1',lineNumber:'2'}]);
    const a = c.updateBusList(), joined = c.updateBusList(true);
    assert.equal(a, joined);
    storage.busLines = JSON.stringify([{stopNumber:'1',lineNumber:'3'}]);
    const b = c.updateBusList();
    assert.equal(calls[0].controller.signal.aborted, true);
    calls[0].resolve(); await a;
    assert.equal(c.updateBusList(), b);
    calls[1].resolve(); await b;
    const d = c.updateBusList(); calls[2].resolve(); await d;
});
test('hidden cancels and cannot join aborted work; duplicate favorites are reconciled', async () => {
    const {context:c,storage,calls} = setup();
    const line = {stopNumber:'1',lineNumber:'2'};
    storage.busLines = JSON.stringify([line,line]);
    const a = c.updateBusList();
    assert.equal(calls[0].snapshot.lines.length, 1);
    c.cancelBusRefresh(); c.document.visibilityState = 'hidden';
    await c.updateBusList(); assert.equal(calls.length, 1);
    c.document.visibilityState = 'visible';
    const b = c.updateBusList();
    assert.notEqual(a,b); calls[0].resolve(); calls[1].resolve(); await Promise.all([a,b]);
});
test('deadline settles a hung body and aborts its signal', async () => {
    const {context:c} = setup(); let signal;
    await assert.rejects(c.withDeadline(s => {signal=s; return new Promise(() => {});}, null, 15));
    assert.equal(signal.aborted, true);
});
test('parent abort cancels immediately and next operation has a fresh signal', async () => {
    const {context:c} = setup(); const parent = new AbortController();
    const pending = c.withDeadline(() => new Promise(() => {}), parent.signal, 1000);
    parent.abort(); await assert.rejects(pending);
    assert.equal(await c.withDeadline(() => 42, new AbortController().signal, 1000), 42);
});
test('listeners belong to the card and survive cleanup of another card', () => {
    const c = vm.createContext({AbortController, WeakMap});
    vm.runInContext('const cardListeners = new WeakMap();' + section('function removeExistingEventListeners(', '/**') , c);
    const a={}, b={}, ownerA=new AbortController(), ownerB=new AbortController();
    vm.runInContext('globalThis.store = cardListeners',c);
    c.store.set(a,ownerA); c.store.set(b,ownerB);
    c.removeExistingEventListeners(a);
    assert.equal(ownerA.signal.aborted,true); assert.equal(ownerB.signal.aborted,false);
    c.removeExistingEventListeners(b); assert.equal(ownerB.signal.aborted,true);
});
test('short resume recalculates absolute ETA; expired RT uses only future schedule', () => {
    const classes = new Set(['realtime']);
    const nodes = {'.tiempo':{}, '.horaLlegada':{}, '.diferencia':{}, '.ocupacion':{removeAttribute() {}}, '.linea':{dataset:{tripId:'x'}}};
    const card = {dataset:{lineNumber:'2'}, classList:{add:(...v)=>v.forEach(x=>classes.add(x)),
        remove:(...v)=>v.forEach(x=>classes.delete(x))}, querySelector:k=>nodes[k],
        removeAttribute() {}};
    const receipts = new WeakMap();
    const c = vm.createContext({Date, clearTimeout(){}, observedCards:new WeakMap(), refreshState:{receipts}, removeExistingEventListeners() {},
        clearCardVehicleSnapshot() {}, restoreExpiredCardActions() {}, renderBusDataUnavailable:card=>receipts.delete(card)});
    vm.runInContext(section('function arrivalReceiptRemaining(', '// El diálogo de avisos'),c);
    const now=Date.now();
    receipts.set(card,{realtime:true,received:now-30000,arrival:now+120000,scheduled:now+180000});
    c.markArrivalFreshness(card);
    assert.equal(classes.has('realtime'),true);
    assert.match(nodes['.tiempo'].innerHTML,/min/);
    receipts.get(card).received=now-180000;
    c.markArrivalFreshness(card);
    assert.equal(classes.has('realtime'),false); assert.equal(classes.has('programado'),true);
    assert.equal(nodes['.linea'].dataset.tripId,undefined);
    receipts.set(card,{realtime:true,received:now-180000,arrival:now+120000,scheduled:now-1000});
    c.markArrivalFreshness(card); assert.equal(receipts.has(card),false);
    c.markArrivalFreshness(card); assert.equal(receipts.has(card),false);
});
test('repeated listener binding yields one map action after another card is removed', () => {
    let opens=0;
    const c=vm.createContext({AbortController, WeakMap, setTimeout:()=>0,
        openTripMap:()=>opens++, hasDisplayedObservation:()=>false, scrollToElement() {}});
    vm.runInContext('const cardListeners = new WeakMap();' +
        section('function removeExistingEventListeners(', '/**') +
        section('function addEventListeners(', '/**\n * Combina los datos'),c);
    function card() {
        const el=new EventTarget();
        el.isConnected=true;
        el.querySelector=()=>null;
        el.firstElementChild={getAttribute:k=>k==='data-trip-id'?'123':null};
        el.classList={add() {},remove() {},contains() {return false;}};
        return el;
    }
    const a=card(), b=card();
    const data={parada:[{parada:'P'}],lineas:[]};
    for(let i=0;i<5;i++){c.addEventListeners(a,data,'2','1'); c.addEventListeners(b,data,'3','1');}
    c.removeExistingEventListeners(a);
    b.dispatchEvent(new Event('click')); assert.equal(opens,1);
    a.dispatchEvent(new Event('click')); assert.equal(opens,1);
});
test('network timeout covers response body and parent cancellation', async () => {
    const c=vm.createContext({AbortController, setTimeout:(fn)=>setTimeout(fn,15), clearTimeout,
        fetch:async (_, {signal})=>({ok:true,status:200,json:()=>new Promise((_,reject)=>
            signal.addEventListener('abort',()=>reject(Error('body aborted')), {once:true}))})});
    vm.runInContext(section('async function boundedFetch(', '// Function to handle API calls'),c);
    const response=await c.boundedFetch('/local');
    await assert.rejects(response.json(), /body aborted/);
    const parent=new AbortController();
    const second=await c.boundedFetch('/local',parent.signal);
    const body=second.json(); parent.abort();
    await assert.rejects(body,/body aborted/);
});
test('timer restart clears alignment and interval; hidden ticks stay silent', () => {
    const utils=fs.readFileSync(__dirname+'/../js/utils.js','utf8');
    const a=utils.indexOf('function pausarIntervalo('), b=utils.indexOf('function displayGlobalAlertsBanner',a);
    let id=0, calls=0;
    const timeouts=new Map(), intervals=new Map();
    const c=vm.createContext({document:{visibilityState:'visible'}, Date,
        setTimeout:fn=>{timeouts.set(++id,fn);return id;}, clearTimeout:i=>timeouts.delete(i),
        setInterval:fn=>{intervals.set(++id,fn);return id;}, clearInterval:i=>intervals.delete(i)});
    vm.runInContext('let intervalId, alignmentTimeout, refreshPaused=false;' + utils.slice(a,b),c);
    c.iniciarIntervalo(()=>calls++); c.iniciarIntervalo(()=>calls++);
    assert.equal(timeouts.size,1);
    [...timeouts.values()][0](); assert.equal(calls,1); assert.equal(intervals.size,1);
    c.document.visibilityState='hidden'; [...intervals.values()][0](); assert.equal(calls,1);
    c.pausarIntervalo(); assert.equal(intervals.size,0);
    c.iniciarIntervalo(()=>calls++); assert.equal(intervals.size,0);
});
test('a missing arrival defers date probes until the primary queue is finished', async () => {
    class Noon extends Date { constructor(...args) { super(...(args.length ? args : ['2026-12-25T12:00:00'])); } }
    let probes=0, notified=0;
    const c=vm.createContext({Date:Noon, getYesterdayDate:()=>'', fetchScheduledBuses:()=>{probes++;}});
    vm.runInContext(section('async function elegirBusMasCercano(', '/**'),c);
    const result=await c.elegirBusMasCercano({},'1','2',null,null,undefined,()=>notified++,true);
    assert.equal(result.pendingFuture,true); assert.equal(probes,0); assert.equal(notified,1);
});
test('delayed rendering uses the original receipt deadline', () => {
    class Clock extends Date { static now() { return 1000000; } }
    const c=vm.createContext({Date:Clock});
    vm.runInContext(section('function arrivalReceiptRemaining(', 'function markArrivalFreshness('),c);
    assert.equal(c.arrivalReceiptRemaining(915000,1200000),5000);
    assert.equal(c.arrivalReceiptRemaining(900000,1200000),0);
    assert.equal(c.arrivalReceiptRemaining(990000,1003000),3000);
    assert.equal(c.arrivalReceiptRemaining(NaN,1200000),0);
});
test('status allows a slow response without an early fallback', async () => {
    let timer, delay, finish, calls=0, elapsed=0;
    const c=vm.createContext({AbortController, console,
        setTimeout:(fn,ms)=>{timer=fn;delay=ms;return 1;},clearTimeout:()=>{},
        fetch:(_, {signal})=>{calls++;return new Promise((resolve,reject)=>{
            finish=()=>resolve({ok:true,status:200,json:async()=>({ok:true})});
            signal.addEventListener('abort',()=>reject(Error('aborted')));
        });}, apiEndPoint:'primary',fallbackApiEndPoint:'fallback',canUseFallback:()=>true});
    vm.runInContext(section('async function boundedFetch(', 'let busStops ='),c);
    const pending=c.fetchApiStatus();
    assert.equal(delay,20000);
    const advance=ms=>{elapsed+=ms;if(elapsed>=delay) timer();};
    advance(4500);
    advance(12000);
    assert.equal(calls,1);
    finish();
    assert.equal((await pending).ok,true);
    assert.equal(calls,1);
    assert.equal(typeof timer,'function');
});
test('future card retains only a still-future programmed service on a different day', () => {
    const {context:c}=setup(), card={};
    const now=Date.parse('2026-12-25T21:54:00');
    const arrival=Date.parse('2026-12-28T08:11:00');
    c.record={card,arrival,realtime:false};
    vm.runInContext('refreshState.receipts.set(record.card,record)',c);
    assert.equal(c.hasValidFutureSchedule(card,now),true);
    c.record.realtime=true;
    assert.equal(c.hasValidFutureSchedule(card,now),false);
    c.record.realtime=false;c.record.arrival=now+1000;
    assert.equal(c.hasValidFutureSchedule(card,now),false);
    c.record.arrival=now-1000;
    assert.equal(c.hasValidFutureSchedule(card,now),false);
});
test('favorite stop heading uses exact loaded municipality and leaves other IDs/raw fallback alone', () => {
    const c=vm.createContext({busStops:[{parada:{numero:'470081',nombre:'BOECILLO MARQ. GAMAZO Y CALVO',municipio:'Boecillo'}},{parada:{numero:'634',nombre:'C/ CIGÜEÑA',municipio:'Valladolid'}}], stopDisplayName:row=>row.parada.municipio==='Boecillo'?'MARQ. GAMAZO Y CALVO (Boecillo)':row.parada.nombre});
    vm.runInContext(section('function favoriteStopDisplayName(', '// Función para obtener el nombre de la parada del JSON'),c);
    assert.equal(c.favoriteStopDisplayName('470081','BOECILLO MARQ. GAMAZO Y CALVO'),'MARQ. GAMAZO Y CALVO (Boecillo)');
    assert.equal(c.favoriteStopDisplayName('634','C/ CIGÜEÑA'),'C/ CIGÜEÑA');
    assert.equal(c.favoriteStopDisplayName('another','Nombre antiguo'),'Nombre antiguo');
});

test('known future panel uses already selected exact dated route, with no duplicate trips or expired real time', () => {
    const c=vm.createContext({Date,arrivalReceiptRemaining:(r,a,n)=>Math.max(0,Math.min(r+90000,a)-n),
        selectRouteRows:(data,code,id)=>data.lineas.filter(r=>r.lineaId===id)});
    vm.runInContext(section('function combineBusData(', '/**'),c);
    vm.runInContext(section('function busIdentity(', '// Distinguish an authoritative'),c);
    vm.runInContext(section('function nextRowRealtimeRemaining(', 'function clearNextPanelLiveness('),c);
    vm.runInContext(section('function knownNextBuses(', '/**'),c);
    const now=Date.parse('2026-12-25T23:50:00+01:00');
    const scheduled=(trip_id,fechaHoraLlegada,destino='VALLADOLID')=>({trip_id,fechaHoraLlegada,destino});
    const route={linea:'M28',lineaId:'exact',horarios:[
        scheduled('first','2026-12-26T08:50:00+01:00'),
        scheduled('second','2026-12-26T09:50:00+01:00'),
        scheduled('third','2026-12-26T10:50:00+01:00')],realtime:[]};
    const selected={trip_id:'first',route,scheduled:{fechaHoraLlegada:route.horarios[0].fechaHoraLlegada}};
    let rows=c.knownNextBuses(selected,{},'M28',2,'exact',now,null,now);
    assert.deepEqual(JSON.parse(JSON.stringify(rows.map(r=>r.scheduled.tripId))),['second','third']);
    assert.equal(c.knownNextBuses(selected,{},'M28',2,'other',now,null,now).length,0);
    const realtimeRow={scheduled:{tripId:'second',fechaHoraLlegada:'2026-12-26T09:50:00+01:00'},
        realTime:{tripId:'second',fechaHoraLlegada:'2026-12-26T09:55:00+01:00'}};
    rows=c.knownNextBuses(selected,{second:realtimeRow},'M28',2,'exact',now-91000,null,now);
    assert.equal(rows.length,2);
    assert.equal(rows[0].realTime,null);
    assert.equal(rows[0].scheduled.tripId,'second');
});

test('next RT row expires at original/browser or source receipt plus 90s, or its own ETA, whichever comes first', () => {
    const c=vm.createContext({Date,arrivalReceiptRemaining:(r,a,n)=>Math.max(0,Math.min(r+90000,a)-n)});
    vm.runInContext(section('function nextRowRealtimeRemaining(', 'function clearNextPanelLiveness('),c);
    const now=Date.parse('2026-12-25T23:50:00Z');
    const rt={fechaHoraLlegada:new Date(now+120000).toISOString()};
    assert.equal(c.nextRowRealtimeRemaining(now-89000,rt,now),1000);
    assert.equal(c.nextRowRealtimeRemaining(now-91000,rt,now),0);
    assert.equal(c.nextRowRealtimeRemaining(now, {...rt,receivedAt:new Date(now-91000).toISOString()},now),0);
    assert.equal(c.nextRowRealtimeRemaining(now,{fechaHoraLlegada:new Date(now+3000).toISOString()},now),3000);
    assert.equal(c.nextRowRealtimeRemaining(now,{...rt,receivedAt:'bad'},now),0);
});

test('next panel rejects missing/mismatched IDs and only falls back to an exact scheduled trip', () => {
    const c=vm.createContext({Date,arrivalReceiptRemaining:(r,a,n)=>Math.max(0,Math.min(r+90000,a)-n)});
    vm.runInContext(section('function busIdentity(', '// Distinguish an authoritative'),c);
    vm.runInContext(section('function nextRowRealtimeRemaining(', 'function clearNextPanelLiveness('),c);
    vm.runInContext(section('function knownNextBuses(', '/**'),c);
    const now=Date.parse('2026-12-25T13:00:00Z');
    const scheduled={tripId:'valid',fechaHoraLlegada:new Date(now+600000).toISOString()};
    const live=tripId=>({tripId,fechaHoraLlegada:new Date(now+660000).toISOString()});
    const rows=c.knownNextBuses({trip_id:'first',scheduled:{fechaHoraLlegada:new Date(now+10000).toISOString()}},
        {undefined:{realTime:live('undefined')},null:{realTime:live(null)},wrong:{realTime:live('another')},
        valid:{scheduled,realTime:live('another')},live:{scheduled:{...scheduled,tripId:'different'},realTime:live('live')}},
        'M28',10,'route',now,null,now);
    assert.equal(rows.length,2);
    assert.equal(rows[0].scheduled.tripId,'valid');
    assert.equal(rows[0].realTime,null);
    assert.equal(rows[1].scheduled,null);
    assert.equal(rows[1].realTime.tripId,'live');
});

test('Madrid midnight validates current service date before tomorrow and keeps 24+ candidates separate', async () => {
    class Clock extends Date {
        constructor(...args) { super(...(args.length?args:['2026-12-25T23:01:00Z'])); }
    }
    const schedules=(...horarios)=>({lineas:[{linea:'A',lineaId:'route',horarios,realtime:[]}]});
    const row=(trip_id,llegada,fechaHoraLlegada)=>({trip_id,llegada,fechaHoraLlegada,destino:'TEST'});
    const old=row('old','23:00:00','2026-12-25T23:00:00+01:00');
    const today=row('same','07:00:00','2026-12-26T07:00:00+01:00');
    const overnight=row('same','24:10:00','2026-12-26T00:10:00+01:00');
    const earlier=row('same','00:05:00','2026-12-26T00:05:00+01:00');
    const tomorrow=row('next','07:00:00','2026-12-27T07:00:00+01:00');
    const run=async (primary, byDate, options={})=>{
        const calls=[];
        const c=vm.createContext({Date:Clock,selectRouteRows:(d,code,id)=>d.lineas.filter(r=>r.lineaId===id),
            fetchScheduledBuses:async (stop,code,date,route,signal)=>{calls.push(date);if(options.abortAt===date) options.controller.abort();return byDate[date];}});
        vm.runInContext(section('function combineBusData(', '/**'),c);
        vm.runInContext(section('async function elegirBusMasCercano(', '/**'),c);
        const buses=c.combineBusData(schedules(...primary),'A','route').A;
        let result,error;
        try {result=await c.elegirBusMasCercano(buses,'1','A','route','route',options.controller?.signal);}
        catch(e){error=e.message;}
        return {result,error,calls};
    };
    let x=await run([today],{20261225:schedules()});
    assert.equal(x.result.scheduled.fechaHoraLlegada,today.fechaHoraLlegada);
    assert.deepEqual(x.calls,['20261225']); // no explicit today when undated current cohort proven
    x=await run([old],{20261225:schedules(),20261226:schedules(today)});
    assert.equal(x.result.scheduled.fechaHoraLlegada,today.fechaHoraLlegada);
    assert.deepEqual(x.calls,['20261225','20261226']);
    x=await run([today],{20261225:schedules(overnight)});
    assert.equal(x.result.scheduled.fechaHoraLlegada,overnight.fechaHoraLlegada);
    assert.equal(x.result.route.horarios[0].llegada,'24:10:00');
    x=await run([old],{20261225:schedules(overnight),20261226:schedules(earlier)});
    assert.equal(x.result.scheduled.fechaHoraLlegada,earlier.fechaHoraLlegada);
    assert.deepEqual(x.calls,['20261225','20261226']);
    x=await run([today],{20261225:null});
    assert.equal(x.result.scheduled.fechaHoraLlegada,today.fechaHoraLlegada);
    x=await run([old],{20261225:schedules(),20261226:null,20261227:schedules(tomorrow)});
    assert.match(x.error,/unavailable/);assert.deepEqual(x.calls,['20261225','20261226']);
    // A cached/wrong-date or malformed response cannot authorize skipping a day.
    x=await run([old],{20261225:schedules(),20261226:schedules(old),20261227:schedules(tomorrow)});
    assert.match(x.error,/unavailable/);assert.deepEqual(x.calls,['20261225','20261226']);
    x=await run([old],{20261225:schedules(),20261226:{...schedules(),parada:[{datosFecha:'20261225'}]},20261227:schedules(tomorrow)});
    assert.match(x.error,/unavailable/);assert.deepEqual(x.calls,['20261225','20261226']);
    x=await run([old],{20261225:schedules(),20261226:schedules(),20261227:schedules(today)});
    assert.match(x.error,/unavailable/);assert.deepEqual(x.calls,['20261225','20261226','20261227']);
    x=await run([old],{20261225:schedules(),20261226:schedules(),20261227:schedules(tomorrow)});
    assert.equal(x.result.scheduled.fechaHoraLlegada,tomorrow.fechaHoraLlegada);
    assert.deepEqual(x.calls,['20261225','20261226','20261227']);
    const controller=new AbortController();
    x=await run([old],{20261225:schedules(),20261226:schedules(today)},{controller,abortAt:'20261226'});
    assert.match(x.error,/Cancelled/);assert.deepEqual(x.calls,['20261225','20261226']);
});

test('a verified next-day programmed receipt stays visible during midnight rollover revalidation', () => {
    const {context:c}=setup(), card={};
    const now=Date.parse('2026-12-26T00:01:00+01:00');
    c.record={card,realtime:false,received:Date.parse('2026-12-25T23:59:00+01:00'),arrival:Date.parse('2026-12-26T07:12:00+01:00')};
    vm.runInContext('refreshState.receipts.set(record.card,record)',c);
    assert.equal(c.hasValidFutureSchedule(card,now),true);
    c.record.received=now;
    assert.equal(c.hasValidFutureSchedule(card,now),false);
});

test('explicit independent map uses ordinary card scroll once; detached/aborted and automatic transition do not scroll',()=>{
 let opens=0;const scrolled=[];
 const c=vm.createContext({AbortController,WeakMap,setTimeout:()=>0,hasDisplayedObservation:()=>true,
    openObservedRouteMap:()=>{opens++;return true},scrollToElement:el=>scrolled.push(el)});
 vm.runInContext('const cardListeners = new WeakMap();'+section('function removeExistingEventListeners(', '/**')+section('function addEventListeners(', '/**\n * Combina los datos'),c);
 const card=new EventTarget();card.isConnected=true;card.querySelector=()=>null;
 c.addEventListeners(card,{},'L01','470166','route');card.dispatchEvent(new Event('click'));assert.equal(opens,1);assert.deepEqual(scrolled,[card]);
 card.isConnected=false;card.dispatchEvent(new Event('click'));assert.equal(opens,1);assert.equal(scrolled.length,1);
 card.isConnected=true;c.removeExistingEventListeners(card);card.dispatchEvent(new Event('click'));assert.equal(opens,1);
 c.addEventListeners(card,{},'L01','470166','route');card.dispatchEvent(new Event('click'));assert.equal(opens,2);assert.equal(scrolled.length,2);
 const auto=section('function applyObservedPayload(', 'function queueObservedArrival(');assert.match(auto,/openObservedRouteMap\(card,\{replaceHistory:true\}\)/);assert.doesNotMatch(auto,/scrollToElement/);
});

test('schedule scope metadata is retained only for undated primary selection, never an explicit dated fallback',()=>{
 const c=vm.createContext({selectRouteRows:d=>d.lineas});
 vm.runInContext(section('function combineBusData(', '// Combina los datos programados'),c);
 const row={trip_id:'same',stop_sequence:7,llegada:'14:14:00',fechaHoraLlegada:'2026-12-26T14:14:00+01:00',destino:'VALLADOLID',shapeId:'shape',stopId:'opaque'};
 const route={linea:'L01',horarios:[{...row,shapeId:'first',stop_sequence:2},row]};
 const current=c.combineBusData({lineas:[route]},'L01','route',true).L01.same.scheduled;
 assert.equal(current.shapeId,'shape');assert.equal(current.stopId,'opaque');assert.equal(current.stopSequence,7);
 const dated=c.combineBusData({lineas:[route]},'L01','route',false).L01.same.scheduled;
 assert.equal(dated.shapeId,undefined);assert.equal(dated.stopSequence,undefined);
});

test('opted elapsed service cohorts preserve calendar proof and retain previous-day upcoming rows without extra queries',async()=>{
 const routeSource=fs.readFileSync(__dirname+'/../js/route-metadata.js','utf8');
 class Clock extends Date{constructor(...a){super(...(a.length?a:['2027-03-27T23:09:59Z']));}static now(){return Date.parse('2027-03-27T23:09:59Z');}}
 const row=(trip_id,serviceDate,llegada,fechaHoraLlegada)=>({trip_id,serviceDate,llegada,fechaHoraLlegada,destino:'TEST'});
 const first=row('first','20270328','01:10:00','2027-03-28T00:10:00+01:00');
 const later=row('later','20270328','09:00:00','2027-03-28T09:00:00+02:00');
 const previous=row('previous','20270327','25:50:00','2027-03-28T01:50:00+01:00');
 const previousLater=row('previous2','20270327','27:00:00','2027-03-28T04:00:00+02:00');
 const schedules=(date,...horarios)=>({parada:[{datosFecha:date}],lineas:[{linea:'QA',lineaId:'route',horarios,realtime:[]}]});
 const calls=[],c=vm.createContext({Date:Clock,fetchScheduledBuses:async(s,l,d)=>{calls.push(d);return schedules('20270327',previous,previousLater);},busIdentity:id=>id,nextRowRealtimeRemaining:()=>0});
 vm.runInContext(routeSource,c);
 vm.runInContext(section('function combineBusData(', '// Combina los datos programados')+section('async function elegirBusMasCercano(', '/**\n * Obtiene los buses siguientes')+'\n'+section('function knownNextBuses(', '/**\n * Elimina una línea'),c);
 const primary=c.combineBusData(schedules('20270328',first,later),'QA','route',true).QA;
 assert.equal(primary.first.scheduled.serviceDate,'20270328');
 const selected=await c.elegirBusMasCercano(primary,'stop','QA','route','route');
 assert.equal(selected.trip_id,'first');
 assert.deepEqual(calls,['20270327']);
 const next=await c.getNextBuses(selected,primary,'stop','QA',2,'route','route');
 assert.deepEqual(Array.from(next,b=>b.scheduled.tripId),['previous','previous2']);
 assert.deepEqual(calls,['20270327']);
});

test('explicit reused trip IDs retain earliest future static row without RT or map scope; wrong dated next cannot blend',async()=>{
 const source=fs.readFileSync(__dirname+'/../js/route-metadata.js','utf8');
 class Clock extends Date{constructor(...a){super(...(a.length?a:['2027-03-27T23:09:59Z']));}static now(){return Date.parse('2027-03-27T23:09:59Z');}}
 const row=(trip_id,serviceDate,llegada,fechaHoraLlegada)=>({trip_id,serviceDate,llegada,fechaHoraLlegada,destino:'TEST',shapeId:'shape',stopId:'opaque',stop_sequence:2});
 const first=row('first','20270328','01:10:00','2027-03-28T00:10:00+01:00');
 const earlier=row('reuse','20270327','25:50:00','2027-03-28T01:50:00+01:00');
 const later=row('reuse','20270328','04:00:00','2027-03-28T04:00:00+02:00');
 const wrong=row('wrong','20270329','09:00:00','2027-03-29T09:00:00+02:00');
 const schedules=(date,...horarios)=>({parada:[{datosFecha:date}],lineas:[{linea:'QA',lineaId:'route',horarios,realtime:[{trip_id:'reuse',fechaHoraLlegada:later.fechaHoraLlegada}]}]});
 const c=vm.createContext({Date:Clock,fetchScheduledBuses:async()=>schedules('20270329',wrong),busIdentity:id=>id,nextRowRealtimeRemaining:()=>1});
 vm.runInContext(source,c);
 vm.runInContext(section('function combineBusData(', '// Combina los datos programados')+section('function knownNextBuses(', '/**\n * Elimina una línea'),c);
 for(const rows of [[earlier,later],[later,earlier]]){
  const bus=c.combineBusData(schedules('20270328',...rows),'QA','route',true).QA.reuse;
  assert.equal(bus.scheduled.fechaHoraLlegada,earlier.fechaHoraLlegada);
  assert.equal(bus.scheduled.shapeId,undefined);assert.equal(bus.realTime,null);
 }
 const malformed={...later,serviceDate:'20270230'};
 const bad=c.combineBusData(schedules('20270328',malformed),'QA','route',true).QA;
 assert.equal(bad.reuse,undefined);
 const primary=c.combineBusData(schedules('20270328',first,later),'QA','route',true).QA;
 const previous=c.combineBusData(schedules('20270327',earlier),'QA','route').QA;
 const selected={...primary.first,trip_id:'first',elapsedOvernightRows:previous};
 let result=c.knownNextBuses(selected,primary,'QA',2,'route',Clock.now(),null,Clock.now());
 assert.equal(result.length,1);assert.equal(result[0].scheduled.fechaHoraLlegada,earlier.fechaHoraLlegada);assert.equal(result[0].realTime,null);
 result=await c.getNextBuses(selected,primary,'stop','QA',2,'route','route');
 assert.equal(result.length,1);assert.equal(result[0].scheduled.tripId,'reuse');
});
