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
