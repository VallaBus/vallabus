const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

function setup() {
    const calls = [], writes = [], pending = new Map();
    const map = {
        stop() { writes.push('stop'); }, closePopup() {}, removeLayer() {},
        removeControl() {}, addControl() {}, invalidateSize() {}, getZoom: () => 15,
        setView() { writes.push("view"); return this; }, panTo() {}
    };
    const layer = () => ({addTo() { return this; }, bindPopup() { return this; },
        eachLayer() {}, remove() {}});
    const context = vm.createContext({
        AbortController, recordBoarding() { writes.push("boarding"); }, mapEvents() {}, console: {error() {}, log() {}}, window: {},
        document: {readyState: 'loading', addEventListener() {},
            getElementById: () => ({innerHTML: '', classList: {contains: () => false}})},
        L: {map: () => map, Control: {extend: () => class {}},
            marker: layer, geoJSON: layer, divIcon: () => ({}), icon: () => ({})},
        fetchApi: (url, fallback, signal) => {
            calls.push({url, signal});
            return new Promise(resolve => pending.set(url, resolve));
        },
        fetchSuppressedStops: async () => [], getStopLines: async () => [],
        routeColors: () => null, routeIconColors: () => '', paintRoute() {},
        clearInterval() {}
    });
    vm.runInContext(fs.readFileSync(__dirname + '/../js/mapa.js', 'utf8'), context);
    vm.runInContext('ensureMapTiles = () => {}; actualizarParada = () => {}; actualizarBus = () => {}; actualizarControlCentro = () => {}; actualizarUltimaActualizacion = () => {};', context);
    const run = code => vm.runInContext(code, context);
    const resolve = (url, data) => pending.get(url)({ok: true, json: async () => data});
    return {context, calls, writes, run, resolve};
}
const geometry = {features: [{geometry: {type: 'LineString', coordinates: [[1, 2], [3, 4]]}}]};
const flush = () => new Promise(resolve => setImmediate(resolve));

test('late responses ignoring abort cannot repaint a switched or closed map', async () => {
    const {run, resolve, calls, context} = setup();
    const positions = [];
    context.window.rideTracking = {onBusPosition: value => positions.push(value)};
    const a = run("startTripMapSession({tripId:' A ', lineNumber:'5'}, {numero:'916'})");
    run('updateBusMap({lineNumber:"5"}, {}, false)');
    const b = run("startTripMapSession({tripId:'B', lineNumber:'19'}, {numero:'999'})");
    run('updateBusMap({lineNumber:"19"}, {}, false)');
    assert.equal(a.controller.signal.aborted, true);
    assert.equal(b.tripId, 'B');
    resolve('/v2/geojson/B', geometry);
    resolve('/v2/geojson/paradas/B', {features: []});
    resolve('/v2/busPosition/B', []);
    await flush();
    resolve('/v2/geojson/A', geometry);
    resolve('/v2/geojson/paradas/A', {features: []});
    resolve('/v2/busPosition/A', [{latitud: 41, longitud: -4}]);
    await flush();
    assert.equal(run('currentShapesTripId'), 'B');
    assert.equal(run('currentTripId'), 'B');
    assert.equal(calls.length, 6);
    assert.deepEqual(positions, [null]);
    run('closeTripMapSession()');
    assert.equal(run('currentShapesTripId'), null);
    assert.equal(run('mapSession'), null);
});

test('same trip with another boarding stop owns a new session; refresh coalesces', async () => {
    const {run, calls, resolve} = setup();
    const a = run("startTripMapSession({tripId:'X', lineNumber:'5', route:{lineaId:'r'}}, {numero:'1'})");
    run('updateBusMap({}, {}, false); updateBusMap({}, {}, false)');
    assert.equal(calls.length, 3);
    const b = run("startTripMapSession({tripId:'X', lineNumber:'5', route:{lineaId:'r'}}, {numero:'2'})");
    assert.equal(a.controller.signal.aborted, true);
    assert.equal(b.stopId, '2');
    resolve('/v2/geojson/X', geometry);
    resolve('/v2/geojson/paradas/X', {features: []});
    resolve('/v2/busPosition/X', []);
    await flush();
    assert.equal(run('currentShapesTripId'), null);
});

test('map coordinates accept zero and reject blank, nonnumeric and out of range values', () => {
    const {run} = setup();
    const point = (latitud, longitud) => run('validMapPoint(' + JSON.stringify({latitud, longitud}) + ')');
    for (const [lat, lon] of [['', 1], ['  ', 1], [null, 1], [false, 1], ['abc', 1],
        [91, 0], [-91, 0], [0, 181], [0, -181], ['Infinity', 0], ['0x10', 0]]) {
        assert.equal(point(lat, lon), null);
    }
    assert.equal(point(0, ' 0 ').lat, 0);
    assert.equal(point(' -90 ', 180).lon, 180);
});

test('explicit trip identifiers must match, while legacy positions remain valid', () => {
    const {run} = setup();
    assert.equal(run("validBusMapPosition({latitud:0,longitud:0,trip_id:'B'}, 'A')"), null);
    assert.equal(run("validBusMapPosition({latitud:0,longitud:0,tripId:'A',trip_id:'B'}, 'A')"), null);
    assert.equal(run("validBusMapPosition({latitud:0,longitud:0,tripId:' A '}, 'A')").lat, 0);
    assert.equal(run("validBusMapPosition({latitud:0,longitud:0}, 'A')").lon, 0);
});

test('invalid boarding coordinates do not create a marker or center the map', () => {
    const {run, writes} = setup();
    writes.length = 0;
    run('actualizarParada = () => recordBoarding()');
    run("startTripMapSession({tripId:'A',lineNumber:'5'}, {latitud:' ',longitud:1})");
    run("startTripMapSession({tripId:'B',lineNumber:'5'}, {latitud:91,longitud:1})");
    assert.equal(writes.includes('view'), false);
    assert.equal(writes.includes('boarding'), false);
    run("startTripMapSession({tripId:'C',lineNumber:'5'}, {latitud:0,longitud:'0'})");
    assert.equal(writes.filter(x => x === 'view').length, 1);
    assert.equal(writes.filter(x => x === 'boarding').length, 1);
});
