import copy,hashlib,http.server,json,pathlib,threading,sys,urllib.parse,tempfile,os
from playwright.sync_api import sync_playwright
# All values below are synthetic aggregate fixture data, never served by the live page.
ROOT=pathlib.Path(__file__).resolve().parents[1]
OUT=pathlib.Path(os.environ.get('VALLABUS_REPORT_QA_DIR',tempfile.mkdtemp(prefix='vallabus-report-browser-')))
base_artifact=json.loads('{"groups":{"directions":[{"headsign":"Centro","headway":{"above20pct":6,"above20pctRatio":0.083333,"coverage":0.923077,"duplicatePlanned":0,"orderConflict":0,"p90GapUpperSec":600,"p90PlannedUpperSec":600,"plannedPairs":78,"reliable":true,"usablePairs":72},"occupancy":{"availability":1.0,"conflicts":0,"eligibleReceiptSamples":76,"knownReceiptSamples":76,"knownStates":{"EMPTY":38,"FULL":38},"saturationPublishable":false},"punctuality":{"coverage":0.95,"early":2,"earlyRatio":0.026316,"eligible":76,"late":6,"late10":2,"late10Ratio":0.026316,"late5":4,"late5Ratio":0.052632,"lateRatio":0.078947,"onTime":68,"onTimeRatio":0.894737,"reliable":true},"quality":{"cadenceCompleteDays":1,"cancelled":0,"direct":78,"directCoverage":0.975,"implausible":0,"invalidProvenance":0,"maxReceiptGapSeconds":60,"missing":2,"nearArrival":76,"nearArrivalCoverage":0.95,"noData":0,"scheduled":80,"skipped":0,"stale":2},"routeId":"R1"}],"lines":[{"code":"1","color":"#112233","headway":{"above20pct":6,"above20pctRatio":0.083333,"coverage":0.923077,"duplicatePlanned":0,"orderConflict":0,"p90GapUpperSec":600,"p90PlannedUpperSec":600,"plannedPairs":78,"reliable":true,"usablePairs":72},"id":"R1","label":"Centro","occupancy":{"availability":1.0,"conflicts":0,"eligibleReceiptSamples":76,"knownReceiptSamples":76,"knownStates":{"EMPTY":38,"FULL":38},"saturationPublishable":false},"punctuality":{"coverage":0.95,"early":2,"earlyRatio":0.026316,"eligible":76,"late":6,"late10":2,"late10Ratio":0.026316,"late5":4,"late5Ratio":0.052632,"lateRatio":0.078947,"onTime":68,"onTimeRatio":0.894737,"reliable":true},"quality":{"cadenceCompleteDays":1,"cancelled":0,"direct":78,"directCoverage":0.975,"implausible":0,"invalidProvenance":0,"maxReceiptGapSeconds":60,"missing":2,"nearArrival":76,"nearArrivalCoverage":0.95,"noData":0,"scheduled":80,"skipped":0,"stale":2}}],"neighborhoods":[{"headway":{"above20pct":3,"above20pctRatio":0.083333,"coverage":0.923077,"duplicatePlanned":0,"orderConflict":0,"p90GapUpperSec":600,"p90PlannedUpperSec":600,"plannedPairs":39,"reliable":true,"usablePairs":36},"name":"Centro","occupancy":{"availability":null,"conflicts":0,"eligibleReceiptSamples":0,"knownReceiptSamples":0,"knownStates":{},"saturationPublishable":false},"punctuality":{"coverage":0.95,"early":1,"earlyRatio":0.026316,"eligible":38,"late":3,"late10":1,"late10Ratio":0.026316,"late5":2,"late5Ratio":0.052632,"lateRatio":0.078947,"onTime":34,"onTimeRatio":0.894737,"reliable":true},"quality":{"cadenceCompleteDays":1,"cancelled":0,"direct":39,"directCoverage":0.975,"implausible":0,"invalidProvenance":0,"maxReceiptGapSeconds":60,"missing":1,"nearArrival":38,"nearArrivalCoverage":0.95,"noData":0,"scheduled":40,"skipped":0,"stale":1}},{"headway":{"above20pct":3,"above20pctRatio":0.083333,"coverage":0.923077,"duplicatePlanned":0,"orderConflict":0,"p90GapUpperSec":600,"p90PlannedUpperSec":600,"plannedPairs":39,"reliable":true,"usablePairs":36},"name":"Otro barrio","occupancy":{"availability":null,"conflicts":0,"eligibleReceiptSamples":0,"knownReceiptSamples":0,"knownStates":{},"saturationPublishable":false},"punctuality":{"coverage":0.95,"early":1,"earlyRatio":0.026316,"eligible":38,"late":3,"late10":1,"late10Ratio":0.026316,"late5":2,"late5Ratio":0.052632,"lateRatio":0.078947,"onTime":34,"onTimeRatio":0.894737,"reliable":true},"quality":{"cadenceCompleteDays":1,"cancelled":0,"direct":39,"directCoverage":0.975,"implausible":0,"invalidProvenance":0,"maxReceiptGapSeconds":60,"missing":1,"nearArrival":38,"nearArrivalCoverage":0.95,"noData":0,"scheduled":40,"skipped":0,"stale":1}}],"timeBands":[{"band":"05–10","headway":{"above20pct":6,"above20pctRatio":null,"coverage":0.823529,"duplicatePlanned":0,"orderConflict":0,"p90GapUpperSec":null,"p90PlannedUpperSec":null,"plannedPairs":34,"reliable":false,"usablePairs":28},"occupancy":{"availability":1.0,"conflicts":0,"eligibleReceiptSamples":32,"knownReceiptSamples":32,"knownStates":{"EMPTY":16,"FULL":16},"saturationPublishable":false},"punctuality":{"coverage":0.888889,"early":2,"earlyRatio":0.0625,"eligible":32,"late":6,"late10":2,"late10Ratio":0.0625,"late5":4,"late5Ratio":0.125,"lateRatio":0.1875,"onTime":24,"onTimeRatio":0.75,"reliable":true},"quality":{"cadenceCompleteDays":1,"cancelled":0,"direct":34,"directCoverage":0.944444,"implausible":0,"invalidProvenance":0,"maxReceiptGapSeconds":60,"missing":2,"nearArrival":32,"nearArrivalCoverage":0.888889,"noData":0,"scheduled":36,"skipped":0,"stale":2}},{"band":"10–16","headway":{"above20pct":0,"above20pctRatio":0.0,"coverage":1.0,"duplicatePlanned":0,"orderConflict":0,"p90GapUpperSec":600,"p90PlannedUpperSec":600,"plannedPairs":44,"reliable":true,"usablePairs":44},"occupancy":{"availability":1.0,"conflicts":0,"eligibleReceiptSamples":44,"knownReceiptSamples":44,"knownStates":{"EMPTY":22,"FULL":22},"saturationPublishable":false},"punctuality":{"coverage":1.0,"early":0,"earlyRatio":0.0,"eligible":44,"late":0,"late10":0,"late10Ratio":0.0,"late5":0,"late5Ratio":0.0,"lateRatio":0.0,"onTime":44,"onTimeRatio":1.0,"reliable":true},"quality":{"cadenceCompleteDays":1,"cancelled":0,"direct":44,"directCoverage":1.0,"implausible":0,"invalidProvenance":0,"maxReceiptGapSeconds":60,"missing":0,"nearArrival":44,"nearArrivalCoverage":1.0,"noData":0,"scheduled":44,"skipped":0,"stale":0}}]},"methodology":{"arrival":"last_direct_forecast_not_confirmed","headway":"consecutive_scheduled_same_exact_path_stop_sequence_day_both_forecasts","headwayHistogramBinSeconds":60,"headwayOverflowAboveSeconds":10800,"leadSeconds":[0,120],"minimumCoverage":0.8,"minimumSample":30,"occupancy":"same_trip_receipt_deduplicated_not_vehicle_segment_measurement","onTimeSeconds":[-120,120],"outlierAbsSeconds":7200,"timeBand":"scheduled_local_Madrid_time_later_pass_for_interval","unit":"scheduled_stop_passes"},"methodologyVersion":"v1","period":{"complete":true,"completeDays":1,"end":"2026-12-29","expectedDays":1,"kind":"daily","missingDays":[],"start":"2026-12-29"},"quality":{"cadenceCompleteDays":1,"cancelled":0,"direct":78,"directCoverage":0.975,"implausible":0,"invalidProvenance":0,"maxReceiptGapSeconds":60,"missing":2,"nearArrival":76,"nearArrivalCoverage":0.95,"noData":0,"scheduled":80,"skipped":0,"stale":2},"schemaVersion":1,"source":{"inputDigest":"c95b90a426a5fb2268521b122e2c7e07904470111a1f5551ed87214bb888c9e1","kind":"official_GTFS_RT_forecasts"},"testOnly":true,"totals":{"headway":{"above20pct":6,"above20pctRatio":0.083333,"coverage":0.923077,"duplicatePlanned":0,"orderConflict":0,"p90GapUpperSec":600,"p90PlannedUpperSec":600,"plannedPairs":78,"reliable":true,"usablePairs":72},"occupancy":{"availability":1.0,"conflicts":0,"eligibleReceiptSamples":76,"knownReceiptSamples":76,"knownStates":{"EMPTY":38,"FULL":38},"saturationPublishable":false},"punctuality":{"coverage":0.95,"early":2,"earlyRatio":0.026316,"eligible":76,"late":6,"late10":2,"late10Ratio":0.026316,"late5":4,"late5Ratio":0.052632,"lateRatio":0.078947,"onTime":68,"onTimeRatio":0.894737,"reliable":true},"quality":{"cadenceCompleteDays":1,"cancelled":0,"direct":78,"directCoverage":0.975,"implausible":0,"invalidProvenance":0,"maxReceiptGapSeconds":60,"missing":2,"nearArrival":76,"nearArrivalCoverage":0.95,"noData":0,"scheduled":80,"skipped":0,"stale":2}}}')
cases={}
def build(a,corrupt=False):
 b=json.dumps(a,ensure_ascii=False,sort_keys=True,separators=(',',':')).encode();digest=hashlib.sha256(b).hexdigest();p=a['period'];key=f"{p['kind']}-{p['start']}-{p['end']}";path=f'periods/{key}-{digest}.json'
 return {'schemaVersion':1,'generation':1,'periods':{key:{'file':path,'sha256':digest,'period':p}}},path,b+(b' ' if corrupt else b'')
a=copy.deepcopy(base_artifact);l=copy.deepcopy(a['groups']['lines'][0]);l.update(id='R2',code='2',label='Prueba dos');l['punctuality'].update(early=10,onTime=38,late=28,late5=10,late10=4,earlyRatio=10/76,onTimeRatio=.5,lateRatio=28/76,late5Ratio=10/76,late10Ratio=4/76)
a['groups']['lines'].append(l);direction=copy.deepcopy(a['groups']['directions'][0]);direction.update(routeId='R2',headsign='Otro destino');a['groups']['directions'].append(direction);direction2=copy.deepcopy(direction);direction2['headsign']='Sentido contrario';direction2['punctuality']=copy.deepcopy(l['punctuality']);a['groups']['directions'].append(direction2)
cases['reliable']=build(a)
un=copy.deepcopy(a)
for m in [un['totals'],*un['groups']['lines'],*un['groups']['directions']]:
 m['punctuality']['reliable']=False
 for k in ['early','onTime','late','late5','late10']:m['punctuality'][k+'Ratio']=None
 m['headway']['reliable']=False;m['headway']['above20pctRatio']=None;m['headway']['p90GapUpperSec']=None;m['headway']['p90PlannedUpperSec']=None
cases['unreliable']=build(un)
wrong=copy.deepcopy(a);wrong['methodologyVersion']='v999';cases['wrongversion']=build(wrong)
wrong=copy.deepcopy(a);wrong['totals']['punctuality']['onTime']=100;cases['badnumerator']=build(wrong)
wrong=copy.deepcopy(a);wrong['totals']['quality']['nearArrivalCoverage']=0.2;cases['badcoverage']=build(wrong)
cases['corrupt']=build(a,True)
bad=copy.deepcopy(cases['reliable'][0]);next(iter(bad['periods'].values()))['file']='../private.json';cases['traversal']=(bad,'none',b'')
cases['empty']=({'schemaVersion':1,'generation':0,'periods':{}},'none',b'')
other=copy.deepcopy(a);other['period'].update(start='2026-12-30',end='2026-12-30')
other['totals']['punctuality']=copy.deepcopy(l['punctuality'])
m2,p2,b2=build(other);m1,p1,b1=cases['reliable'];multi_manifest={'schemaVersion':1,'generation':2,'periods':m1['periods']|m2['periods']};multi_files={p1:b1,p2:b2}

class H(http.server.SimpleHTTPRequestHandler):
 mode='empty'
 def __init__(self,*args,**kwargs):super().__init__(*args,directory=str(ROOT),**kwargs)
 def log_message(self,*a):pass
 def do_GET(self):
  p=urllib.parse.urlsplit(self.path).path
  if p=='/informes/':
   b=(ROOT/'informes/index.html').read_text();b=b if self.mode.startswith('production') else b.replace('<html lang="es">','<html lang="es" data-report-fixture="true">');return self.send(b.encode(),'text/html')
  if p.startswith('/informes/fixture-public/'):
   if self.mode=='multi':
    if p.endswith('/manifest.json'):return self.send(json.dumps(multi_manifest).encode(),'application/json')
    for key,value in multi_files.items():
     if p.endswith('/'+key):return self.send(value,'application/json')
   m,path,b=cases.get(self.mode,cases['empty'])
   if p.endswith('/manifest.json'):
    if self.mode=='error':self.send_error(500);return
    return self.send(json.dumps(m).encode(),'application/json')
   if p.endswith('/'+path):return self.send(b,'application/json')
  return super().do_GET()
 def send(self,b,ctype):
  self.send_response(200);self.send_header('Content-Type',ctype);self.send_header('Content-Length',str(len(b)));self.end_headers();self.wfile.write(b)
server=http.server.ThreadingHTTPServer(('127.0.0.1',0),H);threading.Thread(target=server.serve_forever,daemon=True).start();url=f'http://127.0.0.1:{server.server_port}/informes/';OUT.mkdir(exist_ok=True)
with sync_playwright() as pw:
 browser=pw.chromium.launch(channel='chrome',headless=True,args=['--disable-background-networking'])
 for mode in ['empty','reliable','unreliable','corrupt','traversal','error','wrongversion','badnumerator','badcoverage']:
  H.mode=mode;ctx=browser.new_context(viewport={'width':390,'height':844});page=ctx.new_page();requests=[];errors=[]
  page.on('request',lambda r:requests.append(r.url));page.on('pageerror',lambda e:errors.append(str(e)))
  page.route('**/*',lambda route:route.continue_() if route.request.url.startswith(url.split('/informes/')[0]) else route.abort())
  page.goto(url);page.wait_for_function("!document.getElementById('report-status').textContent.startsWith('Cargando')")
  status=page.locator('#report-status').inner_text();headline=page.locator('#punctual-headline').inner_text()
  assert not errors,errors
  if mode=='reliable':
   assert '89 %' in headline,headline;assert page.locator('#fixture-label').is_visible();assert page.locator('#punctual-chart').is_visible();assert page.locator('#line-select').is_enabled()
   page.locator('#line-select').focus();assert page.evaluate("document.activeElement.id === 'line-select'");page.locator('#line-select').press('ArrowDown');page.locator('#line-select').press('Enter');page.locator('#line-select').select_option('R2')
   assert '50' in page.locator('#line-punctual').inner_text();assert page.locator('#direction-control').is_visible()
   page.locator('#direction-select').select_option('0');assert '89' in page.locator('#line-punctual').inner_text()
   page.locator('#direction-select').select_option('1');assert '50' in page.locator('#line-punctual').inner_text()
   assert page.locator('#line-select option').count()==2
   page.screenshot(path=str(OUT/'reliable-390.png'),full_page=True)
   page.set_viewport_size({'width':320,'height':844});assert page.evaluate('document.documentElement.scrollWidth <= innerWidth');page.screenshot(path=str(OUT/'reliable-320.png'),full_page=True)

  elif mode=='unreliable':assert headline=='No concluyente' and not page.locator('#punctual-chart').is_visible()
  elif mode=='empty':
   assert 'Todavía no hay' in status and page.locator('#line-select').is_disabled()
   page.screenshot(path=str(OUT/'empty-390.png'),full_page=True)

  else:assert 'No hemos podido' in status and not page.locator('#punctual-chart').is_visible()
  assert all(r.startswith(url.split('/informes/')[0]) for r in requests)
  data=[r for r in requests if '/fixture-public/' in r];assert len(data)==(2 if mode in ('reliable','unreliable','corrupt','wrongversion','badnumerator','badcoverage') else 1),(mode,data)
  assert page.locator('.archive-list a').count()==8
  assert [x.get_attribute('href') for x in page.locator('.archive-list a').all()]==['/informes/'+x+'/' for x in ['may25','abr25','mar25','feb25','ene25','dic24','nov24','oct24']]
  print(mode,repr(status),'data requests',len(data),'errors',len(errors));ctx.close()
 for mode in ['empty','reliable']:
  H.mode=mode;ctx=browser.new_context(viewport={'width':1280,'height':900});page=ctx.new_page();page.route('**/*',lambda route:route.continue_() if route.request.url.startswith(url.split('/informes/')[0]) else route.abort());page.goto(url);page.wait_for_function("!document.getElementById('report-status').textContent.startsWith('Cargando')");assert page.evaluate('document.documentElement.scrollWidth <= innerWidth');assert page.locator('h1').count()==1
  page.screenshot(path=str(OUT/(mode+'-1280.png')),full_page=False);page.locator('#line-title').scroll_into_view_if_needed();page.screenshot(path=str(OUT/(mode+'-1280-line.png')),full_page=False);ctx.close()
 H.mode='multi';ctx=browser.new_context(viewport={'width':390,'height':844});page=ctx.new_page();datareq=[]
 page.on('request',lambda r:datareq.append(r.url) if '/fixture-public/' in r.url else None)
 page.route('**/*',lambda route:route.continue_() if route.request.url.startswith(url.split('/informes/')[0]) else route.abort())
 page.goto(url);page.wait_for_function("!document.getElementById('report-status').textContent.startsWith('Cargando')")
 assert '50 %' in page.locator('#punctual-headline').inner_text();page.locator('#period-select').select_option('daily-2026-12-29-2026-12-29');page.wait_for_function("document.getElementById('punctual-headline').textContent.includes('89 %')")
 assert len(datareq)==3;ctx.close()
 # Production mode: only exact remote manifest URL, no loopback fixture; empty accepted.
 H.mode='production-empty';ctx=browser.new_context(viewport={'width':390,'height':844});page=ctx.new_page();seen=[]
 def route_prod(route):
  req=route.request.url
  if req=='https://datos.vallabus.com/informes/manifest.json':seen.append(req);route.fulfill(status=200,content_type='application/json',headers={'Access-Control-Allow-Origin':'*'},body=json.dumps(cases['empty'][0]))
  elif req.startswith(url.split('/informes/')[0]):route.continue_()
  else:raise AssertionError(req)
 page.route('**/*',route_prod);page.goto(url);page.wait_for_function("!document.getElementById('report-status').textContent.startsWith('Cargando')");assert len(seen)==1 and not page.locator('#fixture-label').is_visible() and 'Todavía no hay' in page.locator('#report-status').inner_text();ctx.close()
 # The same valid digest and future-free date from the live URL must reject testOnly.
 H.mode='production-reliable';ctx=browser.new_context(viewport={'width':390,'height':844});page=ctx.new_page()
 page.add_init_script("const RealDate=Date; window.Date=class extends RealDate {constructor(...a){super(...(a.length?a:['2026-12-30T12:00:00Z']))}}")
 seen=[]
 def route_live(route):
  req=route.request.url;mm,pp,bb=cases['reliable']
  if req=='https://datos.vallabus.com/informes/manifest.json':seen.append(req);route.fulfill(status=200,content_type='application/json',headers={'Access-Control-Allow-Origin':'*'},body=json.dumps(mm))
  elif req=='https://datos.vallabus.com/informes/'+pp:seen.append(req);route.fulfill(status=200,content_type='application/json',headers={'Access-Control-Allow-Origin':'*'},body=bb)
  elif req.startswith(url.split('/informes/')[0]):route.continue_()
  else:raise AssertionError(req)
 page.route('**/*',route_live);page.goto(url);page.wait_for_function("!document.getElementById('report-status').textContent.startsWith('Cargando')");assert len(seen)==2 and not page.locator('#fixture-label').is_visible() and 'No hemos podido verificar' in page.locator('#report-status').inner_text();ctx.close()
 assert all((ROOT/'informes'/x/'index.html').is_file() for x in ['may25','abr25','mar25','feb25','ene25','dic24','nov24','oct24'])
 browser.close()
server.shutdown()
