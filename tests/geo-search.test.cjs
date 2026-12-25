const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const context = vm.createContext({document: {addEventListener() {}}});
vm.runInContext(fs.readFileSync(__dirname + '/../js/favDestinations.js', 'utf8'), context);
const plain = x => JSON.parse(JSON.stringify(x));
// Coordinates from frozen AUVASA and Buscyl GTFS stops.
const stops = [
    {ubicacion: {x: -4.69960331734697, y: 41.6466013009608}},
    {ubicacion: {x: -4.642386, y: 41.7399754}},
    {ubicacion: {x: -4.5793, y: 41.5839}}
];
test('viewbox includes urban, Cabezón and Tudela stops with margin', () => {
    const [w,n,e,s] = context.stopSearchViewbox(stops).split(',').map(Number);
    for (const {ubicacion:{x,y}} of stops) assert.ok(w<x && x<e && s<y && y<n);
    assert.ok(Math.abs(e - (-4.5793 + .02)) < 1e-8);
});
test('invalid and empty coordinates retain the previous bounds', () => {
    const fallback = '-4.8835282,41.7195078,-4.6481,41.5410';
    assert.equal(context.stopSearchViewbox([]), fallback);
    assert.equal(context.stopSearchViewbox([{ubicacion:{x:null,y:1}},{ubicacion:{x:181,y:1}},
        {ubicacion:{x:' ',y:0}},{ubicacion:{x:NaN,y:2}}]), fallback);
});
function result(city, lat, lng, road='Calle Cigüeña', number='12') {
    return {name: road + ', ' + city, center:{lat,lng}, properties:{address:{road,house_number:number,city}}};
}
test('only same street and portal move within original slots; absent reference stays original', () => {
    const a=result('Tudela',41.58,-4.57), b=result('Valladolid',41.65,-4.72,'calle ciguena');
    const other=result('Otra',41.65,-4.72,'Calle Mayor'), portal=result('Otra',41.65,-4.72,'Calle Cigüeña','14');
    const rows=[a,other,portal,b];
    assert.deepEqual(plain(context.orderAddressResults(rows,null)),rows);
    assert.deepEqual(plain(context.orderAddressResults(rows,{x:-4.72,y:41.65})),[b,other,portal,a]);
    assert.deepEqual(plain(context.orderAddressResults(rows,{x:-4.57,y:41.58})),rows);
    const tie=[a,{...a,name:'second'}];
    assert.deepEqual(plain(context.orderAddressResults(tie,{x:-4.57,y:41.58})),tie);
});
test('street without municipality retains the complete address', () => {
    assert.equal(context.addressResultLabel({name:'Calle Mayor, Tudela de Duero',
        properties:{address:{road:'Calle Mayor'}}}), 'Calle Mayor, Tudela de Duero');
});
test('missing fields retain full name and labels stay plain text', () => {
    assert.equal(context.addressResultLabel({name:'<img onerror=alert(1)>'}),'<img onerror=alert(1)>');
    assert.equal(context.addressResultLabel({properties:{address:{pedestrian:'Plaza',house_number:'3',town:'Tudela'}}}),'Plaza, 3, Tudela');
    assert.equal(context.addressResultLabel({properties:{address:{road:'Calle',municipality:'Municipio',city:'Ciudad'}}}),'Calle, Municipio');
});
