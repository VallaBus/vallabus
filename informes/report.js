/* VallaBus reports: only validated, immutable public aggregates. */
'use strict';
(() => {
  const ID = /^[a-f0-9]{64}$/;
  const FILE = /^periods\/(daily|weekly|monthly)-(\d{4}-\d{2}-\d{2})-(\d{4}-\d{2}-\d{2})-([a-f0-9]{64})\.json$/;
  const KINDS = {daily: 1, weekly: 2, monthly: 3};
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname);
  const fixture = loopback && document.documentElement.dataset.reportFixture === 'true';
  const base = fixture ? new URL('/informes/fixture-public/', location.origin) : new URL('https://datos.vallabus.com/informes/');
  const $ = id => document.getElementById(id);
  const text = (id, value) => { $(id).textContent = String(value); };
  const show = (id, yes) => { $(id).hidden = !yes; };
  const int = n => Number.isSafeInteger(n) && n >= 0;
  const ratio = n => typeof n === 'number' && Number.isFinite(n) && n >= 0 && n <= 1;
  const str = (v, max = 300) => typeof v === 'string' && v.length > 0 && v.length <= max;
  const obj = x => x !== null && typeof x === 'object' && !Array.isArray(x);
  const count = v => new Intl.NumberFormat('es-ES').format(v);
  const percent = v => new Intl.NumberFormat('es-ES',{style:'percent',maximumFractionDigits:0}).format(v);
  const dayFormat = new Intl.DateTimeFormat('es-ES',{timeZone:'UTC',day:'numeric',month:'long',year:'numeric'});
  const monthFormat = new Intl.DateTimeFormat('es-ES',{timeZone:'UTC',month:'long',year:'numeric'});
  let current = null, entries = [], epoch = 0, controller;
  const check = (v, msg = 'Datos no válidos') => { if (!v) throw new Error(msg); };
  function parseDate(s) {
    check(/^\d{4}-\d{2}-\d{2}$/.test(s));
    const d = new Date(s + 'T00:00:00Z');
    check(Number.isFinite(d.getTime()) && d.toISOString().slice(0,10) === s);
    return d;
  }
  function todayMadrid() {
    const parts = new Intl.DateTimeFormat('en-CA',{timeZone:'Europe/Madrid',year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(new Date());
    const get = k => parts.find(x => x.type === k).value;
    return get('year') + '-' + get('month') + '-' + get('day');
  }
  function period(p) {
    check(obj(p) && Object.hasOwn(KINDS,p.kind) && p.complete === true && int(p.expectedDays) && int(p.completeDays) && p.expectedDays === p.completeDays && Array.isArray(p.missingDays) && p.missingDays.length === 0);
    const start = parseDate(p.start), end = parseDate(p.end), n = (end - start)/86400000 + 1;
    check(n === p.expectedDays && n >= 1 && n <= 31 && p.start >= '2026-12-29');
    check(fixture || p.end <= todayMadrid());
    if(p.kind==='daily')check(n===1);
    if(p.kind==='weekly')check(n===7 && start.getUTCDay()===1);
    if(p.kind==='monthly')check(start.getUTCDate()===1 && start.getUTCMonth()===end.getUTCMonth() && start.getUTCFullYear()===end.getUTCFullYear() && new Date(end.getTime()+86400000).getUTCDate()===1);
    return p;
  }
  const keyOf = p => [p.kind,p.start,p.end].join('-');
  function label(p) {
    if(p.kind==='monthly')return monthFormat.format(parseDate(p.start));
    if(p.kind==='daily')return dayFormat.format(parseDate(p.start));
    return dayFormat.format(parseDate(p.start))+' – '+dayFormat.format(parseDate(p.end));
  }
  function manifest(m) {
    check(obj(m)&&m.schemaVersion===1&&int(m.generation)&&obj(m.periods));
    const list=Object.entries(m.periods);check(list.length<=500 && (m.generation>0 || !list.length));
    return list.map(([key,e])=>{
      check(obj(e)&&typeof e.file==='string'&&ID.test(e.sha256||''));
      const match=FILE.exec(e.file);check(match);
      const p=period(e.period);check(keyOf(p)===key&&match[1]===p.kind&&match[2]===p.start&&match[3]===p.end&&match[4]===e.sha256);
      const url=new URL(e.file,base);check(url.origin===base.origin&&url.pathname===base.pathname+e.file&&!url.search&&!url.hash);
      return {key,p,url,digest:e.sha256};
    }).sort((a,b)=>b.p.end.localeCompare(a.p.end)||KINDS[b.p.kind]-KINDS[a.p.kind]);
  }
  const equalRatio=(v,n,d)=>d===0?v===null:ratio(v)&&Math.abs(v-n/d)<.000002;
  function metrics(m) {
    check(obj(m)&&obj(m.quality)&&obj(m.punctuality)&&obj(m.headway));
    const q=m.quality,p=m.punctuality,h=m.headway;
    for(const k of ['scheduled','direct','nearArrival','missing','cancelled','skipped','noData','stale','implausible','invalidProvenance','cadenceCompleteDays','maxReceiptGapSeconds'])check(int(q[k]));
    check(q.nearArrival<=q.direct&&q.direct<=q.scheduled&&q.missing+q.cancelled+q.skipped<=q.scheduled);
    check(equalRatio(q.directCoverage,q.direct,q.scheduled)&&equalRatio(q.nearArrivalCoverage,q.nearArrival,q.scheduled));
    for(const k of ['early','onTime','late','late5','late10','eligible'])check(int(p[k]));
    check(p.eligible===q.nearArrival&&p.early+p.onTime+p.late===p.eligible&&p.late10<=p.late5&&p.late5<=p.late&&equalRatio(p.coverage,p.eligible,q.scheduled));
    check(typeof p.reliable==='boolean'&&(!p.reliable||(p.eligible>=30&&p.coverage>=.8)));
    for(const k of ['early','onTime','late','late5','late10'])
      check(p.reliable?equalRatio(p[k+'Ratio'],p[k],p.eligible):p[k+'Ratio']===null);
    for(const k of ['plannedPairs','usablePairs','above20pct','orderConflict','duplicatePlanned'])check(int(h[k]));
    check(h.above20pct<=h.usablePairs&&h.usablePairs<=h.plannedPairs&&equalRatio(h.coverage,h.usablePairs,h.plannedPairs));
    check(typeof h.reliable==='boolean'&&(!h.reliable||(h.usablePairs>=30&&h.coverage>=.8)));
    check(h.reliable?equalRatio(h.above20pctRatio,h.above20pct,h.usablePairs):h.above20pctRatio===null);
    for(const k of ['p90GapUpperSec','p90PlannedUpperSec'])check(h[k]===null || h.reliable&&int(h[k])&&h[k]>=60&&h[k]<=10800&&h[k]%60===0);
    return m;
  }
  function artifact(a,e) {
    check(obj(a)&&a.schemaVersion===1&&a.methodologyVersion==='v1'&&(!a.testOnly||fixture));
    check(obj(a.source)&&a.source.kind==='official_GTFS_RT_forecasts'&&ID.test(a.source.inputDigest||''));
    const p=period(a.period);check(keyOf(p)===keyOf(e.p)&&p.expectedDays===e.p.expectedDays&&p.completeDays===e.p.completeDays);
    metrics(a.totals);check(obj(a.quality)&&Object.entries(a.totals.quality).every(([k,v])=>a.quality[k]===v));
    check(obj(a.groups)&&Array.isArray(a.groups.lines)&&a.groups.lines.length<=300&&Array.isArray(a.groups.directions)&&a.groups.directions.length<=1000);
    let ids=new Set();
    for(const l of a.groups.lines){metrics(l);check(str(l.id)&&str(l.code,80)&&str(l.label)&&!ids.has(l.id));ids.add(l.id);if(l.color!==undefined)check(/^#[a-fA-F0-9]{6}$/.test(l.color))}
    const directions=new Set();
    for(const d of a.groups.directions){metrics(d);check(ids.has(d.routeId)&&str(d.headsign));const k=JSON.stringify([d.routeId,d.headsign]);check(!directions.has(k));directions.add(k)}
    return a;
  }
  async function load(url,signal,maxBytes,cache) {
    const response=await fetch(url,{signal,credentials:'omit',cache,redirect:'error',referrerPolicy:'no-referrer'});
    check(response.ok&&response.url===url.href,'No se pudo cargar el archivo');
    const declared=Number(response.headers.get('content-length'));check(!declared||declared<=maxBytes);
    if(!response.body){const bytes=new Uint8Array(await response.arrayBuffer());check(bytes.length<=maxBytes);return bytes}
    const reader=response.body.getReader(), chunks=[];let total=0;
    try{while(true){const {done,value}=await reader.read();if(done)break;total+=value.length;if(total>maxBytes){await reader.cancel();throw new Error('Archivo demasiado grande')}chunks.push(value)}}
    finally{reader.releaseLock()}
    const bytes=new Uint8Array(total);let offset=0;for(const c of chunks){bytes.set(c,offset);offset+=c.length}return bytes;
  }
  const json=bytes=>JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes));
  async function init() {
    const token=++epoch;controller?.abort();controller=new AbortController();const timeout=setTimeout(()=>controller.abort(),10000);
    clear('Cargando informes verificados…');show('retry',false);$('period-select').replaceChildren(new Option('Cargando periodos…'));$('period-select').disabled=true;
    try{
      entries=manifest(json(await load(new URL('manifest.json',base),controller.signal,1024*1024,'no-cache')));if(token!==epoch)return;
      if(!entries.length){$('period-select').replaceChildren(new Option('Aún no hay periodos'));clear('Todavía no hay informes verificados. Puedes consultar los informes anteriores.');return}
      $('period-select').replaceChildren(...entries.map(e=>new Option(label(e.p),e.key)));$('period-select').disabled=false;
      clearTimeout(timeout);await selectPeriod(entries[0].key);
    }catch(e){if(token!==epoch)return;clear('No hemos podido cargar los informes verificados.');$('period-select').replaceChildren(new Option('Informes no disponibles'));show('retry',true)}
    finally{clearTimeout(timeout)}
  }
  async function selectPeriod(key) {
    const entry=entries.find(x=>x.key===key);if(!entry)return;
    const token=++epoch;controller?.abort();controller=new AbortController();const timeout=setTimeout(()=>controller.abort(),10000);clear('Cargando periodo…');show('retry',false);
    try{
      const bytes=await load(entry.url,controller.signal,2*1024*1024,'force-cache');
      check(globalThis.crypto?.subtle,'No se pudo verificar el archivo');
      const hash=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes))).map(x=>x.toString(16).padStart(2,'0')).join('');check(hash===entry.digest,'El archivo no supera la verificación');
      const a=artifact(json(bytes),entry);if(token!==epoch)return;
      current=a;show('fixture-label',a.testOnly===true&&fixture);text('report-status',a.testOnly?'Datos simulados para esta prueba local, no son resultados reales.':'Periodo verificado · '+count(a.quality.scheduled)+' pasos programados');
      render(a);
    }catch(e){if(token!==epoch)return;clear('No hemos podido verificar los datos de este periodo.');show('retry',true)}
    finally{clearTimeout(timeout)}
  }
  function clear(status) {
    current=null;show('fixture-label',false);text('report-status',status);
    text('punctual-headline','Aún no hay datos verificados');show('punctual-chart',false);show('coverage-note',false);
    text('punctual-detail','Mostraremos las estimaciones cuando tengamos suficientes datos.');
    text('frequency-headline','Aún no hay datos verificados');show('frequency-chart',false);
    text('frequency-detail','Comparamos intervalos estimados entre pasos consecutivos del mismo recorrido y parada.');
    $('line-select').replaceChildren(new Option('Aún no hay líneas verificadas'));$('line-select').disabled=true;show('direction-control',false);lineMetrics(null);
  }
  function roundedParts(p) {
    // Largest remainder keeps the three displayed whole percentages at exactly 100.
    const values=[p.onTimeRatio,p.earlyRatio,p.lateRatio].map(r=>r*100),parts=values.map(Math.floor);
    const order=values.map((v,i)=>[v-parts[i],i]).sort((a,b)=>b[0]-a[0]);
    const remainder=100-parts.reduce((a,b)=>a+b,0);for(let i=0;i<remainder;i++)parts[order[i][1]]++;
    return parts;
  }
  function render(a) {
    const p=a.totals.punctuality,h=a.totals.headway,q=a.quality;
    const pcoverage=p.coverage===null?'sin cobertura':percent(p.coverage)+' de los pasos programados';
    text('coverage-note',count(p.eligible)+' pasos con estimación válida ('+pcoverage+'). '+count(q.direct)+' con alguna estimación directa.');
    show('coverage-note',true);
    if(p.reliable){
      const parts=roundedParts(p);text('punctual-headline',parts[0]+' % de las estimaciones estaban a tiempo');
      for(const [i,name] of ['on-time','early','late'].entries()){text(name+'-value',parts[i]+'%');$(name+'-bar').style.width=([p.onTimeRatio,p.earlyRatio,p.lateRatio][i]*100)+'%'}
      show('punctual-chart',true);text('punctual-detail',parts[1]+parts[2]+' % fuera de horario. '+count(p.late5)+' estimaciones con retraso de 5 minutos o más.');
    }else{text('punctual-headline','No concluyente');text('punctual-detail','Aún no hay suficientes estimaciones cercanas a la llegada para publicar un porcentaje.')}
    if(h.reliable){
      text('frequency-headline',percent(h.above20pctRatio)+' de los intervalos eran más largos de lo previsto');
      $('interval-ok').style.width=((1-h.above20pctRatio)*100)+'%';$('interval-long').style.width=(h.above20pctRatio*100)+'%';show('frequency-chart',true);
      text('frequency-detail',count(h.usablePairs)+' de '+count(h.plannedPairs)+' pares programados comparables. Los intervalos largos superan en más de un 20 % el horario previsto.');
    }else{text('frequency-headline','No concluyente');text('frequency-detail',count(h.usablePairs)+' de '+count(h.plannedPairs)+' pares programados comparables. No hay suficientes datos para calcular un porcentaje.')}
    if(a.groups.lines.length){
      const sorted=[...a.groups.lines].sort((a,b)=>a.code.localeCompare(b.code,'es',{numeric:true}));$('line-select').replaceChildren(...sorted.map(l=>new Option(l.label.startsWith('Línea '+l.code)?l.label:l.code+' · '+l.label,l.id)));$('line-select').disabled=false;renderLine();
    }
  }
  function renderLine(){
    const line=current?.groups.lines.find(l=>l.id===$('line-select').value);if(!line){lineMetrics(null);return}
    const options=current.groups.directions.filter(d=>d.routeId===line.id);
    $('direction-select').replaceChildren(new Option('Todos los sentidos',''),...options.map((d,i)=>new Option(d.headsign,String(i))));
    show('direction-control',options.length>1);lineMetrics(line);
  }
  function renderDirection(){
    const line=current?.groups.lines.find(l=>l.id===$('line-select').value);if(!line){lineMetrics(null);return}
    const options=current.groups.directions.filter(d=>d.routeId===line.id),v=$('direction-select').value;lineMetrics(v===''?line:options[Number(v)]||line);
  }
  function lineMetrics(m){
    text('line-punctual',m?m.punctuality.reliable?percent(m.punctuality.onTimeRatio):'No concluyente':'Sin datos');
    text('line-frequency',m?m.headway.reliable?percent(m.headway.above20pctRatio):'No concluyente':'Sin datos');
    text('line-punctual-detail',m?count(m.punctuality.eligible)+' de '+count(m.quality.scheduled)+' pasos con estimación válida':'');
    text('line-frequency-detail',m?count(m.headway.usablePairs)+' de '+count(m.headway.plannedPairs)+' pares comparables':'');
  }
  $('period-select').addEventListener('change',()=>selectPeriod($('period-select').value));
  $('line-select').addEventListener('change',renderLine);$('direction-select').addEventListener('change',renderDirection);
  $('retry').addEventListener('click',init);
  $('method-link').addEventListener('click',()=>$('methodology').open=true);
  init();
})();
