// Independent positions belong to a route variant, never a selected trip.
const ROUTE_POSITION_FREQUENCY = 60000;
const ROUTE_POSITION_RECHECK = 5500;
const ROUTE_POSITION_EMPTY = 'Actualmente no hay datos de ubicación para esta línea';
const ROUTE_POSITION_VISIBLE = 'Vehículos de la línea (sin viaje identificado)';
const routePositionDemands = new Map();

// Exact primary schedule row selected by the existing card renderer. A
// dated/future fallback never carries these optional undated-only fields.
function scheduledRoutePositionScope(row,tripId,route,receipt,favoriteId,now=Date.now()) {
    if (!row?.shapeId || !row.stopId || row.tripId!==tripId || !favoriteId ||
        !Number.isInteger(row.stopSequence) || row.stopSequence<0 || receipt?.realtime ||
        receipt?.scheduled!==Date.parse(row.fechaHoraLlegada) || receipt.scheduled<=now ||
        !/^[a-zA-Z0-9:_-]{1,256}$/.test(row.shapeId) ||
        !validPredictionDemandStopId(row.stopId) || window.rideTracking?.getState?.()?.active) return null;
    const cap=validatedRouteObservations(route);
    if (!cap?.shapePositions || cap.stopIds.length!==1 || cap.stopIds[0]!==row.stopId) return null;
    const hour=/^(\d{1,3}):[0-5]\d:[0-5]\d$/.exec(row.llegada || '');
    if (!hour) return null;
    const madrid=new Intl.DateTimeFormat('en-CA',{timeZone:'Europe/Madrid',year:'numeric',month:'2-digit',day:'2-digit'});
    const day=value=>{const parts=Object.fromEntries(madrid.formatToParts(new Date(value)).map(p=>[p.type,p.value]));return Date.UTC(+parts.year,+parts.month-1,+parts.day);};
    const explicit=explicitScheduleServiceDate(row);
    if (explicit===null) return null;
    if (explicit!==undefined) {
        const today=new Date(day(now)).toISOString().slice(0,10).replaceAll('-','');
        if (explicit!==today) return null;
    } else if (day(receipt.scheduled)-Math.floor(Number(hour[1])/24)*86400000!==day(now)) return null;
    return {routeId:cap.routeId,shapeId:row.shapeId,stopId:row.stopId,tripId,stopSequence:row.stopSequence,arrival:receipt.scheduled,favoriteId};
}
function scopedRouteVehicleMap(session) {
    return !!(session?.routeOnly || session?.scheduledShapeScope);
}
function routePositionCapability(session, route, capability = validatedRouteObservations(route)) {
    return !!(scopedRouteVehicleMap(session) && typeof session.shapeId==='string' && /^[a-zA-Z0-9:_-]{1,256}$/.test(session.shapeId) && session.observationStopId &&
        capability?.shapePositions === true && capability.routeId === session.routeId &&
        routeIdOf(route) === session.routeId && capability.stopIds.includes(session.observationStopId) &&
        (session.routeOnly || capability.stopIds.length===1));
}
function initializeRouteVehiclePositions(session, route, lineNumber) {
    if (!scopedRouteVehicleMap(session)) return;
    session.routePositionRoute = route;
    session.routePositionLineNumber = lineNumber;
    session.routePositionsAllowed = routePositionCapability(session,route);
    session.routeVehicleState = {records:new Map(),rejected:new Map(),markers:new Map(),layer:null,
        controller:null,recheck:null,expiry:null,lastRead:null,latestReceipt:null,emptyAt:null,engaged:session.routePositionsAllowed};
}
function activeRouteVehicleMap(session) {
    return !!(isMapSession(session) && scopedRouteVehicleMap(session) && session.routeGeometryReady &&
        (session.routeOnly || (session.linkedPositionKnown && !session.linkedPosition)) &&
        session.routePositionsAllowed && session.routeVehicleState &&
        document.visibilityState === 'visible' && document.querySelector('#mapContainer.show') &&
        !window.rideTracking?.getState?.()?.active);
}
function setRouteVehicleLabel(session, hasPositions) {
    if (!isMapSession(session) || !scopedRouteVehicleMap(session) || session.linkedPosition) return;
    const label = document.getElementById('busMapLastUpdate');
    if (!label) return;
    if (!hasPositions || !session.routeVehicleState?.records.size) {
        label.textContent = ROUTE_POSITION_EMPTY;
        return;
    }
    const now=Date.now(), records=[...session.routeVehicleState.records.values()];
    // The operator does not supply measurement timestamps for these vehicles.
    // Report the oldest current receipt, including the upstream age bound.
    const age=Math.max(0,Math.floor(Math.max(...records.map(row=>now-Math.min(row.received,row.expires-90000)))/1000));
    const elapsed=age<60 ? `${age}s` : `${Math.floor(age/60)} min ${age%60}s`;
    label.innerHTML=records.length===1
        ? `Última ubicación <strong>aproximada</strong>. Recibida hace ${elapsed}`
        : `Ubicaciones <strong>aproximadas</strong>. La más antigua, recibida hace ${elapsed}`;
}
function clearRouteVehiclePositions(session) {
    const state=session?.routeVehicleState;
    if (!state) return;
    state.controller?.abort();state.controller=null;
    clearTimeout(state.recheck);clearTimeout(state.expiry);state.recheck=state.expiry=null;
    if (state.layer) myMap.removeLayer(state.layer);
    state.layer=null;state.records.clear();state.rejected.clear();state.markers.clear();state.lastRead=null;
    // Old APIs without shapePositions never own the existing footer.
    if (state.engaged || session.routePositionsAllowed) setRouteVehicleLabel(session,false);
    state.engaged=!!session.routePositionsAllowed;
}

// Each response must explicitly identify the same route/shape and an unlinked
// vehicle. Receipt is immutable and is never substituted for GPS timestamp.
function retainedRoutePositionProof(payload) {
    const coverage=Array.isArray(payload?.coverage) ? payload.coverage : [];
    const proofFields=c=>c!==null && typeof c==='object' &&
        (Object.prototype.hasOwnProperty.call(c,'retained') || Object.prototype.hasOwnProperty.call(c,'retainedReason'));
    const requested=payload?.state==='retained' || coverage.some(proofFields) || proofFields(payload?.coverage);
    if (!requested) return null;
    const c=coverage[0], reasons=['network','http','budget','queue'];
    const reason=payload.state==='pending' ? ['pending',...reasons].includes(c?.retainedReason)
        : payload.state==='retained' && reasons.includes(c?.retainedReason);
    return !!(coverage.length===1 && c?.sourceCoverage==='unknown' && c.partial===true && c.retained===true && reason);
}
function validatedRouteVehicleRows(payload,session,now = Date.now()) {
    const proof=retainedRoutePositionProof(payload);
    const invalidRetained=()=>({records:new Map(),conflicts:new Map(),invalidRetained:true});
    if (payload?.version !== 1 || !['pending','fresh','unavailable','retained'].includes(payload.state) ||
        !Array.isArray(payload.positions)) return proof!==null ? invalidRetained() : null;
    const records=new Map(), conflicts=new Map();
    if (proof===false) return invalidRetained();
    if (payload.state === 'unavailable') return {records,conflicts};
    for (const row of payload.positions) {
        if (row?.lineaId !== session.routeId || row.shapeId !== session.shapeId || row.tripId !== null ||
            row.trip_id != null || (proof===true && row.timestamp!=null) || typeof row.vehicleId !== 'string' || row.vehicleId.length > 256 ||
            !row.vehicleId.trim() || row.vehicleId !== row.vehicleId.trim() || /[\u0000-\u001f\u007f]/.test(row.vehicleId) ||
            typeof row.latitud !== 'number' || typeof row.longitud !== 'number' ||
            typeof row.ageSeconds !== 'number' || !Number.isFinite(row.ageSeconds) || row.ageSeconds < 0 || row.ageSeconds >= 90) continue;
        const point=validMapPoint(row), received=observationTime(row.receivedAt), expiry=observationExpiry(row.receivedAt,now);
        if (!point || !expiry) continue;
        const expires=Math.min(expiry,now+(90-row.ageSeconds)*1000);
        const id=row.vehicleId, prior=records.get(id), conflict=conflicts.get(id);
        if (conflict !== undefined && received <= conflict) continue;
        if (prior && received < prior.received) continue;
        if (prior && received === prior.received && (point.lat !== prior.lat || point.lon !== prior.lon)) {
            records.delete(id);conflicts.set(id,received);continue;
        }
        if (conflict !== undefined) conflicts.delete(id);
        records.set(id,{...point,received,expires});
    }
    if (proof===true) {
        // A retained result is one whole previously verified positive cohort,
        // never a best-effort mixture of partial or conflicting rows.
        if (!records.size || records.size!==payload.positions.length || conflicts.size ||
            new Set([...records.values()].map(row=>row.received)).size!==1) return {...invalidRetained(),conflicts};
        return {records,conflicts,retained:true};
    }
    return {records,conflicts};
}
// Only the first verified set may widen the map enough to show both the
// boarding pin and independent vehicle(s). Never follow moving vehicles or
// override a real user map interaction, including one before auto-transition.
function fitInitialRouteVehicleView(session) {
    if (!activeRouteVehicleMap(session) || !session.viewIntent || session.viewIntent.initialFitDone ||
        typeof paradaMarker === 'undefined' || !paradaMarker || !session.routeVehicleState.records.size) return;
    const intent = session.viewIntent;
    const board = paradaMarker.getLatLng();
    const points = [[board.lat,board.lng],...[...session.routeVehicleState.records.values()].map(row=>[row.lat,row.lon])];
    if (!points.every(([lat,lon])=>validMapPoint({latitud:lat,longitud:lon}))) return;
    if (intent.userInteracted) {intent.initialFitDone=true;return;}
    const size=myMap.getSize();
    const left=34,top=56,right=34,bottom=52;
    if (size.x <= left+right || size.y <= top+bottom) return;
    // Consume this one opportunity even if all the points already fit.
    intent.initialFitDone=true;
    if (points.every(point=>{
        const p=myMap.latLngToContainerPoint(point);
        return p.x>=left&&p.x<=size.x-right&&p.y>=top&&p.y<=size.y-bottom;
    })) return;
    const currentZoom=myMap.getZoom();
    if (!Number.isFinite(currentZoom)) return;
    const maxZoom=Number.isFinite(intent.initialZoom)?Math.min(intent.initialZoom,currentZoom):currentZoom;
    myMap.fitBounds(L.latLngBounds(points),{maxZoom,paddingTopLeft:[left,top],paddingBottomRight:[right,bottom],animate:false});
}
function paintRouteVehiclePositions(session) {
    if (!activeRouteVehicleMap(session)) {
        if (isMapSession(session) && session.scheduledShapeScope && session.routeVehicleState) clearRouteVehiclePositions(session);
        return;
    }
    const state=session.routeVehicleState,now=Date.now();
    clearTimeout(state.expiry);state.expiry=null;
    for (const [id,row] of state.records) if (row.expires <= now) state.records.delete(id);
    for (const [id,received] of state.rejected) if (received+90000<=now) state.rejected.delete(id);
    for (const [id,marker] of state.markers) {
        if (!state.records.has(id)) {state.layer?.removeLayer(marker);state.markers.delete(id);}
    }
    if (!state.records.size) {
        if (state.layer) myMap.removeLayer(state.layer);
        state.layer=null;setRouteVehicleLabel(session,false);return;
    }
    if (!state.layer) state.layer=L.layerGroup().addTo(myMap);
    for (const [id,row] of state.records) {
        let marker=state.markers.get(id);
        if (marker) {
            const previous=marker.getLatLng();
            if (previous.lat!==row.lat || previous.lng!==row.lon) marker.setLatLng([row.lat,row.lon]);
        } else {
            const icon=crearIconoBus(session.routePositionLineNumber,session.routePositionRoute);
            marker=L.marker([row.lat,row.lon],{icon,title:ROUTE_POSITION_VISIBLE,alt:ROUTE_POSITION_VISIBLE});
            const popup=document.createElement('span');popup.textContent='Vehículo de la línea (sin viaje identificado)';
            marker.bindPopup(popup,{autoPan:false});state.layer.addLayer(marker);state.markers.set(id,marker);
        }
    }
    setRouteVehicleLabel(session,true);
    fitInitialRouteVehicleView(session);
    const earliest=Math.min(...[...state.records.values()].map(row=>row.expires));
    state.expiry=setTimeout(()=>paintRouteVehiclePositions(session),Math.max(1,Math.min(1000,earliest-now)));
}
function applyRouteVehiclePositions(payload,session) {
    if (!activeRouteVehicleMap(session)) return false;
    const rows=validatedRouteVehicleRows(payload,session);
    if (!rows) return false;
    const state=session.routeVehicleState;
    // Pending may contain a current partial set. Preserve only still-valid
    // previous rows until original expiry; fresh replaces missing vehicles.
    if (rows.invalidRetained) {
        for (const [id,received] of rows.conflicts) state.rejected.set(id,Math.max(received,state.rejected.get(id)??-Infinity));
        state.records=new Map();paintRouteVehiclePositions(session);return false;
    }
    if (rows.retained) {
        const receipt=rows.records.values().next().value.received;
        // A delayed retained response must not supersede a newer known
        // receipt or revive a cohort after a confirmed fresh empty result.
        if ((state.latestReceipt!==null && receipt<state.latestReceipt) ||
            (state.emptyAt!==null && receipt<=state.emptyAt)) return false;
        for (const [id,row] of rows.records) {
            const prior=state.records.get(id), rejected=state.rejected.get(id);
            if ((rejected!==undefined && receipt<=rejected) ||
                (prior && prior.received===receipt && (prior.lat!==row.lat || prior.lon!==row.lon))) {
                state.rejected.set(id,Math.max(receipt,rejected??-Infinity));
                state.records=new Map();paintRouteVehiclePositions(session);return false;
            }
        }
    }
    if (payload.state==='fresh' && !payload.positions.length) state.emptyAt=Date.now();
    const next=payload.state==='pending' && !rows.retained ? new Map(state.records) : new Map();
    for (const [id,received] of rows.conflicts) if ((state.records.get(id)?.received ?? -Infinity) <= received) {
        next.delete(id);state.rejected.set(id,Math.max(received,state.rejected.get(id)??-Infinity));
    }
    for (const [id,row] of rows.records) {
        const prior=state.records.get(id), rejected=state.rejected.get(id);
        if (rejected!==undefined && row.received<=rejected) {next.delete(id);continue;}
        if (rejected!==undefined) state.rejected.delete(id);
        if (prior && prior.received > row.received) {next.set(id,prior);continue;}
        if (prior && prior.received===row.received && (prior.lat!==row.lat || prior.lon!==row.lon)) {next.delete(id);state.rejected.set(id,row.received);continue;}
        next.set(id,prior?.received===row.received ? {...row,expires:Math.min(prior.expires,row.expires)} : row);
    }
    for (const row of next.values()) state.latestReceipt=Math.max(state.latestReceipt??-Infinity,row.received);
    // A genuinely newer authoritative positive permits its subsequent
    // retained replay; receipt itself remains immutable.
    if (payload.state==='fresh' && next.size && state.emptyAt!==null &&
        [...next.values()].every(row=>row.received>state.emptyAt)) state.emptyAt=null;
    state.records=next;paintRouteVehiclePositions(session);return true;
}
function reserveRoutePositionDemand(session,now) {
    // Reopening the same variant inside a minute reads cache only. Never let
    // many previously visited variants accumulate or renew a rate window.
    const key=JSON.stringify([session.routeId,session.shapeId]);
    for (const [id,at] of routePositionDemands) if (now-at>ROUTE_POSITION_FREQUENCY*2) routePositionDemands.delete(id);
    const last=routePositionDemands.get(key);
    if (last!==undefined && now-last < ROUTE_POSITION_FREQUENCY) return false;
    if (routePositionDemands.size>=64) return false;
    routePositionDemands.set(key,now);return true;
}
async function refreshRouteVehiclePositions(session,{recheck=false}={}) {
    if (!activeRouteVehicleMap(session)) return;
    const state=session.routeVehicleState,now=Date.now();
    if (state.controller || (!recheck && state.lastRead!==null && now-state.lastRead<ROUTE_POSITION_FREQUENCY)) return;
    if (!recheck) state.lastRead=now;
    const demand=!recheck && reserveRoutePositionDemand(session,now);
    const params=new URLSearchParams({shapeId:session.shapeId});
    if (demand) params.set('demand','1');
    const controller=new AbortController();state.controller=controller;
    let pending=false;
    try {
        const response=await boundedFetch(apiEndPoint+'/v2/linePositions/'+encodeURIComponent(session.routeId)+'?'+params,
            controller.signal,4500,{cache:'no-store'});
        if (state.controller!==controller || controller.signal.aborted || !activeRouteVehicleMap(session) || !response.ok) return;
        const payload=await response.json();
        if (state.controller!==controller || controller.signal.aborted || !activeRouteVehicleMap(session)) return;
        pending=applyRouteVehiclePositions(payload,session) && payload.state==='pending';
    } catch (_) { /* Existing verified rows expire normally. No fallback host or retry on transport failure. */ }
    finally {if (state.controller===controller) state.controller=null;}
    if (pending && !recheck && state.recheck===null && activeRouteVehicleMap(session)) {
        state.recheck=setTimeout(()=>{
            state.recheck=null;void refreshRouteVehiclePositions(session,{recheck:true});
        },ROUTE_POSITION_RECHECK);
    }
}
function revalidateRoutePositionsForFavorite(card,route,capability) {
    const session=typeof mapSession!=='undefined' ? mapSession : null;
    if (!scopedRouteVehicleMap(session) || session.favoriteId!==card?.id || !session.routeVehicleState) return;
    session.routePositionsAllowed=routePositionCapability(session,route,capability);
    if (!session.routePositionsAllowed) {clearRouteVehiclePositions(session);return;}
    session.routePositionRoute=route;
    session.routeVehicleState.engaged=true;
    // Called by the existing favorite refresh after current capability checks,
    // not by a new GPS interval or by urban/list-only rendering.
    void refreshRouteVehiclePositions(session);
}

function maybeStartScheduledRoutePositions(session) {
    if (!session?.scheduledShapeScope || session.scheduledInitialPositionStarted ||
        !activeRouteVehicleMap(session)) return;
    // One initial opportunity belongs to this logical scheduled map, not
    // mutable marker/cache state. Only the favorite refresh resumes later.
    session.scheduledInitialPositionStarted=true;
    void refreshRouteVehiclePositions(session);
}
document.addEventListener('visibilitychange',()=>{
    const session=typeof mapSession!=='undefined' ? mapSession : null;
    if (document.visibilityState==='hidden' && scopedRouteVehicleMap(session)) clearRouteVehiclePositions(session);
});
