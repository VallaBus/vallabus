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
