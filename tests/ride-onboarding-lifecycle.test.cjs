const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const source=fs.readFileSync(__dirname+'/../js/ride-tracking-onboarding.js','utf8');
function harness(){
 const stored=new Map(),frames=[],timers=new Map(),listeners=new Map(),nodes=new Set();let timer=0, mapShown=true;
 const element=(tag,id=null)=>{
  const events=new Map(),e={tag,id,style:{},hidden:false,isConnected:true,clicks:0,focuses:0,children:new Map(),events,
   setAttribute(){},addEventListener:(k,fn)=>events.set(k,fn),getBoundingClientRect:()=>({left:10,top:20,width:100,height:40}),
   remove(){e.isConnected=false;nodes.delete(e)},click(){e.clicks++;events.get('click')?.({stopPropagation(){}})},focus(){e.focuses++;},
   querySelector(k){if(!e.children.has(k))e.children.set(k,element('button'));return e.children.get(k)},querySelectorAll(){return [...e.children.values()]}};
  return e;
 };
 const prior=element('button','prior'),map=element('button','mapFollowButton'),card=element('button','card');
 const document={activeElement:prior,body:{contains:e=>e?.isConnected===true,append:(...els)=>els.forEach(e=>nodes.add(e))},createElement:tag=>element(tag),getElementById:id=>id==='mapContainer'?{classList:{contains:()=>mapShown}}:null};
 const ctx=vm.createContext({document,URLSearchParams,localStorage:{getItem:k=>stored.get(k),setItem:(k,v)=>stored.set(k,v),removeItem:k=>stored.delete(k)},
  window:{location:{search:''},innerWidth:430,addEventListener:(k,fn)=>listeners.set(k,fn),removeEventListener:k=>listeners.delete(k),setTimeout:(fn,delay)=>{timers.set(++timer,{fn,delay});return timer},clearTimeout:id=>timers.delete(id)},
  requestAnimationFrame:fn=>frames.push(fn),mapSession:{tripId:'real-trip',routeOnly:false}});
 vm.runInContext(source,ctx);const api=ctx.window.rideTrackingOnboarding;
 return {ctx,api,map,card,prior,stored,frames,listeners,flush:()=>{while(frames.length)frames.shift()()},show:v=>mapShown=v,dialog:()=>[...nodes].find(n=>n.className==='ride-onboarding'),nodes};
}
test('route-only transition dismisses only map onboarding, without marking seen or restoring hidden focus',()=>{
 const h=harness();h.api.consider(h.map);h.flush();assert.ok(h.dialog());assert.equal(h.stored.size,0);
 h.api.dismissFor(h.map);h.ctx.mapSession={tripId:null,routeOnly:true};h.map.hidden=true;
 assert.equal(h.dialog(),undefined);assert.equal(h.nodes.size,0);assert.equal(h.prior.focuses,0);assert.equal(h.stored.size,0);
 h.map.hidden=false;h.api.consider(h.map);h.flush();assert.equal(h.dialog(),undefined);
 h.ctx.mapSession={tripId:'urban-trip',routeOnly:false};h.api.consider(h.map);h.flush();assert.ok(h.dialog());
 h.dialog().querySelector('.ride-onboarding-secondary').click();assert.equal(h.dialog(),undefined);assert.equal(h.stored.get('vallabus.rideTrackingOnboarding.v1'),'seen');assert.equal(h.prior.focuses,1);
});
test('closing map cancels a queued frame, no stale overlay when button remains laid out',()=>{
 const h=harness();h.api.consider(h.map);h.api.dismissFor(h.map);h.ctx.mapSession=null;h.show(false);h.flush();assert.equal(h.dialog(),undefined);assert.equal(h.stored.size,0);
 h.show(true);h.ctx.mapSession={tripId:'trip',routeOnly:false};h.api.consider(h.map);h.show(false);h.ctx.mapSession=null;h.flush();assert.equal(h.dialog(),undefined);
});
test('stale primary button cannot start a route-only or closed trip; legitimate urban primary still works',()=>{
 const h=harness();h.api.consider(h.map);h.flush();const primary=h.dialog().querySelector('.ride-onboarding-primary');h.ctx.mapSession={tripId:null,routeOnly:true};primary.click();assert.equal(h.map.clicks,0);assert.equal(h.dialog(),undefined);assert.equal(h.stored.size,0);
 h.ctx.mapSession={tripId:'urban-trip',routeOnly:false};h.api.consider(h.map);h.flush();h.dialog().querySelector('.ride-onboarding-primary').click();assert.equal(h.map.clicks,1);assert.equal(h.stored.get('vallabus.rideTrackingOnboarding.v1'),'seen');
});
test('ordinary card onboarding survives a map-specific dismissal and valid user dismissal still marks seen',()=>{
 const h=harness();h.ctx.mapSession=null;h.show(false);h.api.consider(h.card);h.flush();assert.ok(h.dialog());h.api.dismissFor(h.map);assert.ok(h.dialog());h.dialog().querySelector('.ride-onboarding-secondary').click();assert.equal(h.stored.get('vallabus.rideTrackingOnboarding.v1'),'seen');
});
test('a hidden or disconnected target removes its active spotlight rather than orphaning it',()=>{
 const h=harness();h.api.consider(h.map);h.flush();assert.ok(h.dialog());h.map.hidden=true;h.listeners.get('resize')();assert.equal(h.dialog(),undefined);assert.equal(h.nodes.size,0);assert.equal(h.stored.size,0);
});


test('detached previous CTA, dismissal and Escape cannot affect a newly reopened legitimate target',()=>{
 const h=harness();h.api.consider(h.map);h.flush();const old=h.dialog(),primary=old.querySelector('.ride-onboarding-primary'),secondary=old.querySelector('.ride-onboarding-secondary');
 h.api.dismissFor(h.map);h.ctx.mapSession={tripId:'different-urban-trip',routeOnly:false};h.api.consider(h.map);h.flush();const current=h.dialog();assert.notEqual(current,old);
 primary.click();secondary.click();old.events.get('keydown')({key:'Escape'});assert.equal(h.dialog(),current);assert.equal(h.map.clicks,0);assert.equal(h.stored.size,0);
 current.querySelector('.ride-onboarding-primary').click();assert.equal(h.dialog(),undefined);assert.equal(h.map.clicks,1);assert.equal(h.stored.get('vallabus.rideTrackingOnboarding.v1'),'seen');
});
