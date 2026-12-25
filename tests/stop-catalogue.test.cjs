const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const read = f=>fs.readFileSync(__dirname+'/../js/'+f,'utf8');
const stop = (code,nombre,x,y,municipio) => ({parada:{numero:code,nombre,municipio},ubicacion:{x,y},lineas:{ordinarias:['M7']}});
const tudela=stop('471182','TUDELA DE DUERO PZA ESPAÑA',-4.5793,41.5839,'Tudela de Duero');
const urban=stop('813','Plaza España Bola del Mundo',-4.7253,41.6488);
const context=vm.createContext({calculateDistance:(a,b)=>Math.hypot(a.x-b.x,a.y-b.y)});
const script=read('buscador.js');vm.runInContext(script.slice(script.indexOf('const STOP_SEARCH_IGNORABLE_WORDS'),script.indexOf('async function searchByStopNumber')),context);
vm.runInContext(script.slice(script.indexOf('function stopDisplayName'),script.indexOf('function setSelectedStop')),context);
const codes = rows => Array.from(rows,x=>x.parada.numero);
test('expanded common abbreviations return Plaza España Tudela and retain exact code priority',()=>{
    assert.deepEqual(codes(context.searchStopCatalogue([urban,tudela],'Plaza de España')) ,['813','471182']);
    assert.deepEqual(codes(context.searchStopCatalogue([urban,tudela],'Tudela de Duero Plaza de España')) ,['471182']);
    assert.deepEqual(codes(context.searchStopCatalogue([urban,tudela],'471182')) ,['471182']);
    assert.deepEqual(codes(context.searchStopCatalogue([stop('4711820','Other',0,0),tudela],'471182')) ,['471182','4711820']);
    assert.deepEqual(codes(context.searchStopCatalogue([urban,tudela],'PZA. ESPAÑA',{x:-4.58,y:41.58})) ,['471182','813']);
    assert.deepEqual(codes(context.searchStopCatalogue([urban,tudela],'Plaza España',{x:-4.72,y:41.65})) ,['813','471182']);
});
test('optional authoritative municipality aids search without guessing',()=>{
    const s=stop('1','Calle Mayor',0,0,'Tudela de Duero');
    assert.deepEqual(codes(context.searchStopCatalogue([s,urban],'Calle Mayor Tudela')) ,['1']);
    assert.deepEqual(codes(context.searchStopCatalogue([urban],'Tudela')),[]);
});
test('cached catalogue is immediate and one coalesced revalidate, failure retains stale list',async()=>{
    let now=Date.now(),calls=0,resolveFetch; const cached={data:[urban],timestamp:new Date(now-20*60*1000).toISOString()};
    const c=vm.createContext({Date:class extends Date {static now(){return now}},localStorage:{getItem:k=>JSON.stringify(cached),setItem:()=>{}},rememberDiscoveryRoutes:()=>{},console:{error:()=>{}},document:{addEventListener:()=>{},dispatchEvent:()=>{}},CustomEvent:function(){},window:{addEventListener:()=>{},cacheManager:{set:()=>{}}},apiEndPoint:'https://primary.test',boundedFetch:()=>{calls++;return new Promise(r=>resolveFetch=r)}});
    const a=read('api.js');vm.runInContext('let busStops=[];\n'+a.slice(a.indexOf('const DISCOVERY_CACHE_VERSION'),a.indexOf('// Función para guardar un JSON con todas las paradas GBFS')),c);
    assert.deepEqual(codes(await c.loadBusStops()),['813']);
    assert.deepEqual(codes(await c.loadBusStops()),['813']); assert.equal(calls,1);
    resolveFetch({ok:true,json:async()=>[urban,tudela]});await vm.runInContext('discoveryPending',c);
    assert.deepEqual(codes(await c.loadBusStops()),['813','471182']); assert.equal(calls,1);
    now+=16*60*1000;assert.deepEqual(codes(await c.loadBusStops()),['813','471182']);assert.equal(calls,2);
    resolveFetch({ok:false,status:503});await vm.runInContext('discoveryPending',c);
    assert.deepEqual(codes(await c.loadBusStops()),['813','471182']);assert.equal(calls,2);
});

test('municipality label suffix is authoritative, never duplicates or guesses',()=>{
    assert.equal(context.stopDisplayName(tudela),'PZA ESPAÑA (Tudela de Duero)');
    assert.equal(context.stopDisplayName(urban),'Plaza España Bola del Mundo');
    assert.equal(context.stopDisplayName(stop('1','Plaza de España',0,0,'Tudela de Duero')),'Plaza de España (Tudela de Duero)');
    assert.equal(context.stopDisplayName(stop('1','Plaza Tudela de Duero (Tudela de Duero)',0,0,'Tudela de Duero')),'Plaza Tudela de Duero (Tudela de Duero)');
    assert.equal(context.stopDisplayName(stop('1','Dirección Tudela de Duero',0,0,'Tudela de Duero')),'Dirección Tudela de Duero');
    assert.equal(context.stopDisplayName(stop('1','Plaza España',0,0,'Valladolid')),'Plaza España');
});

test('fresh-looking pre-version cache survives initial primary outage and forces primary-only refresh until success',async()=>{
    let now=Date.now(),calls=[],resolveFetch;
    let stored=JSON.stringify({data:[urban],timestamp:new Date(now).toISOString(),type:'busStops'});
    const original=stored;
    const c=vm.createContext({Date:class extends Date{static now(){return now}},localStorage:{getItem:()=>stored,setItem:(key,value)=>{stored=value}},rememberDiscoveryRoutes:()=>{},console:{error:()=>{}},document:{addEventListener:()=>{},dispatchEvent:()=>{}},CustomEvent:function(){},window:{addEventListener:()=>{}},apiEndPoint:'https://primary.test',boundedFetch:(...args)=>{calls.push(args);return new Promise(r=>resolveFetch=r)}});
    const a=read('api.js');vm.runInContext('let busStops=[];\n'+a.slice(a.indexOf('const DISCOVERY_CACHE_VERSION'),a.indexOf('// Función para guardar un JSON con todas las paradas GBFS')),c);
    assert.deepEqual(codes(await c.loadBusStops()),['813']);
    assert.deepEqual(codes(await c.loadBusStops()),['813']);assert.equal(calls.length,1);assert.equal(calls[0][0],'https://primary.test/v2/paradas/');assert.equal(calls[0][3].cache,'no-cache');
    resolveFetch({ok:false,status:503});await vm.runInContext('discoveryPending',c);
    assert.equal(stored,original);assert.deepEqual(codes(await c.loadBusStops()),['813']);assert.equal(calls.length,1);
    now+=61000;
    assert.deepEqual(codes(await c.loadBusStops()),['813']);assert.equal(calls.length,2);
    resolveFetch({ok:true,json:async()=>[urban,tudela]});await vm.runInContext('discoveryPending',c);
    assert.deepEqual(codes(await c.loadBusStops()),['813','471182']);assert.equal(JSON.parse(stored).version,'20261225-metro');
    assert.equal(Date.parse(JSON.parse(stored).timestamp),now);assert.equal(calls.length,2);
});

test('known position is ignored after clock reversal or expiry',()=>{
    let now=100000;
    const c=vm.createContext({Date:{now:()=>now}});
    vm.runInContext('let lastKnownLocation={x:-4.7,y:41.6};let lastLocationTime=100000;\n'+script.slice(script.indexOf('function getFreshKnownLocation'),script.indexOf('function getUserLocation')),c);
    assert.equal(c.getFreshKnownLocation().x,-4.7); now=99999; assert.equal(c.getFreshKnownLocation(),null);
    now=130000; assert.equal(c.getFreshKnownLocation(),null);
});

test('only primary catalogue opts into HTTP revalidation, bounded fetch preserves ordinary defaults',async()=>{
 const api=read('api.js');let calls=[];
 const c=vm.createContext({AbortController,setTimeout,clearTimeout,fetch:async(url,options)=>{calls.push({url,options});return {ok:true,status:200,json:async()=>[]}}});
 vm.runInContext(api.slice(api.indexOf('async function boundedFetch('),api.indexOf('// Function to handle API calls')),c);
 await (await c.boundedFetch('https://primary.test/v2/paradas/',undefined,4500,{cache:'no-cache'})).json();
 await (await c.boundedFetch('https://primary.test/v2/parada/634')).json();
 assert.equal(calls[0].options.cache,'no-cache');assert.equal(calls[1].options.cache,undefined);
});
