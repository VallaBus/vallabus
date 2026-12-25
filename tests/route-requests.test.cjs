const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const source = fs.readFileSync(__dirname + '/../js/api.js', 'utf8');
function section(start, end) {
    return source.slice(source.indexOf(start), source.indexOf(end, source.indexOf(start)));
}
function setup(respond) {
    const calls = [], cache = new Map();
    const context = vm.createContext({
        console: {error() {}, warn() {}, log() {}},
        window: {cacheManager: {get: key => cache.get(key), set: (key, value) => cache.set(key, value)}},
        fetch: async url => { calls.push(url); return respond(url); }
    });
    vm.runInContext(fs.readFileSync(__dirname + '/../js/route-metadata.js', 'utf8'), context);
    vm.runInContext("const apiEndPoint='primary', fallbackApiEndPoint='fallback';" +
        section('function canUseFallback(', 'async function fetchApiStatus(') +
        section('async function fetchScheduledBuses(', '/**'), context);
    return {context, calls, cache};
}
const response = lineas => ({ok:true, status:200, json:async () => ({lineas})});
const a = 'EXT:agency:abc-def', b = 'EXT:other:abc-def';
test('code first, exact ID wins over alias and other IDs, date and cache separated', async () => {
    const rows = [{linea:'M13',lineaId:b}, {linea:'other',codigoPublico:'M13',lineaId:a}];
    const {context,calls} = setup(() => response(rows));
    const first = await context.fetchScheduledBuses('VA:1','M13','20261225',a);
    const second = await context.fetchScheduledBuses('VA:1','M13','20261225',b);
    await context.fetchScheduledBuses('VA:1','M13','20261225',a);
    assert.deepEqual(calls, ['primary/v2/parada/VA%3A1/M13/20261225','primary/v2/parada/VA%3A1/M13/20261225']);
    assert.equal(first.lineas.length,1); assert.equal(first.lineas[0].lineaId,a);
    assert.equal(second.lineas.length,1); assert.equal(second.lineas[0].lineaId,b);
});
test('400, 404 and 200 without matching ID try exact selector once on primary', async () => {
    for (const codeResponse of [{status:400,ok:false},{status:404,ok:false},response([{linea:'M6',lineaId:b}]),response([{linea:'M6'}])]) {
        const {context,calls} = setup(url => url.includes('/M6/') ? codeResponse : response([{linea:'M6',lineaId:a}]));
        const data = await context.fetchScheduledBuses('VA:1','M6','20261226',a);
        assert.equal(data.lineas[0].lineaId,a);
        assert.deepEqual(calls,['primary/v2/parada/VA%3A1/M6/20261226',
            'primary/v2/parada/VA%3A1/EXT%3Aagency%3Aabc-def/20261226']);
    }
});
test('wrong or absent IDs never substitute or cache empty results', async () => {
    const {context,calls,cache} = setup(() => response([{linea:'M6',lineaId:b},{linea:'M6'}]));
    assert.equal((await context.fetchScheduledBuses('1','M6',null,a)).lineas.length,0);
    assert.equal(cache.size,0);
    await context.fetchScheduledBuses('1','M6',null,a);
    assert.equal(calls.length,4);
});
test('503 and transport failure do not retry explicit IDs; legacy uses fallback and rejects ambiguity', async () => {
    for (const failure of [() => ({ok:false,status:503}), () => {throw Error('offline')}]) {
        const {context,calls} = setup(failure);
        assert.equal(await context.fetchScheduledBuses('1','M6',null,a),null);
        assert.equal(calls.length,1);
    }
    const {context,calls} = setup(url => url.startsWith('primary') ? {ok:false,status:503} : response([{linea:'M6',lineaId:a},{linea:'M6',lineaId:b}]));
    const data = await context.fetchScheduledBuses('1','M6','20261225');
    assert.equal(context.selectRouteRows(data,'M6',null).length,0);
    assert.deepEqual(calls,['primary/v2/parada/1/M6/20261225','fallback/v2/parada/1/M6/20261225']);
});
test('stale explicit cache entries are rejected; equal selectors do not repeat', async () => {
    const {context,calls,cache} = setup(() => response([{linea:'M6',lineaId:a}]));
    await context.fetchScheduledBuses('1','M6','20261225',a);
    for (const key of cache.keys()) cache.set(key,{lineas:[{linea:'M6',lineaId:b}]});
    assert.equal((await context.fetchScheduledBuses('1','M6','20261225',a)).lineas[0].lineaId,a);
    assert.equal(calls.length,2);
    const same = setup(() => ({ok:false,status:404}));
    assert.equal((await same.context.fetchRouteSchedule('1',a,null,a)).lineas.length,0);
    assert.equal(same.calls.length,1);
});
