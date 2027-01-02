/* VallaBus reports: only validated, immutable public aggregates. */
'use strict';
(() => {
  const ID = /^[a-f0-9]{64}$/;
  const FILE = /^periods\/(daily|weekly|monthly)-(\d{4}-\d{2}-\d{2})-(\d{4}-\d{2}-\d{2})-([a-f0-9]{64})\.json$/;
  const KINDS = {daily: 1, weekly: 2, monthly: 3};
  const WINDOW_FILE = /^ranges\/(last7|last30|last6months|lastYear)-(\d{4}-\d{2}-\d{2})-(\d{4}-\d{2}-\d{2})-([a-f0-9]{64})\.json$/;
  const WINDOW_KINDS = new Set(['last7','last30','last6months','lastYear']);
  const RANGE_KINDS = new Set([...WINDOW_KINDS,'custom']);
  const WINDOW_LABELS = {last7:'Últimos 7 días',last30:'Últimos 30 días',last6months:'Últimos 6 meses',lastYear:'Último año'};
  const MIN_SAMPLE = 30;
  const SAMPLE_START = '2027-01-01';
  const BANDS = ['00–05','05–10','10–16','16–21','21–24'];
  const OCCUPANCY_STATES = ['EMPTY','MANY_SEATS_AVAILABLE','FEW_SEATS_AVAILABLE','STANDING_ROOM_ONLY','CRUSHED_STANDING_ROOM_ONLY','FULL','NOT_ACCEPTING_PASSENGERS'];
  const OCCUPANCY_GROUPS = [
    ['Asientos libres',['EMPTY','MANY_SEATS_AVAILABLE','FEW_SEATS_AVAILABLE']],
    ['De pie',['STANDING_ROOM_ONLY']],
    ['Muy lleno o lleno',['CRUSHED_STANDING_ROOM_ONLY','FULL']],
    ['No admite viajeros',['NOT_ACCEPTING_PASSENGERS']]
  ];
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname);
  const fixture = loopback && document.documentElement.dataset.reportFixture === 'true';
  const base = fixture ? new URL('/informes/fixture-public/', location.origin) : new URL('https://datos.vallabus.com/informes/');
  const $ = id => document.getElementById(id);
  const text = (id, value) => { $(id).textContent = String(value); };
  const show = (id, yes) => { if ($(id)) $(id).hidden = !yes; };
  const scoped = Boolean($('occupancy-bar'));
  const temporal = Boolean($('window-select'));
  const citizen = Boolean($('prediction-note'));
  const tenLayout = Boolean($('metric-coverage'));
  const keepScope = Boolean($('scope-note'));
  let requestedLine='',requestedLineLabel='',requestedDirection='';
  const int = n => Number.isSafeInteger(n) && n >= 0;
  const ratio = n => typeof n === 'number' && Number.isFinite(n) && n >= 0 && n <= 1;
  const str = (v, max = 300) => typeof v === 'string' && v.length > 0 && v.length <= max;
  const obj = x => x !== null && typeof x === 'object' && !Array.isArray(x);
  const count = v => new Intl.NumberFormat('es-ES').format(v);
  const percent = v => new Intl.NumberFormat('es-ES',{style:'percent',maximumFractionDigits:0}).format(v);
  const dayFormat = new Intl.DateTimeFormat('es-ES',{timeZone:'UTC',day:'numeric',month:'long',year:'numeric'});
  const monthFormat = new Intl.DateTimeFormat('es-ES',{timeZone:'UTC',month:'long',year:'numeric'});
  const shortFormat = new Intl.DateTimeFormat('es-ES',{timeZone:'UTC',day:'numeric',month:'short',year:'numeric'});
  // A new reference revision must be explicitly pinned, with its exact
  // calculation scope and immutable public reference page. No mixing between
  // otherwise supported revisions within one fetched manifest or custom range.
  const FREQ_REFERENCES={
    '2027-01-02.1':{sha256:'78b66d8ee249673ad3fe2465aa67e7a1a426f5dda15edad7be70ee095f31eccc',page:'frecuencias.html',headway:'positive_consecutive_direct_forecast_gap_above_published_max_same_service_day_same_band_prefix_compatible_boarding_stream',scope:'municipal_calendar_and_dated_operator_exceptions_no_ambiguous_tram_no_terminal_only'},
    '2027-01-02.2':{sha256:'291b68fb0c2a9ef7654d3dae322d64c030a92ab270d2b49ec766b8b184200b01',page:'frecuencias-20270102-2.html',headway:'positive_consecutive_direct_forecast_gap_above_published_max_same_service_day_same_band_validated_boarding_stream',scope:'municipal_calendar_and_dated_operator_exceptions_verified_directed_sections_no_terminal_only_shared_outbound_L3_destination_unknown'}
  };
  const frequencyReference=r=>obj(r)&&Object.keys(r).length===2&&typeof r.version==='string'&&Object.hasOwn(FREQ_REFERENCES,r.version)&&r.sha256===FREQ_REFERENCES[r.version].sha256?FREQ_REFERENCES[r.version]:null;
  const sameFrequencyReference=(a,b)=>!!frequencyReference(a)&&!!frequencyReference(b)&&a.version===b.version&&a.sha256===b.sha256;
  const validMethodRef=(entry,method,ref)=>method==='v3'?entry.methodologyVersion==='v3'&&sameFrequencyReference(entry.frequencyReference,ref):method==='v2'?entry.methodologyVersion==='v2'&&entry.frequencyReference===undefined:(entry.methodologyVersion===undefined||entry.methodologyVersion==='v1')&&entry.frequencyReference===undefined;
  let current = null, entries = [], windows = {}, windowError = false, windowAsOf = null, customReady = false, epoch = 0, controller, seriesMethod='v1', seriesReference;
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
    check(fixture || p.end < todayMadrid());
    if(p.kind==='daily')check(n===1);
    if(p.kind==='weekly')check(n===7 && start.getUTCDay()===1);
    if(p.kind==='monthly')check(start.getUTCDate()===1 && start.getUTCMonth()===end.getUTCMonth() && start.getUTCFullYear()===end.getUTCFullYear() && new Date(end.getTime()+86400000).getUTCDate()===1);
    return p;
  }
  const isoDate = d => d.toISOString().slice(0,10);
  const daysFrom = (d,n) => new Date(parseDate(d).getTime()+n*86400000);
  function subtractMonths(day,n){
    const d=parseDate(day),saved=d.getUTCDate();d.setUTCDate(1);d.setUTCMonth(d.getUTCMonth()-n);
    const last=new Date(Date.UTC(d.getUTCFullYear(),d.getUTCMonth()+1,0)).getUTCDate();
    d.setUTCDate(Math.min(saved,last));return isoDate(d);
  }
  function expectedRange(kind,asOf){
    check(WINDOW_KINDS.has(kind));const end=isoDate(daysFrom(asOf,-1));
    const start=kind==='last6months'?subtractMonths(asOf,6):kind==='lastYear'?subtractMonths(asOf,12):isoDate(daysFrom(end,kind==='last7'?-6:-29));
    return {start,end,expectedDays:(parseDate(end)-parseDate(start))/86400000+1};
  }
  function customExpected(start,end,asOf){
    parseDate(start);parseDate(end);const min=customMin(asOf),max=isoDate(daysFrom(asOf,-1));
    const expectedDays=(parseDate(end)-parseDate(start))/86400000+1;
    check(start>=min&&end<=max&&expectedDays>=1&&expectedDays<=366,'Elige fechas cerradas dentro del último año.');
    return {start,end,expectedDays};
  }
  const customMin=asOf=>[SAMPLE_START,subtractMonths(asOf,12)].sort()[1];
  function windowPeriod(p,asOf,requested){
    check(obj(p)&&RANGE_KINDS.has(p.kind));const expected=p.kind==='custom'?requested:expectedRange(p.kind,asOf);check(expected);
    check(p.start===expected.start&&p.end===expected.end&&p.expectedDays===expected.expectedDays&&p.expectedDays>=1&&p.expectedDays<=366);
    check(fixture||p.end<todayMadrid());
    check(Array.isArray(p.availableDays)&&Array.isArray(p.missingDays)&&int(p.completeDays)&&p.completeDays===p.availableDays.length&&typeof p.complete==='boolean'&&p.complete===(p.completeDays===p.expectedDays)&&p.completeDays+p.missingDays.length===p.expectedDays);
    const available=new Set(p.availableDays);check(available.size===p.availableDays.length&&p.availableDays.every((d,i)=>d>=SAMPLE_START&&d>=p.start&&d<=p.end&&isoDate(parseDate(d))===d&&(!i||p.availableDays[i-1]<d)));
    const missing=[];for(let i=0;i<p.expectedDays;i++){const d=isoDate(daysFrom(p.start,i));if(!available.has(d))missing.push(d)}
    check(JSON.stringify(missing)===JSON.stringify(p.missingDays));
    return p;
  }
  function rangeLabel(p){
    const fmt=d=>shortFormat.format(parseDate(d)).replace(/\./g,'');
    if(p.start===p.end)return fmt(p.start);
    return fmt(p.start)+' – '+fmt(p.end);
  }
  function shortRange(p){
    const format=new Intl.DateTimeFormat('es-ES',{timeZone:'UTC',day:'numeric',month:'short'}),showYear=p.start.slice(0,4)!==activeAsOf().slice(0,4)||p.start.slice(0,4)!==p.end.slice(0,4);
    const short=d=>format.format(parseDate(d)).replace(/\./g,'')+(showYear?' '+d.slice(2,4):'');
    return p.start===p.end?short(p.start):short(p.start)+'–'+short(p.end);
  }
  function describeRange(p){
    const dates=p.availableDays;
    const days=count(p.completeDays)+' de '+count(p.expectedDays)+(p.expectedDays===1?' día':' días');
    let message=days+' con datos';
    if(dates.length){
      const start=dates[0],end=dates[dates.length-1],actual=shortRange({start,end});
      const contiguous=(parseDate(end)-parseDate(start))/86400000+1===dates.length;
      const label=dates.length===1?'Datos del '+actual:contiguous?'Datos: '+actual:'Datos entre '+actual.replace('–',' y ');
      message=label+(p.expectedDays>1?' · '+days:'');
    }
    const bounds=dates.length?'; '+(dates.length===1?'datos del ':'datos entre ')+rangeLabel({start:dates[0],end:dates[dates.length-1]}):'';
    const el=$('period-range');text('period-range',message);el.title='Periodo solicitado: '+rangeLabel(p)+' · '+days+' con datos'+bounds;
    el.setAttribute('aria-label',el.title);
  }
  function clearRange(){
    if(!temporal)return;const el=$('period-range');text('period-range','');el.removeAttribute('title');el.removeAttribute('aria-label');
  }
  function activeAsOf(){return fixture&&windowAsOf?windowAsOf:todayMadrid();}
  function populateWindows(){
    if(!temporal)return;
    const control=$('window-select'),prior=control.value,asOf=activeAsOf();
    const opts=[...WINDOW_KINDS].map(k=>{const p=expectedRange(k,asOf),o=new Option(k==='last6months'?'6 meses':k==='lastYear'?'1 año':WINDOW_LABELS[k],k);o.title=WINDOW_LABELS[k]+' · '+rangeLabel(p);return o;});
    opts.push(new Option('Un día…','daily'));
    if(customReady&&$('custom-control'))opts.push(new Option('Rango personalizado…','custom'));
    control.replaceChildren(...opts);control.value=opts.some(o=>o.value===prior)?prior:'last7';
  }
  const keyOf = p => [p.kind,p.start,p.end].join('-');
  function label(p) {
    if(p.kind==='monthly')return monthFormat.format(parseDate(p.start));
    if(p.kind==='daily')return dayFormat.format(parseDate(p.start));
    return dayFormat.format(parseDate(p.start))+' – '+dayFormat.format(parseDate(p.end));
  }
  function manifest(m) {
    check(obj(m)&&m.schemaVersion===1&&int(m.generation)&&obj(m.periods));
    const nextMethod=m.seriesMethodologyVersion===undefined?'v1':m.seriesMethodologyVersion;
    check(nextMethod==='v1'&&m.methodologyStart===undefined&&m.frequencyReference===undefined||nextMethod==='v2'&&m.methodologyStart===SAMPLE_START&&m.frequencyReference===undefined||nextMethod==='v3'&&m.methodologyStart===SAMPLE_START&&frequencyReference(m.frequencyReference));
    const list=Object.entries(m.periods);check(list.length<=500 && (m.generation>0 || !list.length));
    const periods=list.map(([key,e])=>{
      check(obj(e)&&typeof e.file==='string'&&ID.test(e.sha256||''));
      const match=FILE.exec(e.file);check(match);
      const p=period(e.period);check(keyOf(p)===key&&match[1]===p.kind&&match[2]===p.start&&match[3]===p.end&&match[4]===e.sha256);
      const url=new URL(e.file,base);check(url.origin===base.origin&&url.pathname===base.pathname+e.file&&!url.search&&!url.hash);
      const method=nextMethod!=='v1'&&p.start>=SAMPLE_START?nextMethod:'v1';
      check(!(nextMethod!=='v1'&&p.start<SAMPLE_START&&p.end>=SAMPLE_START),'Periodo mezcla dos métodos');
      check(validMethodRef(e,method,m.frequencyReference));
      return {key,p,url,digest:e.sha256,method,reference:method==='v3'?m.frequencyReference:undefined};
    }).sort((a,b)=>b.p.end.localeCompare(a.p.end)||KINDS[b.p.kind]-KINDS[a.p.kind]);
    windows={};windowError=false;windowAsOf=null;customReady=false;seriesMethod=nextMethod;seriesReference=m.frequencyReference;
    if(temporal&&m.windows!==undefined){
      try{
        const w=m.windows;check(obj(w)&&obj(w.periods)&&ID.test(w.inputDigest||''));check(validMethodRef(w,seriesMethod,seriesReference));const asOf=isoDate(parseDate(w.asOf));
        check(fixture||asOf<=todayMadrid());check(w.customRange===undefined||typeof w.customRange==='boolean');
        const result={};for(const [kind,e] of Object.entries(w.periods)){
          check(WINDOW_KINDS.has(kind)&&obj(e)&&typeof e.file==='string'&&ID.test(e.sha256||''));
          const match=WINDOW_FILE.exec(e.file),p=windowPeriod(e.period,asOf);check(match&&kind===p.kind&&kind===match[1]&&p.start===match[2]&&p.end===match[3]&&e.sha256===match[4]);
          const url=new URL(e.file,base);check(url.origin===base.origin&&url.pathname===base.pathname+e.file&&!url.search&&!url.hash);
          check(validMethodRef(e,seriesMethod,seriesReference));result[kind]={key:kind,p,url,digest:e.sha256,asOf,method:seriesMethod,reference:seriesReference};
        }
        windows=result;windowAsOf=asOf;customReady=w.customRange===true;
      }catch(e){windowError=true;}
    }
    return periods;
  }
  const equalRatio=(v,n,d)=>d===0?v===null:ratio(v)&&Math.abs(v-n/d)<.000002;
  function metrics(m,pd,v3=false) {
    check(obj(m)&&obj(m.quality)&&obj(m.punctuality)&&obj(m.headway));
    const q=m.quality,p=m.punctuality,h=m.headway;
    for(const k of ['scheduled','direct','nearArrival','missing','cancelled','skipped','noData','stale','implausible','invalidProvenance','cadenceCompleteDays','maxReceiptGapSeconds'])check(int(q[k]));
    check(q.nearArrival<=q.direct&&q.direct<=q.scheduled&&q.missing+q.cancelled+q.skipped<=q.scheduled);
    check(equalRatio(q.directCoverage,q.direct,q.scheduled)&&equalRatio(q.nearArrivalCoverage,q.nearArrival,q.scheduled));
    for(const k of ['early','onTime','late','late5','late10','eligible'])check(int(p[k]));
    check(p.eligible===q.nearArrival&&p.early+p.onTime+p.late===p.eligible&&p.late10<=p.late5&&p.late5<=p.late&&equalRatio(p.coverage,p.eligible,q.scheduled));
    check(typeof p.reliable==='boolean'&&(!p.reliable||(p.eligible>=30&&p.coverage>=.8&&(!pd||pd.complete))));
    for(const k of ['early','onTime','late','late5','late10'])
      check(p.reliable?equalRatio(p[k+'Ratio'],p[k],p.eligible):p[k+'Ratio']===null);
    for(const k of ['plannedPairs','usablePairs','above20pct','orderConflict','duplicatePlanned'])check(int(h[k]));
    check(h.above20pct<=h.usablePairs&&h.usablePairs<=h.plannedPairs&&equalRatio(h.coverage,h.usablePairs,h.plannedPairs));
    check(typeof h.reliable==='boolean'&&(!h.reliable||(h.usablePairs>=30&&h.coverage>=.8&&(!pd||pd.complete))));
    check(h.reliable?equalRatio(h.above20pctRatio,h.above20pct,h.usablePairs):h.above20pctRatio===null);
    for(const k of ['p90GapUpperSec','p90PlannedUpperSec'])check(h[k]===null || h.reliable&&int(h[k])&&h[k]>=60&&h[k]<=10800&&h[k]%60===0);
    if(v3){
      const a=m.advertisedHeadway,keys=['candidatePairs','referencePairs','usablePairs','aboveMax','notAboveMax','unknownReference','unknownForecast'];check(obj(a)&&keys.every(k=>int(a[k])));
      check(a.candidatePairs===a.referencePairs+a.unknownReference&&a.referencePairs===a.usablePairs+a.unknownForecast&&a.usablePairs===a.aboveMax+a.notAboveMax&&equalRatio(a.coverage,a.usablePairs,a.referencePairs)&&equalRatio(a.referenceCoverage,a.referencePairs,a.candidatePairs));
      check(typeof a.reliable==='boolean'&&(!a.reliable||(a.usablePairs>=30&&a.coverage>=.8&&a.referenceCoverage>=.8&&(!pd||pd.complete)))&& (a.reliable?equalRatio(a.aboveMaxRatio,a.aboveMax,a.usablePairs):a.aboveMaxRatio===null));
      const reasons=['service_day_not_verified','outside_new_reporting_series','line_direction_stop_scope_not_verified','missing_planned_interval','invalid_planned_interval','intervalo_indeterminado','inicio_especial','fin_especial','temporada_pendiente','seasonal_reference_not_verified','no_published_numeric_band','outside_or_ambiguous_published_band','cross_band_or_time_basis_uncertain','contiendas_scope_not_verified','extended_route_scope_not_verified','market_route_not_verified','historical_reference_not_enabled','duplicate_or_invalid_planned','outside_service_date'];
      for(const [k,allowed,expected] of [['unknownReferenceReasons',reasons,a.unknownReference],['unknownForecastReasons',['missing_or_invalid_two_forecasts'],a.unknownForecast],['referenceKinds',['recent_published','last_known_historical'],a.referencePairs]]){
        check(obj(a[k])&&Object.entries(a[k]).every(([key,v])=>allowed.includes(key)&&int(v))&&Object.values(a[k]).reduce((sum,v)=>sum+v,0)===expected);
      }
    }else check(m.advertisedHeadway===undefined);
    const o=m.occupancy;
    check(obj(o)&&int(o.eligibleReceiptSamples)&&int(o.knownReceiptSamples)&&int(o.conflicts)&&o.knownReceiptSamples+o.conflicts<=o.eligibleReceiptSamples&&o.eligibleReceiptSamples<=p.eligible&&equalRatio(o.availability,o.knownReceiptSamples,o.eligibleReceiptSamples)&&o.saturationPublishable===false&&obj(o.knownStates));
    for(const [key,n] of Object.entries(o.knownStates))check(OCCUPANCY_STATES.includes(key)&&int(n));
    const stateSum=Object.values(o.knownStates).reduce((a,b)=>a+b,0);
    // Producer intentionally masks the state histogram below 30 eligible
    // receipts. Preserve that gate and also require 30 known readings to show.
    check(o.eligibleReceiptSamples<MIN_SAMPLE?Object.keys(o.knownStates).length===0:stateSum===o.knownReceiptSamples);
    return m;
  }
  function artifact(a,e) {
    check(obj(a)&&a.schemaVersion===1&&a.methodologyVersion===e.method&&(!a.testOnly||fixture));
    const md=a.methodology,v3=a.methodologyVersion==='v3',v2=a.methodologyVersion!=='v1';
    check(obj(md)&&JSON.stringify(md.leadSeconds)==='[0,120]'&&md.unit==='scheduled_stop_passes'&&md.arrival==='last_direct_forecast_not_confirmed'&&md.outlierAbsSeconds===7200&&md.minimumSample===30&&md.minimumCoverage===.8&&md.headway==='consecutive_scheduled_same_exact_path_stop_sequence_day_both_forecasts'&&md.headwayHistogramBinSeconds===60&&md.headwayOverflowAboveSeconds===10800&&md.occupancy==='same_trip_receipt_deduplicated_not_vehicle_segment_measurement'&&md.timeBand==='scheduled_local_Madrid_time_later_pass_for_interval');
    check(v2?JSON.stringify(md.onTimeSeconds)==='[-60,180]'&&md.onTimeLowerInclusive===true&&md.onTimeUpperInclusive===false&&$('punctual-explanation')&&$('punctual-method'):JSON.stringify(md.onTimeSeconds)==='[-120,120]'&&md.onTimeLowerInclusive===undefined&&md.onTimeUpperInclusive===undefined);
    const ref=frequencyReference(e.reference);
    check(v3?ref&&sameFrequencyReference(a.frequencyReference,e.reference)&&sameFrequencyReference(md.advertisedFrequencyReference,e.reference)&&md.advertisedHeadway===ref.headway&&md.advertisedScope===ref.scope&&$('frequency-reference-note')&&$('frequency-method-title')&&$('frequency-method')&&$('frequency-table-link')?.querySelector('a'):a.frequencyReference===undefined&&md.advertisedFrequencyReference===undefined&&md.advertisedHeadway===undefined&&md.advertisedScope===undefined);
    check(obj(a.source)&&a.source.kind==='official_GTFS_RT_forecasts'&&ID.test(a.source.inputDigest||''));
    const window=RANGE_KINDS.has(e.p.kind),custom=e.p.kind==='custom',p=window?windowPeriod(a.period,e.asOf,custom?e.p:undefined):period(a.period);check(keyOf(p)===keyOf(e.p)&&p.expectedDays===e.p.expectedDays);
    if(custom)check(a.source.inputDigest===e.inputDigest);
    else{check(p.completeDays===e.p.completeDays&&p.complete===e.p.complete);if(window)check(JSON.stringify(p.availableDays)===JSON.stringify(e.p.availableDays)&&JSON.stringify(p.missingDays)===JSON.stringify(e.p.missingDays));}
    metrics(a.totals,window?p:undefined,v3);check(obj(a.quality)&&Object.entries(a.totals.quality).every(([k,v])=>a.quality[k]===v));
    check(obj(a.groups)&&Array.isArray(a.groups.lines)&&a.groups.lines.length<=300&&Array.isArray(a.groups.directions)&&a.groups.directions.length<=1000);
    let ids=new Set();
    for(const l of a.groups.lines){metrics(l,window?p:undefined,v3);check(str(l.id)&&str(l.code,80)&&str(l.label)&&!ids.has(l.id));ids.add(l.id);if(l.color!==undefined)check(/^#[a-fA-F0-9]{6}$/.test(l.color))}
    const directions=new Set();
    for(const d of a.groups.directions){metrics(d,window?p:undefined,v3);check(ids.has(d.routeId)&&str(d.headsign));const k=JSON.stringify([d.routeId,d.headsign]);check(!directions.has(k));directions.add(k)}
    check(Array.isArray(a.groups.timeBands)&&a.groups.timeBands.length<=BANDS.length);
    const bands=new Set();
    for(const b of a.groups.timeBands){metrics(b,window?p:undefined,v3);check(BANDS.includes(b.band)&&!bands.has(b.band));bands.add(b.band)}
    if(window){for(const m of [a.totals,...a.groups.lines,...a.groups.directions,...a.groups.timeBands])check(m.quality.cadenceCompleteDays<=p.completeDays&&(!p.completeDays?m.quality.scheduled===0:true));if(!p.completeDays)check(!a.groups.lines.length&&!a.groups.directions.length&&!a.groups.timeBands.length);}
    return a;
  }
  async function load(url,signal,maxBytes,cache,onResponse) {
    const response=await fetch(url,{signal,credentials:'omit',cache,redirect:'error',referrerPolicy:'no-referrer'});
    check(response.ok&&response.url===url.href,'No se pudo cargar el archivo');if(onResponse)onResponse(response);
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
    if(temporal){$('window-select').disabled=true;clearRange();}
    try{
      entries=manifest(json(await load(new URL('manifest.json',base),controller.signal,1024*1024,'no-cache')));if(token!==epoch)return;
      const days=entries.filter(e=>e.p.start>=SAMPLE_START&&(!temporal||e.p.kind==='daily'));
      $('period-select').replaceChildren(...(days.length?days.map(e=>new Option(temporal?shortFormat.format(parseDate(e.p.start)).replace(/\./g,''):label(e.p),e.key)):[new Option('Sin días disponibles')]));
      $('period-select').disabled=!days.length;
      clearTimeout(timeout);
      if(temporal){populateWindows();$('window-select').disabled=false;await selectWindow();}
      else if(days.length)await selectPeriod(days[0].key);
      else clear('Todavía no hay informes verificados. Puedes consultar los informes anteriores.');
    }catch(e){if(token!==epoch)return;clear('No hemos podido cargar los informes verificados.');$('period-select').replaceChildren(new Option('Informes no disponibles'));show('retry',true)}
    finally{clearTimeout(timeout)}
  }
  async function selectWindow(){
    const kind=$('window-select').value;show('day-control',kind==='daily');show('custom-control',kind==='custom');
    if(kind==='custom'){openCustom();return;}
    if(kind==='daily'){
      const key=$('period-select').value;if(entries.some(e=>e.key===key)){await selectPeriod(key);return}
      ++epoch;controller?.abort();clear('Aún no hay días disponibles.');clearRange();return;
    }
    const asOf=activeAsOf(),expected=expectedRange(kind,asOf);
    if(windows[kind]&&windowAsOf===asOf){await selectPeriod(kind);return}
    ++epoch;controller?.abort();clear(windowError?'No hemos podido verificar el resumen.':'Resumen pendiente de actualizar. Puedes consultar un día.');clearRange();
    show('occupancy-section',true);show('retry',true);
  }
  async function selectPeriod(key) {
    const entry=WINDOW_KINDS.has(key)?windows[key]:entries.find(x=>x.key===key);if(!entry)return;
    const token=++epoch;controller?.abort();controller=new AbortController();const timeout=setTimeout(()=>controller.abort(),10000);clear('Cargando periodo…');show('retry',false);
    if(temporal)clearRange();
    try{
      const bytes=await load(entry.url,controller.signal,2*1024*1024,'force-cache');
      check(globalThis.crypto?.subtle,'No se pudo verificar el archivo');
      const hash=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes))).map(x=>x.toString(16).padStart(2,'0')).join('');check(hash===entry.digest,'El archivo no supera la verificación');
      const a=artifact(json(bytes),entry);if(token!==epoch)return;
      displayArtifact(a);
    }catch(e){if(token!==epoch)return;clear('No hemos podido verificar los datos de este periodo.');show('retry',true)}
    finally{clearTimeout(timeout)}
  }
  function displayArtifact(a){
    current=a;
    if($('punctual-method')){
      text('punctual-method',a.methodologyVersion!=='v1'?'Hasta 1 minuto antes o menos de 3 minutos después del horario.':'Hasta 2 minutos antes o después del horario.');show('punctual-method',true);
    }
    if($('frequency-method-title')){const v3=a.methodologyVersion==='v3';text('frequency-title',v3?'¿Cumplen la frecuencia anunciada?':'¿Pasan con menos frecuencia?');text('frequency-method-title',v3?'¿Cómo se comprueba la frecuencia?':'¿Cuándo pasan con menos frecuencia?');text('frequency-method',v3?'Contamos si el tiempo estimado entre dos buses del mismo tramo supera el último máximo publicado para ese horario. Sin referencia o predicción, no cuenta.':'Cuando el tiempo entre dos buses supera en más de un 20 % el previsto. Si deben pasar cada 6 min, contamos más de 7 min y 12 s.');if(v3)$('frequency-table-link').querySelector('a').href=frequencyReference(a.frequencyReference).page;show('frequency-table-link',v3);}
    show('fixture-label',a.testOnly===true&&fixture);
    const window=RANGE_KINDS.has(a.period.kind);if(temporal){if(window)describeRange(a.period);else clearRange();}
    text('report-status',a.testOnly?'Datos simulados para esta prueba local, no son resultados reales.':window&&!a.period.completeDays?'Sin datos aún':'Periodo verificado');
    if(temporal&&!a.testOnly)$('report-status').classList.add('sr-only');
    if(window&&!a.period.completeDays){show('occupancy-section',true);if(keepScope)render(a);return}
    render(a);
  }
  function openCustom(){
    ++epoch;controller?.abort();clear('Elige las fechas.');clearRange();show('retry',false);
    const start=$('custom-start'),end=$('custom-end'),asOf=activeAsOf(),min=customMin(asOf),max=isoDate(daysFrom(asOf,-1));
    for(const input of [start,end]){input.min=min;input.max=max;input.disabled=min>max;}
    $('custom-apply').disabled=min>max;text('custom-error','');
    if(min>max){text('report-status','Aún no hay días cerrados.');return}
    if(!start.value||start.value<min||start.value>max)start.value=[min,expectedRange('last7',asOf).start].sort()[1];
    if(!end.value||end.value<start.value||end.value>max)end.value=max;
  }
  function customChanged(){
    ++epoch;controller?.abort();clear('Elige las fechas y consulta el informe.');clearRange();text('custom-error','');show('retry',false);$('custom-apply').disabled=$('custom-start').disabled||$('custom-end').disabled;
  }
  async function applyCustom(){
    if(!customReady||$('window-select').value!=='custom')return;
    text('custom-error','');let expected;const asOf=activeAsOf();
    try{expected=customExpected($('custom-start').value,$('custom-end').value,asOf);}
    catch(e){customChanged();text('custom-error','Elige fechas cerradas dentro del último año.');return;}
    const token=++epoch;controller?.abort();controller=new AbortController();const timeout=setTimeout(()=>controller.abort(),15000);
    clear('Cargando periodo…');clearRange();show('retry',false);$('custom-apply').disabled=true;
    try{
      const url=new URL('range',base);url.searchParams.set('start',expected.start);url.searchParams.set('end',expected.end);
      let digest,inputDigest;
      const bytes=await load(url,controller.signal,2*1024*1024,'no-store',response=>{digest=response.headers.get('X-Content-SHA256');inputDigest=response.headers.get('X-Input-Digest');check(ID.test(digest||'')&&ID.test(inputDigest||''));});
      check(globalThis.crypto?.subtle,'No se pudo verificar el archivo');
      const hash=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes))).map(x=>x.toString(16).padStart(2,'0')).join('');check(hash===digest,'El archivo no supera la verificación');
      const a=artifact(json(bytes),{p:{kind:'custom',...expected},asOf,inputDigest,method:seriesMethod,reference:seriesReference});if(token!==epoch)return;
      displayArtifact(a);
    }catch(e){if(token!==epoch)return;clear('No hemos podido verificar los datos de este periodo.');text('custom-error','Vuelve a intentarlo.');}
    finally{clearTimeout(timeout);if(token===epoch)$('custom-apply').disabled=false;}
  }
  function clear(status) {
    current=null;show('frequency-reference-note',false);show('frequency-table-link',false);if($('frequency-reference-note'))text('frequency-reference-note','');show('punctual-explanation',false);show('punctual-method',false);if($('punctual-explanation'))text('punctual-explanation','');if($('punctual-method'))text('punctual-method','');show('prediction-note',false);show('metric-coverage',false);show('fixture-label',false);$('report-status').classList.remove('sr-only');text('report-status',status);
    text('punctual-headline','Sin datos');show('punctual-chart',false);show('coverage-note',false);
    text('punctual-detail','');
    text('frequency-headline','Sin datos');show('frequency-chart',false);
    text('frequency-detail','');
    if(tenLayout)text('source-coverage','');
    text('occupancy-headline','Sin datos');text('occupancy-detail','');show('occupancy-chart',false);$('occupancy-chart').replaceChildren();show('occupancy-bar',false);$('occupancy-bar')?.replaceChildren();
    show('sample-distribution',false);$('sample-bands').replaceChildren();
    show('occupancy-section',false);show('line-occupancy-card',false);
    for(const id of ['punctual-sample-status','frequency-sample-status'])show(id,false);
    if(keepScope){
      $('line-select').replaceChildren(new Option(requestedLineLabel||'Todas las líneas',requestedLine));
      $('direction-select').replaceChildren(new Option(requestedDirection,requestedDirection));show('direction-control',!!requestedDirection);$('direction-select').disabled=true;
      text('scope-note','');show('scope-note',false);
    }else{$('line-select').replaceChildren(new Option('Todas las líneas',''));$('direction-select').replaceChildren();show('direction-control',false);}
    $('line-select').disabled=true;if(!scoped)lineMetrics(null);
  }
  // An eligible count below the reliable-coverage gate is still a real
  // descriptive sample. Never overwrite the source reliable flag or ratios.
  function punctualSample(p){
    return p.eligible>=MIN_SAMPLE?{onTimeRatio:p.onTime/p.eligible,earlyRatio:p.early/p.eligible,lateRatio:p.late/p.eligible,reliable:p.reliable}:null;
  }
  function frequencySample(h){
    return h.usablePairs>=MIN_SAMPLE?{share:h.above20pct/h.usablePairs,reliable:h.reliable}:null;
  }
  function roundedParts(p) {
    // Largest remainder keeps the three displayed whole percentages at exactly 100.
    const values=[p.onTimeRatio,p.earlyRatio,p.lateRatio].map(r=>r*100),parts=values.map(Math.floor);
    const order=values.map((v,i)=>[v-parts[i],i]).sort((a,b)=>b[0]-a[0]);
    const remainder=100-parts.reduce((a,b)=>a+b,0);for(let i=0;i<remainder;i++)parts[order[i][1]]++;
    return parts;
  }
  const cover=(n,d)=>d?percent(n/d):'Sin datos';
  const baseCount=(n,d)=>count(n)+' de '+count(d)+' · '+cover(n,d);
  function occupancySample(o){
    if(o.knownReceiptSamples<MIN_SAMPLE)return null;
    const groups=OCCUPANCY_GROUPS.map(([label,states])=>({label,n:states.reduce((total,k)=>total+(o.knownStates[k]||0),0)}));
    return {groups,known:o.knownReceiptSamples,eligible:o.eligibleReceiptSamples};
  }
  const sharePercent=(n,d)=>n>0&&n/d<.01?'<1 %':percent(n/d);
  function occupancyChart(container,sample){
    container.replaceChildren();
    const bar=$('occupancy-bar');bar?.replaceChildren();
    for(const [i,{label,n}] of sample.groups.entries()){
      const item=document.createElement('li'),name=document.createElement('span'),value=document.createElement('strong');
      name.textContent=label;value.textContent=sharePercent(n,sample.known);value.title=count(n)+' de '+count(sample.known)+' lecturas';value.setAttribute('aria-label',value.title+' · '+value.textContent);
      item.className='occupancy-'+i;item.style.setProperty('--share',(n/sample.known*100)+'%');item.append(name,value);container.append(item);
      if(bar){const segment=document.createElement('div');segment.className=item.className;segment.hidden=n===0;segment.style.width=(n/sample.known*100)+'%';bar.append(segment);}
    }
  }
  function renderOccupancy(o){
    // v1 occupancy describes selected receipts near stops, not whole journeys;
    // do not display a categorical percentage as service-level occupancy.
    show('occupancy-chart',false);show('occupancy-bar',false);
    $('occupancy-chart').replaceChildren();$('occupancy-bar')?.replaceChildren();
    text('occupancy-headline','Datos insuficientes');
    text('occupancy-detail','No cubren todo el recorrido.');
  }
  function renderDistribution(a){
    const tbody=$('sample-bands');tbody.replaceChildren();const v3=a.methodologyVersion==='v3';
    for(const b of [...a.groups.timeBands].sort((a,b)=>BANDS.indexOf(a.band)-BANDS.indexOf(b.band))){
      const tr=document.createElement('tr');
      for(const [i,v] of (citizen?[b.band,baseCount(b.punctuality.eligible,b.quality.scheduled),v3?baseCount(b.advertisedHeadway.usablePairs,b.advertisedHeadway.referencePairs):baseCount(b.headway.usablePairs,b.headway.plannedPairs)]:[b.band,baseCount(b.punctuality.eligible,b.quality.scheduled),baseCount(b.headway.usablePairs,b.headway.plannedPairs),baseCount(b.occupancy.knownReceiptSamples,b.occupancy.eligibleReceiptSamples)]).entries()){
        const cell=document.createElement(i===0?'th':'td');if(i===0)cell.scope='row';cell.textContent=v;tr.append(cell);
      }
      tbody.append(tr);
    }
    show('sample-distribution',tbody.children.length>0);
  }
  // Citizen-facing count: avoid rounding a nonzero/non-total result to
  // zero or ten. The chart retains the measured whole percentages.
  function tenHeadline(n,d,suffix,none,all){
    if(n===0)return none;
    if(n===d)return all;
    const scaled=n/d*10;
    if(scaled<.5)return 'Menos de 1/10 '+suffix;
    if(scaled>=9.5)return 'Casi todos '+suffix;
    const k=Math.round(scaled);
    return k+' de cada 10, '+suffix;
  }
  function frequencyHeadline(n,d){
    if(n===0)return 'Nunca en los datos';
    if(n===d)return 'Todas las veces';
    const scaled=n/d*10;
    if(scaled<.5)return 'Menos de 1 de cada 10';
    if(scaled>=9.5)return 'Casi todas las veces';
    return Math.round(scaled)+' de cada 10 veces';
  }
  function renderMetrics(m,enhanced){
    const p=m.punctuality,h=m.headway,q=m.quality,v3=current?.methodologyVersion==='v3',ad=v3?m.advertisedHeadway:null;
    const ps=p.reliable||enhanced?punctualSample(p):null,hs=v3?(ad.usablePairs>=MIN_SAMPLE?{share:ad.aboveMax/ad.usablePairs,reliable:ad.reliable}:null):(h.reliable||enhanced?frequencySample(h):null);
    if($('punctual-explanation')){text('punctual-explanation',current?.methodologyVersion!=='v1'?'A tiempo: hasta 1 min antes, menos de 3 min de retraso.':'A tiempo: hasta 2 min antes o después del horario.');show('punctual-explanation',!!ps);}
    if(citizen){text('prediction-note',p.reliable&&(v3?ad.reliable&&ad.coverage===1&&ad.referenceCoverage===1:h.reliable)?'Según las predicciones de AUVASA':'Predicciones de AUVASA · datos parciales');show('prediction-note',true);}
    if(tenLayout){
      show('metric-coverage',true);
      text('source-coverage',count(q.direct)+' de '+count(q.scheduled)+' pasos previstos tenían predicción directa ('+cover(q.direct,q.scheduled)+').');
    }
    text('coverage-note',tenLayout?count(p.eligible)+' de '+count(q.scheduled)+' pasos previstos tenían una predicción suficientemente reciente ('+cover(p.eligible,q.scheduled)+').':citizen?count(p.eligible)+' de '+count(q.scheduled)+' pasos con datos':count(p.eligible)+' de '+count(q.scheduled)+' pasos estimados · '+cover(p.eligible,q.scheduled)+(scoped&&ps&&!ps.reliable?' · muestra parcial':''));
    show('coverage-note',true);
    if(ps){
      const parts=roundedParts(ps);
      text('punctual-headline',tenLayout?tenHeadline(p.early+p.late,p.eligible,'fuera de hora','Ninguno fuera de hora','Todos fuera de hora'):parts[0]+' % a tiempo'+(citizen||ps.reliable?'':' · muestra'));
      for(const [i,name] of ['on-time','early','late'].entries()){text(name+'-value',parts[i]+'%');$(name+'-bar').style.width=([ps.onTimeRatio,ps.earlyRatio,ps.lateRatio][i]*100)+'%'}
      show('punctual-chart',true);show('punctual-sample-status',!scoped&&!ps.reliable);
      text('punctual-sample-status','Muestra parcial, no todo el servicio.');
      text('punctual-detail',scoped?'':count(p.late5)+' estimaciones con 5 min o más de retraso.');
    }else{text('punctual-headline',enhanced?'Pocos datos':'No concluyente');text('punctual-detail',scoped?'':count(p.eligible)+' estimaciones válidas.');show('punctual-chart',false);show('punctual-sample-status',false)}
    if(v3){
      const haveReference=ad.referencePairs>0;
      const referenceLink=document.createElement('a');referenceLink.href=frequencyReference(current.frequencyReference).page;referenceLink.textContent='Frecuencias de referencia';
      $('frequency-reference-note').replaceChildren(referenceLink);show('frequency-reference-note',true);
      const old=ad.referenceKinds.last_known_historical||0,recent=ad.referenceKinds.recent_published||0;
      const years=[old?count(old)+' de 2020':'',recent?count(recent)+' de 2026':''].filter(Boolean).join(' y ');
      text('frequency-detail',count(ad.candidatePairs)+' casos posibles: '+count(ad.referencePairs)+' con referencia aplicable, '+count(ad.usablePairs)+' con dos predicciones válidas, '+count(ad.unknownReference)+' sin referencia aplicable y '+count(ad.unknownForecast)+' sin datos válidos suficientes.'+(years?' Referencias: '+years+'.':''));
      if(hs){
        const n=ad.aboveMax,d=ad.usablePairs,x=n/d*10;
        text('frequency-headline',n===0?'Ninguno por encima':n===d?'Todos por encima':x<.5?'Menos de 1 de cada 10, no':x>=9.5?'Casi todos, no':Math.round(x)+' de cada 10, no');
        const long=Math.round(hs.share*100);
        text('interval-ok-label',(hs.share>0&&hs.share<.01?'>99 %':hs.share<1&&hs.share>.99?'<1 %':(100-long)+' %')+' resto');
        text('interval-long-label',(hs.share>0&&hs.share<.01?'<1 %':hs.share<1&&hs.share>.99?'>99 %':long+' %')+' más tiempo del anunciado');
        $('interval-ok').style.width=((1-hs.share)*100)+'%';$('interval-long').style.width=(hs.share*100)+'%';show('frequency-chart',true);
      }else{text('frequency-headline',!ad.candidatePairs?'Sin datos':!haveReference?'Sin referencia aplicable':'Datos insuficientes');show('frequency-chart',false);}
      show('frequency-sample-status',false);
    }else{
      show('frequency-reference-note',false);
    if(hs){
      text('frequency-headline',tenLayout?frequencyHeadline(h.above20pct,h.usablePairs):citizen?percent(hs.share)+' demasiado separados':percent(hs.share)+' de intervalos demasiado largos'+(hs.reliable?'':' · muestra'));
      if(tenLayout){
        const long=Math.round(hs.share*100);
        text('interval-ok-label',(hs.share>0&&hs.share<.01?'>99 %':hs.share<1&&hs.share>.99?'<1 %':(100-long)+' %')+' resto');
        text('interval-long-label',(hs.share>0&&hs.share<.01?'<1 %':hs.share<1&&hs.share>.99?'>99 %':long+' %')+' más tiempo del previsto');
      }
      $('interval-ok').style.width=((1-hs.share)*100)+'%';$('interval-long').style.width=(hs.share*100)+'%';show('frequency-chart',true);
      show('frequency-sample-status',!scoped&&!hs.reliable);text('frequency-sample-status','Muestra parcial, no todo el servicio.');
      text('frequency-detail',tenLayout?count(h.usablePairs)+' de '+count(h.plannedPairs)+' comparaciones entre pasos consecutivos previstos pudieron hacerse ('+cover(h.usablePairs,h.plannedPairs)+').':citizen?count(h.usablePairs)+' de '+count(h.plannedPairs)+' comparaciones con datos':count(h.usablePairs)+' de '+count(h.plannedPairs)+' intervalos estimados · '+cover(h.usablePairs,h.plannedPairs)+(scoped&&!hs.reliable?' · muestra parcial':''));
    }else{text('frequency-headline',enhanced?'Pocos datos':'No concluyente');text('frequency-detail',tenLayout?count(h.usablePairs)+' de '+count(h.plannedPairs)+' comparaciones entre pasos consecutivos previstos pudieron hacerse ('+cover(h.usablePairs,h.plannedPairs)+').':citizen?count(h.usablePairs)+' de '+count(h.plannedPairs)+' comparaciones con datos':count(h.usablePairs)+' de '+count(h.plannedPairs)+' intervalos comparables · '+cover(h.usablePairs,h.plannedPairs));show('frequency-chart',false);show('frequency-sample-status',false)}
    }
    show('occupancy-section',enhanced);show('line-occupancy-card',enhanced);
    if(enhanced)renderOccupancy(m.occupancy);
  }
  function render(a){
    const sorted=[...a.groups.lines].sort((a,b)=>a.code.localeCompare(b.code,'es',{numeric:true}));
    const options=sorted.map(l=>new Option(l.label.startsWith('Línea '+l.code)?l.label:l.code+' · '+l.label,l.id));
    if(scoped)options.unshift(new Option('Todas las líneas',''));
    if(keepScope&&requestedLine&&!sorted.some(l=>l.id===requestedLine))options.push(new Option(requestedLineLabel+' · sin datos',requestedLine));
    $('line-select').replaceChildren(...(options.length?options:[new Option('Aún no hay líneas verificadas')]));$('line-select').disabled=!sorted.length;
    if(!scoped){renderMetrics(a.totals,RANGE_KINDS.has(a.period.kind)||a.period.start>=SAMPLE_START);if(RANGE_KINDS.has(a.period.kind)||a.period.start>=SAMPLE_START)renderDistribution(a);}
    if(keepScope){
      $('line-select').value=requestedLine;
      $('line-select').disabled=!sorted.length&&!requestedLine;
      renderRetainedScope();
    }else renderLine();
  }
  function scopeNotice(message){
    text('scope-note',message);show('scope-note',!!message);
  }
  // Selection is intent, independent of the currently loaded period.
  // Route IDs and exact headsigns are the validated aggregate keys.
  function renderRetainedScope(){
    if(!current)return;
    const line=current.groups.lines.find(l=>l.id===requestedLine);
    if(line)requestedLineLabel=$('line-select').selectedOptions[0].textContent;
    const directions=line?current.groups.directions.filter(d=>d.routeId===line.id):[];
    const chosen=directions.find(d=>d.headsign===requestedDirection);
    const missingDirection=!!requestedDirection&&!chosen;
    const opts=[new Option('Todos los sentidos',''),...directions.map(d=>new Option(d.headsign,d.headsign))];
    if(missingDirection)opts.push(new Option(requestedDirection+' · sin datos',requestedDirection));
    $('direction-select').replaceChildren(...opts);$('direction-select').value=requestedDirection;
    $('direction-select').disabled=!line;
    show('direction-control',directions.length>1||!!requestedDirection);
    if(requestedLine&&!line){
      scopeNotice('Sin datos para esta línea.');show('punctual-explanation',false);show('frequency-reference-note',false);
      show('prediction-note',false);show('metric-coverage',false);show('sample-distribution',false);
      $('sample-bands').replaceChildren();
      for(const id of ['punctual-headline','frequency-headline','occupancy-headline'])text(id,'Sin datos');
      for(const id of ['punctual-chart','frequency-chart','occupancy-chart','occupancy-bar','punctual-sample-status','frequency-sample-status'])show(id,false);
      for(const id of ['punctual-detail','coverage-note','frequency-detail','source-coverage','occupancy-detail'])text(id,'');
      show('occupancy-section',RANGE_KINDS.has(current.period.kind)||current.period.start>=SAMPLE_START);
      return;
    }
    if(!requestedLine&&!current.groups.lines.length&&RANGE_KINDS.has(current.period.kind)&&!current.period.completeDays){
      scopeNotice('');return;
    }
    scopeNotice(missingDirection?'Sin datos en este sentido. Se muestran todos.':'');
    renderScope(chosen||line||null);
  }
  function renderLine(event){
    if(keepScope){
      if(event){
        requestedLine=$('line-select').value;requestedLineLabel=requestedLine?$('line-select').selectedOptions[0].textContent:'';requestedDirection='';
        // Once the user chooses another scope, don't offer a stale missing line.
        for(const option of [...$('line-select').options])if(option.value&&option.value!==requestedLine&&!current.groups.lines.some(l=>l.id===option.value))option.remove();
      }
      renderRetainedScope();return;
    }
    const line=current?.groups.lines.find(l=>l.id===$('line-select').value);
    const options=line?current.groups.directions.filter(d=>d.routeId===line.id):[];
    $('direction-select').replaceChildren(new Option('Todos los sentidos',''),...options.map((d,i)=>new Option(d.headsign,String(i))));
    show('direction-control',options.length>1);
    if(scoped){renderScope(line||null);}else lineMetrics(line||null);
  }
  function renderDirection(){
    if(keepScope){requestedDirection=$('direction-select').value;renderRetainedScope();return;}
    const line=current?.groups.lines.find(l=>l.id===$('line-select').value);if(!line){if(scoped)renderScope(null);else lineMetrics(null);return}
    const options=current.groups.directions.filter(d=>d.routeId===line.id),v=$('direction-select').value,m=v===''?line:options[Number(v)]||line;
    if(scoped)renderScope(m);else lineMetrics(m);
  }
  function renderScope(m){
    if(!current)return;
    const enhanced=RANGE_KINDS.has(current.period.kind)||current.period.start>=SAMPLE_START,selected=m||current.totals;
    renderMetrics(selected,enhanced);
    // Payload includes only network-wide time bands, never a line×time intersection.
    if(!m&&enhanced)renderDistribution(current);else{show('sample-distribution',false);$('sample-bands').replaceChildren();}
  }
  // Cached pre-update markup still has the old line cards. Avoid breaking it
  // during the HTML/JS cache transition. New markup only renders the shared graphs.
  function lineMetricText(sample,value,enhanced){
    return sample?percent(value):enhanced?'Pocos datos':'No concluyente';
  }
  function lineMetrics(m){
    const p=m&&m.punctuality,h=m&&m.headway,o=m&&m.occupancy;
    const enhanced=current?.period.start>=SAMPLE_START;
    const ps=m&&(p.reliable||enhanced)&&punctualSample(p),hs=m&&(h.reliable||enhanced)&&frequencySample(h),os=m&&enhanced&&occupancySample(o);
    text('line-punctual',m?lineMetricText(ps,ps?.onTimeRatio,enhanced):'Sin datos');
    text('line-frequency',m?lineMetricText(hs,hs?.share,enhanced):'Sin datos');
    text('line-punctual-detail',m?baseCount(p.eligible,m.quality.scheduled)+' pasos estimados'+(ps&&!ps.reliable?' · muestra parcial':''):'');
    text('line-frequency-detail',m?baseCount(h.usablePairs,h.plannedPairs)+' intervalos estimados'+(hs&&!hs.reliable?' · muestra parcial':''):'');
    text('line-occupancy',m?'Datos insuficientes':'Sin datos');
    text('line-occupancy-detail',m?'No cubren todo el recorrido.':'');
  }
  $('period-select').addEventListener('change',()=>selectPeriod($('period-select').value));
  $('window-select')?.addEventListener('change',selectWindow);
  $('custom-start')?.addEventListener('change',customChanged);$('custom-end')?.addEventListener('change',customChanged);$('custom-apply')?.addEventListener('click',applyCustom);
  $('line-select').addEventListener('change',renderLine);$('direction-select').addEventListener('change',renderDirection);
  $('retry').addEventListener('click',init);
  $('method-link')?.addEventListener('click',()=>$('methodology').open=true);
  init();
})();
