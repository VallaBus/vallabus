// Route identity is independent of the public code and of CSS class names.
const routeMetadataByStop = new Map();
const discoveryRoutesByStop = new Map();
function rememberDiscoveryRoutes(stops) {
    if (!Array.isArray(stops)) return;
    discoveryRoutesByStop.clear();
    for (const stop of stops) {
        const details = stop.lineas?.detalle;
        if (Array.isArray(details)) discoveryRoutesByStop.set(String(stop.parada.numero), details);
    }
}
const routeIdOf = route => route?.lineaId == null || route.lineaId === '' ? null : String(route.lineaId);
const routeCodeOf = route => String(route?.codigoPublico ?? route?.linea ?? '');
const validRouteHex = value => typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value) ? value.toUpperCase() : null;
function routeLuminance(hex) {
    const channels = hex.slice(1).match(/../g).map(x => parseInt(x, 16) / 255)
        .map(x => x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4);
    return channels[0] * 0.2126 + channels[1] * 0.7152 + channels[2] * 0.0722;
}
function routeColors(route) {
    const background = validRouteHex(route?.colorLinea);
    if (!background) return null;
    const luminance = routeLuminance(background);
    const safeText = (luminance + 0.05) / 0.05 >= 1.05 / (luminance + 0.05) ? '#000000' : '#FFFFFF';
    const text = validRouteHex(route?.colorTexto);
    return { background, text: text || safeText };
}
function cleanDestinations(values) {
    return Array.isArray(values) ? [...new Set(values.filter(value => typeof value === 'string').map(value => value.trim()).filter(Boolean))] : [];
}
function routeDestinations(route) {
    const tripDestinations = cleanDestinations(Array.isArray(route?.horarios) ? route.horarios.map(trip => trip?.destino) : []);
    const known = tripDestinations.length ? tripDestinations : cleanDestinations(route?.destinos);
    return known.length ? known : cleanDestinations([route?.destino]);
}
function routeDestinationLabel(route, fallback = [], ambiguous = false) {
    const specific = routeDestinations(route);
    const complete = cleanDestinations(fallback);
    // The full-stop response has every direction; a favorite refresh can contain only a subset.
    // Never combine another operator's destinations when public line codes collide.
    const values = !ambiguous && complete.length ? complete : specific;
    const destination = values.join(' / ');
    const source = ambiguous ? String(route?.operador || routeIdOf(route) || '') : '';
    return [destination, source].filter(Boolean).join(' · ');
}
function rememberStopRoutes(stop, routes, complete = false) {
    if (!Array.isArray(routes)) return;
    let cache = routeMetadataByStop.get(String(stop));
    if (!cache) routeMetadataByStop.set(String(stop), cache = new Map());
    if (complete) cache.clear();
    for (const route of routes) {
        const id = routeIdOf(route);
        if (id) {
            const {linea, codigoPublico, lineaId, operador, nombreLinea, colorLinea, colorTexto, destino} = route;
            cache.set(id, {...cache.get(id), linea, codigoPublico, lineaId, operador, nombreLinea, colorLinea, colorTexto, destino, destinos: routeDestinations(route).length ? routeDestinations(route) : (cache.get(id)?.destinos || [])});
        }
    }
}
function stopRouteChoices(stop, code, details = []) {
    const cached = [...(routeMetadataByStop.get(String(stop))?.values() || [])];
    const byId = new Map();
    for (const route of [...(discoveryRoutesByStop.get(String(stop)) || []), ...details, ...cached]) {
        if (String(route.linea) !== String(code) && routeCodeOf(route) !== String(code)) continue;
        const id = routeIdOf(route);
        if (id) byId.set(id, { ...byId.get(id), ...route });
    }
    return [...byId.values()];
}
function selectRouteRows(data, code, routeId) {
    if (routeId != null && routeId !== '') return (data?.lineas || []).filter(r => routeIdOf(r) === String(routeId));
    const rows = (data?.lineas || []).filter(r => String(r.linea) === String(code) || routeCodeOf(r) === String(code));
    const ids = new Set(rows.map(routeIdOf).filter(Boolean));
    return ids.size > 1 ? [] : ids.size === 1 ? rows.filter(r => routeIdOf(r) === [...ids][0]) : rows;
}
function favoriteKey(line) {
    return JSON.stringify([String(line.stopNumber), line.routeId ? ['id', String(line.routeId)] : ['code', String(line.lineNumber)]]);
}
function favoriteElementId(line) {
    return line.routeId ? 'route-card-' + encodeURIComponent(favoriteKey(line)) : line.stopNumber + '-' + line.lineNumber;
}
function paintRoute(element, route) {
    if (!element) return;
    if (element.matches('.linea')) {
        element.style.removeProperty('background-color');
        element.style.removeProperty('color');
        const badge = element.querySelector('h3');
        if (badge) {
            paintRoute(badge, route);
            return;
        }
    }
    const colors = routeColors(route);
    if (element.matches('h3')) {
        if (route?.nombreLinea) {
            element.title = String(route.nombreLinea);
            element.setAttribute('aria-label', `Línea ${element.textContent.trim()}, ${route.nombreLinea}`);
        } else {
            element.removeAttribute('title');
            element.removeAttribute('aria-label');
        }
    }
    element.style.removeProperty('background-color');
    element.style.removeProperty('color');
    if (colors) {
        element.style.backgroundColor = colors.background;
        element.style.color = colors.text;
    }
}

// Display-only route hint. Keep original destination and exact grouping unchanged.
function scheduleDestinationLabel(row, short = false) {
    const destination = typeof row?.destino === 'string' ? row.destino : '';
    const via = typeof row?.viaMunicipio === 'string' ? row.viaMunicipio.trim() : '';
    const readable = s => s === s.toLocaleUpperCase('es')
        ? s.toLocaleLowerCase('es').split(' ').map((word,i)=>i>0&&['de','del','la','las','el','los','y'].includes(word)?word:word.replace(/^\p{L}/u,c=>c.toLocaleUpperCase('es'))).join(' ') : s;
    if (via && destination) return readable(via) + ' – ' + readable(destination);
    return short && destination.length > 28 ? destination.substring(0,25)+'...' : destination;
}
function escapeRouteHtml(value) {
    return String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
}

function cachedRouteForCode(stop, code) {
    const choices = stopRouteChoices(stop, code);
    return choices.length === 1 ? choices[0] : null;
}
function routeIconColors(route) {
    const colors = routeColors(route);
    return colors ? `background-color:${colors.background};color:${colors.text};` : '';
}
// Advertised capabilities are optional and scoped to an exact route/boarding stop.
function validatedRouteObservations(route) {
    const routeId = routeIdOf(route);
    const cap = route?.observations;
    if (!routeId || !cap || typeof cap !== 'object') return null;
    const stopIds = Array.isArray(cap.stopIds) ? [...new Set(cap.stopIds.filter(id => typeof id === 'string' && id.trim() && id === id.trim()))] : [];
    const predictions = cap.predictions === true && stopIds.length > 0;
    const positions = cap.positions === true;
    return predictions || positions ? {routeId, predictions, positions, stopIds, demand:cap.demand === true,
        ...(positions && cap.shapePositions === true ? {shapePositions:true} : {})} : null;
}

// A comma-delimited query can only carry exact opaque IDs without separators.
function validPredictionDemandStopId(id) {
    return typeof id === 'string' && id.length > 0 && id === id.trim() && !/[,\s\u0000-\u001f\u007f]/.test(id);
}
function predictionDemandStopBatches(ids) {
    if (!Array.isArray(ids) || !ids.every(validPredictionDemandStopId)) return [];
    const sorted = [...new Set(ids)].sort();
    const batches = [];
    for (let i=0;i<sorted.length;i+=8) batches.push(sorted.slice(i,i+8));
    return batches;
}

// An opted elapsed GTFS schedule carries its calendar service day separately
// from the actual arrival's civil day. Legacy rows deliberately omit it.
function explicitScheduleServiceDate(row) {
    if (!row || !Object.prototype.hasOwnProperty.call(row,'serviceDate')) return undefined;
    const value=row.serviceDate;
    if (typeof value!=='string' || !/^\d{8}$/.test(value)) return null;
    const y=Number(value.slice(0,4)),m=Number(value.slice(4,6)),d=Number(value.slice(6,8));
    const date=new Date(Date.UTC(y,m-1,d));
    if (date.getUTCFullYear()!==y || date.getUTCMonth()!==m-1 || date.getUTCDate()!==d) return null;
    if (typeof row.llegada!=='string' || !/^\d{1,3}:[0-5]\d:[0-5]\d$/.test(row.llegada)) return null;
    const instant=row.fechaHoraLlegada;
    const iso=typeof instant==='string' && /^(\d{4})-(\d{2})-(\d{2})T([01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,3})?(?:Z|[+-](?:0\d|1[0-4]):[0-5]\d)$/.exec(instant);
    if (!iso || !Number.isFinite(Date.parse(instant)) || /[+-]14:(?!00$)/.test(instant)) return null;
    const civil=new Date(Date.UTC(+iso[1],+iso[2]-1,+iso[3]));
    if (civil.getUTCFullYear()!==+iso[1] || civil.getUTCMonth()!==+iso[2]-1 || civil.getUTCDate()!==+iso[3]) return null;
    return value;
}
const scheduleMadridClockFormatter = new Intl.DateTimeFormat('es-ES',{
    timeZone:'Europe/Madrid',hour:'2-digit',minute:'2-digit',hourCycle:'h23'
});
function scheduledClockLabel(row) {
    const serviceDate=explicitScheduleServiceDate(row);
    if (serviceDate!==undefined) {
        if (serviceDate===null) return null;
        const parts=Object.fromEntries(scheduleMadridClockFormatter.formatToParts(new Date(row.fechaHoraLlegada)).map(p=>[p.type,p.value]));
        return `${parts.hour}:${parts.minute}`;
    }
    // Preserve existing legacy service-clock formatting.
    if (typeof row?.llegada!=='string') return null;
    const parts=row.llegada.split(':');
    if (parts[0]>23) parts[0]=parts[0]-24;
    return `${parts[0]}:${parts[1]}`;
}

// Wire times are ISO 8601 UTC; numbers without an agreed unit are not interpreted.
function observationTime(value) {
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/.test(value)) return NaN;
    return Date.parse(value);
}
function observationExpiry(receivedAt, now) {
    const received = observationTime(receivedAt);
    return Number.isFinite(received) && received <= now && received + 90000 > now ? received + 90000 : 0;
}
function selectObservedArrival(payload, capability, now = Date.now()) {
    if (!capability?.predictions || payload?.version !== 1 || !Array.isArray(payload.predictions)) return null;
    const allowed = new Set(capability.stopIds);
    const entries = [];
    for (const p of payload.predictions) {
        if (p?.routeId !== capability.routeId || !allowed.has(p?.stopId) ||
            typeof p.predictionId !== 'string' || !p.predictionId.trim() ||
            typeof p.ageSeconds !== 'number' || !Number.isFinite(p.ageSeconds) || p.ageSeconds < 0 || p.ageSeconds >= 90) continue;
        const expires = observationExpiry(p.receivedAt, now);
        const arrival = observationTime(p.arrivalTime);
        if (!expires || !Number.isFinite(arrival) || arrival <= now) continue;
        // Never extend a source receipt lifetime using the response's arrival time.
        // Optional destination must come with the explicit, server-validated
        // shape identity. Never infer it from the route-wide name or predictionId.
        const hasShape = typeof p.shapeId === 'string' && /^[a-zA-Z0-9:_-]{1,256}$/.test(p.shapeId);
        const predictionType = p.predictionType ?? 'direct';
        if (!['direct','retained','propagated'].includes(predictionType)) continue;
        if (predictionType === 'propagated' && (!hasShape || typeof p.sourceStopId !== 'string' ||
            !/^[a-zA-Z0-9:_-]{1,256}$/.test(p.sourceStopId) || p.sourceStopId === p.stopId)) continue;
        const hasDestination = hasShape && typeof p.destination === 'string' && p.destination.trim() && p.destination.length <= 256
            && !/[\u0000-\u001f\u007f]/.test(p.destination);
        const destination = hasDestination ? p.destination.trim() : null;
        entries.push({arrival, received:observationTime(p.receivedAt), expires: Math.min(expires, now + (90 - p.ageSeconds) * 1000, arrival),
            predictionId:p.predictionId, stopId:p.stopId, shapeId:hasShape ? p.shapeId : null, destination, predictionType,
            sourceStopId:predictionType === 'propagated' ? p.sourceStopId : null});
    }
    const priority = ['direct','retained','propagated'].find(type => entries.some(entry=>entry.predictionType===type));
    const eligible = entries.filter(entry=>entry.predictionType===priority);
    const first = eligible.sort((a,b) => a.arrival - b.arrival || a.expires - b.expires)[0];
    if (!first) return null;
    // Simultaneous differently directed observations cannot claim one direction.
    const tied = eligible.filter(entry => entry.arrival === first.arrival);
    const ambiguousStop = tied.some(entry => entry.stopId !== first.stopId);
    if (ambiguousStop || tied.some(entry => entry.destination !== first.destination || entry.shapeId !== first.shapeId))
        return {...first, shapeId:null, destination:null, ...(ambiguousStop ? {stopId:null,ambiguousStop:true} : {})};
    return first;
}
