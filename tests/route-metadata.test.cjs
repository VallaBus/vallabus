const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const context = vm.createContext({});
vm.runInContext(fs.readFileSync(__dirname + '/../js/route-metadata.js', 'utf8'), context);
const run = expression => vm.runInContext(expression, context);
const plain = value => JSON.parse(JSON.stringify(value));

test('strict colors and readable text fallback', () => {
    assert.equal(run("validRouteHex('#12abEF')"), '#12ABEF');
    for (const value of ['red', '#123', '#123456; color:red', '123456', null]) {
        assert.equal(run(`validRouteHex(${JSON.stringify(value)})`), null);
    }
    assert.equal(context.routeColors({colorTexto:'#FFFFFF'}), null);
    assert.deepEqual(plain(context.routeColors({colorLinea:'#188B6F', colorTexto:'#000000'})), {background:'#188B6F', text:'#000000'});
    assert.deepEqual(plain(context.routeColors({colorLinea:'#000000', colorTexto:'bad'})), {background:'#000000', text:'#FFFFFF'});
    assert.deepEqual(plain(context.routeColors({colorLinea:'#FFFFFF'})), {background:'#FFFFFF', text:'#000000'});
});

test('same code remains separate and legacy ambiguity is never upgraded', () => {
    const rows = [{linea:'M6',lineaId:'406',colorLinea:'#532FA2'},
        {linea:'M6',lineaId:'EXT:buscyl:1390bf69-8e70-4a75-b043-33086c0e5285',colorLinea:'#128435'}];
    context.rememberStopRoutes('stop-a', rows);
    assert.equal(context.stopRouteChoices('stop-a','M6').length, 2);
    assert.equal(context.stopRouteChoices('stop-b','M6').length, 0);
    assert.equal(context.selectRouteRows({lineas:rows},'M6',null).length, 0);
    assert.equal(context.selectRouteRows({lineas:rows},'M6','406')[0].colorLinea, '#532FA2');
    assert.equal(context.selectRouteRows({lineas:rows},'M6','missing').length, 0);
    const legacy = {stopNumber:'stop-a',lineNumber:'M6'};
    const a = {...legacy,routeId:'406'}, b = {...legacy,routeId:rows[1].lineaId};
    assert.notEqual(context.favoriteKey(a), context.favoriteKey(b));
    assert.notEqual(context.favoriteElementId(a), context.favoriteElementId(b));
    assert.deepEqual(legacy, {stopNumber:'stop-a',lineNumber:'M6'});
});
test('aliases stay visible and older API without IDs works', () => {
    const row = {linea:'L01',codigoPublico:'M12',lineaId:'route-1'};
    assert.equal(context.selectRouteRows({lineas:[row]},'M12',null)[0].linea, 'L01');
    assert.equal(context.selectRouteRows({lineas:[row]},'L01','route-1')[0].codigoPublico, 'M12');
    assert.equal(context.selectRouteRows({lineas:[{linea:'1'}]},'1',null).length, 1);
    assert.equal(context.selectRouteRows({lineas:[{linea:'1'}]},'1','1').length, 0);
    assert.equal(context.favoriteElementId({stopNumber:'VA:1',lineNumber:'Roja'}), 'VA:1-Roja');
});
test('full stop refresh removes stale routes and colors', () => {
    context.rememberStopRoutes('stop-c', [{linea:'1',lineaId:'old',colorLinea:'#123456'}], true);
    context.rememberStopRoutes('stop-c', [{linea:'1',lineaId:'new'}], true);
    const choices = context.stopRouteChoices('stop-c','1');
    assert.equal(choices.length, 1);
    assert.equal(choices[0].lineaId, 'new');
    assert.equal(context.routeColors(choices[0]), null);
});

test('destination labels use trip headsigns for the selected stop and route', () => {
    context.rememberStopRoutes('634', [
        {linea:'3',lineaId:'3',nombreLinea:'Las Flores - Giron (Cementerio Contiendas)',destino:'C. CONTIENDAS',horarios:[{destino:'GIRON'},{destino:'C. CONTIENDAS'},{destino:'GIRON'}]},
        {linea:'3',lineaId:'x',operador:'Otro',nombreLinea:'Otra ruta',destino:'CENTRO',horarios:[]}
    ], true);
    const [a,b] = context.stopRouteChoices('634','3');
    assert.equal(context.routeDestinationLabel(a), 'GIRON / C. CONTIENDAS');
    assert.equal(context.routeDestinationLabel(b, ['GIRON'], true), 'CENTRO · Otro');
    assert.equal(context.routeDestinationLabel({lineaId:'x',operador:'Otro'}, ['GIRON'], true), 'Otro');
    assert.equal(context.routeDestinationLabel(null, ['PZA. ESPAÑA']), 'PZA. ESPAÑA');
});


test('full-stop destinations survive partial favorite refresh; malformed fields are safe', () => {
    context.rememberStopRoutes('634-dual', [{linea:'3',lineaId:'3',horarios:[{destino:'GIRON'},{destino:'C. CONTIENDAS'}]}], true);
    const full = ['GIRON','C. CONTIENDAS'];
    context.rememberStopRoutes('634-dual', [{linea:'3',lineaId:'3',horarios:[{destino:'GIRON'}]}]);
    const [route] = context.stopRouteChoices('634-dual','3');
    assert.equal(context.routeDestinationLabel(route, full), 'GIRON / C. CONTIENDAS');
    assert.equal(context.routeDestinationLabel(route, full, true), 'GIRON · 3');
    assert.deepEqual(plain(context.routeDestinations({horarios: {}, destinos: 'invalid'})), []);
    assert.deepEqual(plain(context.routeDestinations({horarios: [null, {}, {destino:' GIRON '}], destinos: null})), ['GIRON']);
});

test('map popup uses exact selected GTFS colors and route IDs, never another matching code', () => {
    const source=fs.readFileSync(__dirname+'/../js/mapa.js','utf8');
    vm.runInContext(source.slice(source.indexOf('function crearClaseLinea('),source.indexOf('function crearIconoBus(')),context);
    const m28={linea:'M28',lineaId:'EXT:buscyl:b331d68d-4aa6-4cca-8238-af699997c19a',colorLinea:'#847418',colorTexto:'#FFFFFF'};
    context.rememberDiscoveryRoutes([{parada:{numero:'470036'},lineas:{detalle:[{linea:'M28',lineaId:m28.lineaId}]}}]);
    let choices=context.popupRouteChoices('470036','M28',m28);
    assert.equal(choices.length,1);
    let html=context.popupRouteBadge('470036','M28',choices[0]);
    assert.match(html,/background-color:#847418;color:#FFFFFF;/);
    assert.match(html,/data-route-id="EXT:buscyl:b331d68d-4aa6-4cca-8238-af699997c19a"/);
    context.rememberDiscoveryRoutes([{parada:{numero:'collision'},lineas:{detalle:[
        {linea:'M13',lineaId:'A'},{linea:'M13',lineaId:'B'}
    ]}}]);
    context.rememberStopRoutes('elsewhere',[{linea:'M13',lineaId:'B',destino:'OTHER STOP',colorLinea:'#ABCDEF',colorTexto:'#000000'}]);
    choices=context.popupRouteChoices('collision','M13',{linea:'M13',lineaId:'A',colorLinea:'#123456',colorTexto:'#FFFFFF'});
    assert.deepEqual(plain(choices.map(c=>[c.routeId,c.route.colorLinea,c.route.destino])),[['A','#123456',null],['B','#ABCDEF',null]]);
    assert.match(context.popupRouteBadge('collision','M13',choices[1]),/data-route-id="B"/);
    const unknownCollision=context.popupRouteChoices('collision','M13')[0];
    assert.equal(context.routeColors(unknownCollision.route),null);
    assert.doesNotMatch(context.popupRouteBadge('collision','M13',unknownCollision),/linea-M13/);
    context.rememberDiscoveryRoutes([{parada:{numero:'unknown'},lineas:{detalle:[{linea:'M13',lineaId:'C'}]}}]);
    assert.equal(context.routeColors(context.popupRouteChoices('unknown','M13',{linea:'M13',lineaId:'A',colorLinea:'#123456'})[0].route),null);
    const legacy=context.popupRouteBadge('urban','4',context.popupRouteChoices('urban','4')[0]);
    assert.match(legacy,/style="" class="addLineButton linea linea-4"/);
    assert.doesNotMatch(legacy,/data-route-id/);
});

test('nearby popup preserves existing sorted line order for both stages without mutating catalogue', () => {
    const source=fs.readFileSync(__dirname+'/../js/mapa.js','utf8');
    vm.runInContext(source.slice(source.indexOf('function prepararDatosParadas('),source.indexOf('// Variable para almacenar la capa de GeoJSON de bicicletas')),context);
    const stop={parada:{numero:'sorting',nombre:'Example'},lineas:{ordinarias:['M28','4','1','M28']},ubicacion:{x:-4.7,y:41.6}};
    const feature=context.prepararDatosParadas([stop]).features[0];
    assert.deepEqual(plain(feature.properties.lineas),['1','4','M28']);
    assert.deepEqual(stop.lineas.ordinarias,['M28','4','1','M28']);
    assert.match(feature.properties.lineasHTML,/data-line-number="1".*data-line-number="4".*data-line-number="M28"/s);
});

test('explicit GTFS calendar date and absolute time; display civil clock through gaps/folds while legacy unchanged',()=>{
 const rows=[
  [{serviceDate:'20270328',llegada:'02:50:00',fechaHoraLlegada:'2027-03-28T01:50:00+01:00'},'01:50'],
  [{serviceDate:'20270327',llegada:'27:00:00',fechaHoraLlegada:'2027-03-28T04:00:00+02:00'},'04:00'],
  [{serviceDate:'20271031',llegada:'01:50:00',fechaHoraLlegada:'2027-10-31T02:50:00+02:00'},'02:50'],
  [{serviceDate:'20271031',llegada:'02:10:00',fechaHoraLlegada:'2027-10-31T02:10:00+01:00'},'02:10'],
  [{serviceDate:'20271030',llegada:'27:30:00',fechaHoraLlegada:'2027-10-31T02:30:00+01:00'},'02:30'],
  // Standards-correct 47:30 on the preceding spring service date:
  // 2027-03-27 local noon minus 12h = 2027-03-26T23:00Z,
  // +47h30 = 2027-03-28T22:30Z = Mar29 00:30 CEST.
  [{serviceDate:'20270327',llegada:'47:30:00',fechaHoraLlegada:'2027-03-29T00:30:00+02:00'},'00:30']
 ];
 for(const [row,expected] of rows){assert.equal(context.explicitScheduleServiceDate(row),row.serviceDate);assert.equal(context.scheduledClockLabel(row),expected);}
 assert.equal(context.scheduledClockLabel({llegada:'24:10:00',fechaHoraLlegada:'2027-01-16T00:10:00+01:00'}),'0:10');
 assert.equal(context.explicitScheduleServiceDate({llegada:'09:00:00'}),undefined);
 for(const row of [{...rows[0][0],serviceDate:'20270230'},{...rows[0][0],serviceDate:20270328},
  {...rows[0][0],fechaHoraLlegada:'2027-03-28T01:50:00'},{...rows[0][0],fechaHoraLlegada:'bad'}, {...rows[0][0],fechaHoraLlegada:'2027-02-30T01:50:00+01:00'}, {...rows[0][0],fechaHoraLlegada:'2027-03-28T24:00:00+01:00'}, {...rows[0][0],fechaHoraLlegada:'2027-03-28T01:50:00+14:30'}, {...rows[0][0],llegada:'2:60:00'}]){
  assert.equal(context.explicitScheduleServiceDate(row),null);assert.equal(context.scheduledClockLabel(row),null);
 }
});

test('circular hint is display-only, exact and absent from route without verified hint',()=>{
    assert.equal(context.scheduleDestinationLabel({destino:'VALLADOLID',viaMunicipio:'Zaratán'},true),'Zaratán – Valladolid');
    assert.equal(context.scheduleDestinationLabel({destino:'VALLADOLID',viaMunicipio:'Arroyo de la Encomienda'},true),'Arroyo de la Encomienda – Valladolid');
    assert.equal(context.scheduleDestinationLabel({destino:'VALLADOLID',viaMunicipio:'ARROYO DE LA ENCOMIENDA'},true),'Arroyo de la Encomienda – Valladolid');
    assert.equal(context.scheduleDestinationLabel({destino:'VALLADOLID'}),'VALLADOLID');
    assert.equal(context.scheduleDestinationLabel({destino:'ZARATÁN'}),'ZARATÁN');
    assert.equal(context.scheduleDestinationLabel(null),'');
});
