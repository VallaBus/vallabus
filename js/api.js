// Definir la URL base del API, no incluir la / al final
// API Endpoint principal del API
const apiEndPoint = 'https://gtfs.vallabus.com';

// Fallback API endpoint
// const fallbackApiEndPoint = 'https://gtfs2.vallabus.com';
const fallbackApiEndPoint = 'https://api.vallabus.com';

// Refresh discovery once after migration; saved favorites remain untouched.
try {
    if (localStorage.getItem('arroyoDiscoveryVersion') !== '20261003-2') {
        // Keep the previous stop catalogue as offline fallback; its version will force revalidation.
        for (const key of Object.keys(localStorage)) {
            if (/^busSchedule_.*(?:LR:|REGI:)/.test(key)) localStorage.removeItem(key);
        }
        localStorage.setItem('arroyoDiscoveryVersion', '20261003-2');
    }
} catch (error) {
    console.warn('No se pudo refrescar la caché de descubrimiento', error);
}

// The fallback has not migrated Arroyo; do not silently mix two datasets.
function canUseFallback(url) {
    const decoded = decodeURIComponent(url);
    return !/^\/v2\/parada\/(?:LR:|REGI)/i.test(decoded) &&
        !/^\/v2\/busPosition\/(?:LR:)?(?:A\d+|R\d+|B\d+|V1[IV])(?:$|[/?])/i.test(decoded);
}

// Keep the timeout active through response body consumption.
async function boundedFetch(url, parentSignal, timeoutMs = 4500, options = {}) {
    if (typeof AbortController === 'undefined') return fetch(url, options);
    const controller = new AbortController();
    const abort = () => controller.abort();
    if (parentSignal?.aborted) abort();
    else parentSignal?.addEventListener('abort', abort, {once:true});
    const timer = setTimeout(abort, timeoutMs);
    const cleanup = () => {
        clearTimeout(timer);
        parentSignal?.removeEventListener('abort', abort);
    };
    try {
        const response = await fetch(url, {...options,signal:controller.signal});
        if (!response.ok) cleanup();
        return {
            ok:response.ok, status:response.status, statusText:response.statusText,
            json:async () => { try { return await response.json(); } finally { cleanup(); } },
            text:async () => { try { return await response.text(); } finally { cleanup(); } }
        };
    } catch (error) { cleanup(); throw error; }
}

// Function to handle API calls with fallback logic
async function fetchApi(url, allowFallback = true, signal = undefined, timeoutMs = 4500) {
    try {
        const response = await boundedFetch(apiEndPoint + url, signal, timeoutMs);
        // If the primary API fails, switch to fallback API
        if (!response.ok) {
            if (!signal?.aborted && allowFallback && fallbackApiEndPoint && canUseFallback(url)) {
                return fetchApiFromFallback(fallbackApiEndPoint + url, signal, timeoutMs);
            } else {
                throw new Error('Both primary and fallback APIs are down');
            }
        }

        return response;
    } catch (error) {
        // If primary API fails, switch to fallback API
        if (!signal?.aborted && allowFallback && fallbackApiEndPoint && canUseFallback(url)) {
            return fetchApiFromFallback(fallbackApiEndPoint + url, signal, timeoutMs);
        } else {
            throw new Error('Both primary and fallback APIs are down');
        }
    }
}

// Explicit favorites must be resolved on the primary API and verified by ID.
async function fetchRouteSchedule(stopNumber, lineNumber, date = null, routeId = null, signal = undefined) {
    const urlFor = selector => '/v2/parada/' + encodeURIComponent(stopNumber)
        + (selector ? '/' + encodeURIComponent(selector) : '')
        + (date ? '/' + encodeURIComponent(date) : '');
    if (!routeId) {
        const response = await fetchApi(urlFor(lineNumber), true, signal);
        return response.json();
    }

    async function request(selector) {
        const response = await boundedFetch(apiEndPoint + urlFor(selector), signal);
        if (response.status === 400 || response.status === 404) return null;
        if (!response.ok) throw new Error(`HTTP error! status: ${response.status}`);
        const data = await response.json();
        if (!Array.isArray(data?.lineas)) throw new Error('Respuesta de rutas inválida');
        return {...data, lineas: selectRouteRows(data, lineNumber, routeId)};
    }

    const byCode = await request(lineNumber);
    if (byCode?.lineas.length) return byCode;
    if (String(lineNumber) === String(routeId)) return byCode || {lineas: []};
    const byId = await request(routeId);
    return byId || byCode || {lineas: []};
}

// Function to handle API calls from fallback API
async function fetchApiFromFallback(url, signal = undefined, timeoutMs = 4500) {
    try {
        const response = await boundedFetch(url, signal, timeoutMs);
        // Verificar si la respuesta del fallback API es correcta
        if (!response.ok) {
            console.error('Error fetching data from fallback API:', response.statusText);
            // Additional steps to notify both endpoints are down
            throw new Error('Both primary and fallback APIs are down');
        }

        return response;
    } catch (error) {
        console.error('Error fetching data from fallback API:', error);
        // Additional steps to notify both endpoints are down
        throw error;
    }
}

async function fetchApiStatus() {
    try {
        const response = await fetchApi('/status/', true, undefined, 20000);
        if (!response.ok) {
            throw new Error('Error al obtener el estado del API');
        }
        return await response.json();
    } catch (error) {
        console.error('Error al obtener el estado del API:', error);
        return null;
    }
}

let busStops = [];
let bikeStops = [];

// Cache para los destinos de lineas
const stopsDestinationsCache = {
    data: {}, // Almacenará los datos de las paradas
    lastUpdated: 0, // Marca de tiempo de la última actualización
    cacheDuration: 24 * 60 * 60 * 1000 // 24 horas de cache de destinos 
};

// Comprobación de si lineas y paradas existen en los datos del API
async function stopAndLineExist(stopNumber, lineNumber) {
    // Buscar la parada en busStops usando stopNumber
    const stopData = await resolveStopMetadata(stopNumber);

    if (!stopData) {
        return false; // Si la parada no existe, retorna false
    }

    // Revisar si la línea proporcionada existe en alguna de las categorías de líneas para esa parada
    const allLines = [
        ...(stopData.lineas.ordinarias || []),
        ...(stopData.lineas.poligonos || []),
        ...(stopData.lineas.matinales || []),
        ...(stopData.lineas.futbol || []),
        ...(stopData.lineas.buho || []),
        ...(stopData.lineas.universidad || [])
    ];

    const lineExists = allLines.some(line => String(line) === String(lineNumber)) || stopRouteChoices(stopNumber, lineNumber).length > 0;

    return lineExists;
}

// Agrupar conjunto de paradas por su número de parada
function groupByStops(busLines) {
    return busLines.reduce(function (acc, line) {
        if (!acc[line.stopNumber]) {
            acc[line.stopNumber] = [];
        }
        acc[line.stopNumber].push(line);
        return acc;
    }, {});
}

// Old favorites remain valid even when discovery only lists canonical IDs.
const stopMetadataPending = new Map();
async function resolveStopMetadata(stopId, signal = undefined) {
    if (stopMetadataPending.has(stopId)) return stopMetadataPending.get(stopId);
    const task = (async () => {
        const stops = await loadBusStops();
        if (signal?.aborted) return null;
        const known = (stops || []).find(stop => stop.parada.numero === stopId);
        if (known) return known;
        const response = await fetchApi(`/v2/parada/${encodeURIComponent(stopId)}`, true, signal);
        if (!response.ok) return null;
        const data = await response.json();
        if (signal?.aborted) return null;
        rememberStopRoutes(stopId, data.lineas, true);
        const stop = data.parada?.[0];
        if (!stop) return null;
        return { parada: { numero: stopId, nombre: stop.parada },
            ubicacion: { x: stop.longitud, y: stop.latitud },
            lineas: { ordinarias: (data.lineas || []).map(line => line.linea) } };
    })();
    if (signal) return task;
    stopMetadataPending.set(stopId, task);
    try { return await task; }
    finally { stopMetadataPending.delete(stopId); }
}
// Only format the display surface; never alter saved IDs or cached raw names.
function favoriteStopDisplayName(stopId, fallback) {
    const known = busStops.find(stop => String(stop?.parada?.numero) === String(stopId));
    if (known?.parada?.municipio && typeof stopDisplayName === 'function')
        return stopDisplayName({...known, parada:{...known.parada,nombre:fallback}});
    return fallback;
}
// Función para obtener el nombre de la parada del JSON
async function getStopName(stopId) {
    const cacheKey = `stopName_${stopId}`;

    // Intentar obtener del caché
    if (window.cacheManager) {
        const cached = window.cacheManager.get(cacheKey, 'stopNames');
        if (cached) {
            return cached;
        }
    }

    try {
        // Buscar la parada por su número
        const stop = await resolveStopMetadata(stopId);

        if (!stop) {
            throw new Error(`No se encontró la parada con el ID: ${stopId}`);
        }

        const stopName = stop.parada.nombre;

        // Guardar en caché
        if (window.cacheManager && stopName) {
            window.cacheManager.set(cacheKey, stopName, 'stopNames');
        }

        return stopName;
    } catch (error) {
        console.error('Error al obtener datos del JSON:', error);
        return null;
    }
}

// Función para obtener la ubicación de la parada del JSON
async function getStopGeo(stopId) {
    const cacheKey = `stopGeo_${stopId}`;

    // Intentar obtener del caché
    if (window.cacheManager) {
        const cached = window.cacheManager.get(cacheKey, 'stopGeo');
        if (cached) {
            return cached;
        }
    }

    try {
        // Buscar la parada por su número
        const stop = await resolveStopMetadata(stopId);

        if (!stop) {
            throw new Error(`No se encontró la parada con el ID: ${stopId}`);
        }

        const stopGeo = stop.ubicacion;

        // Guardar en caché
        if (window.cacheManager && stopGeo) {
            window.cacheManager.set(cacheKey, stopGeo, 'stopGeo');
        }

        return stopGeo;
    } catch (error) {
        console.error('Error al obtener datos del JSON:', error);
        return null;
    }
}

// Función para obtener las líneas de una parada
async function getStopLines(stopId, signal = undefined) {
    try {
        // Buscar la parada por su número
        const stop = await resolveStopMetadata(stopId, signal);

        if (!stop) {
            throw new Error(`No se encontró la parada con el ID: ${stopId}`);
        }

        // Extraer las líneas de la parada
        const lines = stop.lineas.ordinarias;

        return lines;
    } catch (error) {
        if (!signal?.aborted) console.error('Error al obtener datos del JSON:', error);
        return null;
    }
}
// Keep the same occupancy vocabulary/icons in the card and expanded panel.
const BUS_OCCUPANCY_LABELS = {no:'Sin datos de ocupación',empty:'Todos los asientos están libres',
    many:'Hay bastantes asientos libres',few:'Hay pocos asientos libres',
    standing:'No hay asientos, solo de pie',crushed:'No hay casi hueco libre',
    full:'Bus lleno, no hay sitios',not:'Bus lleno, no admite más personas'};
function normalizeBusOccupancy(value) {
    if (typeof value !== 'string') return null;
    const status = value.split('_')[0].replace(/"/g,'').trim().toLowerCase();
    return Object.hasOwn(BUS_OCCUPANCY_LABELS,status) ? status : null;
}
function busIdentity(value) {
    if (value == null) return null;
    const id = String(value).trim();
    return id && !['null','undefined'].includes(id.toLowerCase()) ? id : null;
}
// Distinguish an authoritative empty response from an unavailable request.
async function fetchBusInfoResult(tripId, signal = undefined, expectedVehicleId = null) {
    try {
        const response = await fetchApi('/v2/busPosition/' + encodeURIComponent(tripId),true,signal);
        if (!response.ok) return {status:'error'};
        const data = await response.json();
        if (!Array.isArray(data)) {
            // Exact documented absence response from the existing endpoint.
            if (data?.error === 'No hay datos disponibles en tiempo real para el viaje ' + tripId + '.')
                return {status:'absent'};
            return {status:'error'};
        }
        if (!data.length) return {status:'absent'};
        const exact = data.filter(info=>info && typeof info==='object' &&
            [info.tripId,info.trip_id].filter(id=>id!=null).every(id=>String(id)===String(tripId)));
        const expected = busIdentity(expectedVehicleId);
        const matches = expected ? exact.filter(info=>busIdentity(info.vehicleId)===expected) : exact;
        if (!matches.length) return {status:'absent'};
        if (matches.length>1) {
            // Never select first arbitrarily when several vehicles or conflicting
            // observations claim the same trip.
            const ids = new Set(matches.map(info=>busIdentity(info.vehicleId)));
            const plates = new Set(matches.map(info=>busIdentity(info.matricula)));
            const statuses = new Set(matches.map(info=>normalizeBusOccupancy(info.ocupacion)));
            if(ids.size!==1||ids.has(null)||plates.size!==1||statuses.size!==1) return {status:'absent'};
        }
        const info=matches[0];
        return {status:'ok',info:{...info,ocupacion:normalizeBusOccupancy(info.ocupacion)},received:Date.now()};
    } catch (error) {
        if (!signal?.aborted) console.error('Error al recuperar info del bus:',error);
        return {status:'error'};
    }
}
async function fetchBusInfo(tripId, signal = undefined) {
    const result = await fetchBusInfoResult(tripId,signal);
    return result.status==='ok' ? result.info : null;
}

// Obtener todas los avisos y alertas
async function fetchAllBusAlerts(signal = undefined) {
    const cacheKey = 'allBusAlerts';

    // Intentar obtener del caché
    if (window.cacheManager) {
        const cached = window.cacheManager.get(cacheKey, 'alerts');
        if (cached) {
            return cached;
        }
    }

    try {
        const response = await fetchApi('/alertas/', true, signal);

        if (!response.ok) {
            // Si la respuesta no es exitosa, devuelve un array vacío
            return [];
        }

        const data = await response.text(); // Obtiene la respuesta como texto

        try {
            // Intenta parsear el texto a JSON
            const alerts = JSON.parse(data);

            // Guardar en caché
            if (window.cacheManager) {
                window.cacheManager.set(cacheKey, alerts, 'alerts');
            }

            return alerts;
        } catch (error) {
            // Si el parseo falla (por ejemplo, si está vacío o no es JSON válido), devuelve un array vacío
            console.log('Error al recuperar alertas:', error);
            return [];
        }
    } catch (error) {
        console.error('Error al recuperar alertas:', error);
        return []; // Retorna un array vacío en caso de error
    }
}

// Filtrar y mostrar solo las alertas de una línea en concreto
function filterBusAlerts(alerts, busLine) {
    // Verifica si alerts es array y no está vacío
    if (!Array.isArray(alerts) || alerts.length === 0) {
        return [];
    }

    // Para el banner general solo deben entrar avisos sin parada ni línea.
    // Las alertas de una parada que no tienen línea también traen
    // `ruta.linea === null`, pero no son avisos generales.
    return alerts.filter(alert => {
        const route = alert && alert.ruta;
        if (!route) {
            return false;
        }

        if (busLine === null) {
            return route.parada === null && route.linea === null;
        }

        // Si la alerta es para una línea específica, la incluimos si coincide.
        // El API puede devolver el identificador como número o como texto.
        return route.linea !== null
            && route.linea !== undefined
            && String(route.linea) === String(busLine);
    });
}

// Filtrar y mostrar las alertas de una parada específica
// TODO: Añadir la llamada cuando mostrarmos el nombre de las paradas
function filterAlertsByStop(alerts, stopNumber) {
    // Verifica si alerts es array y no está vacío
    if (!Array.isArray(alerts) || alerts.length === 0) {
        return [];
    }

    // Filtra las alertas para la parada específica
    return alerts.filter(alert => {
        // Si la alerta es global (no tiene ni parada ni línea especificada) la incluimos
        if (alert.ruta.parada === null && alert.ruta.linea === null) {
            return true;
        }
        // Si la alerta es para una parada específica, la incluimos si coincide con stopNumber
        return alert.ruta.parada === stopNumber;
    });
}

// Obtener el listado de paradas suprimidas
async function fetchSuppressedStops(signal = undefined) {
    const cacheKey = 'suppressedStops';

    // Intentar obtener del caché
    if (window.cacheManager) {
        const cached = window.cacheManager.get(cacheKey, 'suppressedStops');
        if (cached) {
            return cached;
        }
    }

    try {
        const response = await fetchApi('/paradas/suprimidas/', true, signal);

        if (!response.ok) {
            // Si la respuesta no es exitosa, devuelve un array vacío
            return [];
        }

        const data = await response.text(); // Obtiene la respuesta como texto

        try {
            // Intenta parsear el texto a JSON
            const suppressed = JSON.parse(data);

            // Guardar en caché
            if (window.cacheManager) {
                window.cacheManager.set(cacheKey, suppressed, 'suppressedStops');
            }

            return suppressed;
        } catch (error) {
            // Si el parseo falla (por ejemplo, si está vacío o no es JSON válido), devuelve un array vacío
            console.log('Error al recuperar alertas:', error);
            return [];
        }
    } catch (error) {
        console.error('Error al recuperar alertas:', error);
        return []; // Retorna un array vacío en caso de error
    }
}

// Consultamos en el api los horarios programados
// Podemos perdirselos de sólo una parada
// O podemos especificar también línea y fecha
async function fetchScheduledBuses(stopNumber, lineNumber, date, routeId = null, signal = undefined) {
    const pending = signal ? (datedSchedulePending.get(signal) || new Map()) : unscopedSchedulePending;
    if (signal && !datedSchedulePending.has(signal)) datedSchedulePending.set(signal, pending);
    const key = JSON.stringify([stopNumber, lineNumber, date, routeId]);
    if (pending.has(key)) return pending.get(key);
    const task = fetchScheduledBusesOnce(stopNumber, lineNumber, date, routeId, signal)
        .finally(() => pending.delete(key));
    pending.set(key, task);
    return task;
}
const datedSchedulePending = new WeakMap();
const unscopedSchedulePending = new Map();
async function fetchScheduledBusesOnce(stopNumber, lineNumber, date, routeId = null, signal = undefined) {

    const baseCacheKey = `busSchedule_${stopNumber}`;
    let cacheKey = routeId
        ? `${baseCacheKey}_route_${encodeURIComponent(String(routeId))}`
        : lineNumber ? `${baseCacheKey}_${lineNumber}` : baseCacheKey;
    cacheKey += date ? `_${date}` : '';

    // Usar caché inteligente si está disponible
    if (window.cacheManager) {
        const cachedData = window.cacheManager.get(cacheKey, 'busSchedule');
        if (cachedData && (!routeId || selectRouteRows(cachedData, lineNumber, routeId).length)) {
            const timetable = {...cachedData, lineas: (cachedData.lineas || []).map(row => ({...row, realtime: []}))};
            return routeId ? {...timetable, lineas: selectRouteRows(timetable, lineNumber, routeId)} : timetable;
        }
    }

    try {
        const data = await fetchRouteSchedule(stopNumber, lineNumber, date, routeId, signal);
        if (signal?.aborted) return null;
        rememberStopRoutes(stopNumber, data.lineas, !lineNumber && !routeId);

        // Almacena los nuevos datos en el caché
        if (window.cacheManager && (!routeId || data.lineas.length)) {
            // Persist only the timetable. Live observations must never acquire a new age.
            const timetable = {...data, lineas: data.lineas.map(row => ({...row, realtime: []}))};
            window.cacheManager.set(cacheKey, timetable, 'busSchedule');
        }
        return data;
    } catch (error) {
        console.error('Error al recuperar y cachear la información sobre los buses:', error);
        return null;
    }
}

/**
 * Obtiene los destinos de las líneas de autobús para una parada específica.
 * 
 * @param {string} stopNumber - El número de la parada de autobús.
 * @returns {Promise<Object>} Un objeto con los destinos de las líneas de autobús.
 * 
 * @description
 * Esta función consulta la API para obtener los destinos de las líneas de autobús.
 * Utiliza un sistema de caché para mejorar el rendimiento y reducir las llamadas a la API.
 * Los datos se almacenan en caché para futuras consultas rápidas.
 * 
 * @throws {Error} Si hay un problema con la llamada a la API.
 */
async function getBusDestinationsForStop(stopNumber) {
    const currentTime = Date.now();

    // Verificar si los datos están en caché y aún son válidos
    if (stopsDestinationsCache.data[stopNumber] && (currentTime - stopsDestinationsCache.lastUpdated < stopsDestinationsCache.cacheDuration)) {
        return stopsDestinationsCache.data[stopNumber];
    }

    const apiUrl = `/v2/parada/${encodeURIComponent(stopNumber)}`;

    try {
        const response = await fetchApi(apiUrl);
        const data = await response.json();

        rememberStopRoutes(stopNumber, data.lineas, true);
        let destinations = {};
        if (data.lineas) {
            data.lineas.forEach(linea => {
                if (linea.horarios && linea.horarios.length > 0) {
                    linea.horarios.forEach(horario => {
                        if (horario.destino) {
                            if (!destinations[linea.linea]) {
                                destinations[linea.linea] = new Set();
                            }
                            destinations[linea.linea].add(horario.destino);
                        }
                    });
                } else {
                    // Si no hay datos la tomamos del general
                    if (!destinations[linea.linea]) {
                        destinations[linea.linea] = new Set();
                    }
                    destinations[linea.linea].add(linea.destino);
                }
            });
        }

        // Convertir los conjuntos de destinos en arrays y contar los destinos únicos
        for (let line in destinations) {
            destinations[line] = Array.from(destinations[line]);
        }

        // Actualizar la caché
        stopsDestinationsCache.data[stopNumber] = destinations;
        stopsDestinationsCache.lastUpdated = currentTime;

        return destinations;
    } catch (error) {
        console.error("Error al obtener destinos para la parada", stopNumber, ":", error);
        return {};
    }
}

/**
 * Genera el HTML en base a una consulta a los horarios programados de una parada
 * 
 * @param {string} stopNumber - El número de la parada de autobús.
 * @param {string} [date] - La fecha para la cual se solicitan los horarios (opcional).
 * @returns {Promise<HTMLElement>} Un elemento HTML con los horarios programados.
 * 
 * @description 
 * Esta función consulta la API para obtener los horarios programados de los autobuses.
 * Utiliza un sistema de caché para mejorar el rendimiento y reducir las llamadas a la API.
 * Si se proporcionan lineNumber y date, la consulta será más específica.
 * Los datos se almacenan en caché para futuras consultas rápidas.
 * 
 * @throws {Error} Si hay un problema con la llamada a la API.
 */
async function displayScheduledBuses(stopNumber, date) {
    let horariosElement = document.createElement('div');
    horariosElement.className = 'horarios';
    horariosElement.id = 'horarios-' + stopNumber;

    let horariosBuses;
    let groupedHorarios = {};
    let hasScheduledService = false;
    let scheduleRequestFailed = false;
    const hasRequestedDate = date !== undefined && date !== null;
    const parsedDate = hasRequestedDate ? parseIsoScheduleDate(date) : null;
    const invalidDateMessage = hasRequestedDate && !parsedDate
        ? 'La fecha indicada no es válida. Usa el formato YYYY-MM-DD.'
        : null;

    // Mantener la fecha en formato ISO para la vista y convertirla sólo al
    // construir la consulta al API.
    date = parsedDate ? parsedDate.isoDate : null;

    // Si se proporciona una fecha, obtener todas las líneas de la parada y consultar los horarios para cada una
    if (hasRequestedDate) {
        const stopData = await resolveStopMetadata(stopNumber);
        horariosBuses = { parada: [{ parada: stopData?.parada?.nombre || `Parada ${stopNumber}` }], lineas: [] };

        if (stopData && !invalidDateMessage) {
            const allLines = [
                ...(stopData.lineas?.ordinarias || []),
                ...(stopData.lineas?.poligonos || []),
                ...(stopData.lineas?.matinales || []),
                ...(stopData.lineas?.futbol || []),
                ...(stopData.lineas?.buho || []),
                ...(stopData.lineas?.universidad || [])
            ];
            const uniqueLines = [...new Set(allLines)];
            const cleanDate = parsedDate.apiDate;

            for (const lineNumber of uniqueLines) {
                const busHorarios = await fetchScheduledBuses(stopNumber, lineNumber, cleanDate);
                if (busHorarios === null) {
                    scheduleRequestFailed = true;
                    continue;
                }
                if (busHorarios && Array.isArray(busHorarios.lineas)) {
                    busHorarios.lineas.forEach(bus => {
                        const horarios = Array.isArray(bus.horarios) ? bus.horarios : [];
                        if (horarios.some(row => Object.prototype.hasOwnProperty.call(row,'serviceDate') &&
                            (explicitScheduleServiceDate(row)!==cleanDate ||
                            (Array.isArray(busHorarios.parada) && busHorarios.parada.some(stop=>stop?.datosFecha!==undefined && String(stop.datosFecha)!==cleanDate))))) {
                            scheduleRequestFailed=true;
                            return;
                        }
                        if (horarios.length > 0) {
                            hasScheduledService = true;
                        }
                        horarios.forEach(horario => {
                            const key = JSON.stringify([routeIdOf(bus) || bus.linea, horario.destino]);
                            if (!groupedHorarios[key]) {
                                groupedHorarios[key] = {
                                    linea: bus.linea,
                                    routeId: routeIdOf(bus),
                                    route: bus,
                                    destino: horario.destino,
                                    horarios: []
                                };
                            }
                            groupedHorarios[key].horarios.push(horario);
                        });

                        // Si no hay horarios para esta línea, al menos se crea una entrada con un array vacío
                        if (horarios.length === 0 && !groupedHorarios[JSON.stringify([routeIdOf(bus) || bus.linea, bus.destino])]) {
                            groupedHorarios[JSON.stringify([routeIdOf(bus) || bus.linea, bus.destino])] = {
                                linea: bus.linea,
                                routeId: routeIdOf(bus),
                                route: bus,
                                destino: bus.destino,
                                horarios: []
                            };
                        }
                    });
                }
            }
        }
    } else {
        // Si no se proporciona una fecha, simplemente obtener los horarios de la parada sin especificar una línea
        horariosBuses = await fetchScheduledBuses(stopNumber);
        if (horariosBuses && horariosBuses.lineas) {
            horariosBuses.lineas.forEach(bus => {
                const horarios = Array.isArray(bus.horarios) ? bus.horarios : [];
                horarios.forEach(horario => {
                    const key = JSON.stringify([routeIdOf(bus) || bus.linea, horario.destino]);
                    if (!groupedHorarios[key]) {
                        groupedHorarios[key] = {
                            linea: bus.linea,
                            routeId: routeIdOf(bus),
                            route: bus,
                            destino: horario.destino,
                            horarios: []
                        };
                    }
                    groupedHorarios[key].horarios.push(horario);
                });
            });
        }
    }

    // La fecha es por defecto hoy a menos que le hayamos pasado alguna
    date = date || getTodayIsoDate();

    // Crear el campo de entrada de fecha y el botón para cambiar la fecha
    const dateInput = document.createElement('input');
    dateInput.type = 'date';
    dateInput.id = 'stopDateInput';
    dateInput.setAttribute('value', date);
    dateInput.value = date;

    // Botón para añadir parada a la lista
    const addStopButton = document.createElement('button');
    addStopButton.className = 'add-stop-to-list';
    addStopButton.innerHTML = `<span class="addLineButton" data-stop-number="${stopNumber}"> Añadir a tu lista</span>`;
    addStopButton.type = 'button';

    // Nuevo: contenedor para acciones (botón + input + explicación)
    const actionsDiv = document.createElement('div');
    actionsDiv.className = 'horarios-actions';

    // Primera línea: botón a la izquierda, input a la derecha
    const actionsRow = document.createElement('div');
    actionsRow.className = 'horarios-actions-row';
    actionsRow.appendChild(addStopButton);
    actionsRow.appendChild(dateInput);
    actionsDiv.appendChild(actionsRow);

    // Segunda línea: explicación alineada a la derecha
    const explanationDiv = document.createElement('div');
    explanationDiv.className = 'horarios-actions-explanation';
    explanationDiv.innerHTML = '<p id="stopDateExplanation">Toca para otros días</p>';
    actionsDiv.appendChild(explanationDiv);

    if (horariosBuses && horariosBuses.parada && horariosBuses.parada[0]) {
        horariosElement.innerHTML += `
            <button class="horarios-close">X</button>
            <h2>${horariosBuses.parada[0].parada}</h2>
            <p class="subheader">Horarios programados de <strong>llegada a esta parada.</strong></p>
        `;
        horariosElement.appendChild(actionsDiv);
    } else {
        horariosElement.innerHTML += `
            <button class="horarios-close">X</button>
            <h2>Parada${stopNumber}</h2>
            <p class="subheader">Horarios programados de <strong>llegada a esta parada.</strong></p>
        `;
        horariosElement.appendChild(actionsDiv);
    }

    if (invalidDateMessage) {
        horariosElement.innerHTML += `<p class="horarios-message horarios-error" role="alert">${invalidDateMessage}</p>`;
    }

    // Ordenar líneas, primer numéricas
    let orderedHorarios = Object.values(groupedHorarios).sort((a, b) => {
        // Convertir los números de línea a enteros para la comparación
        const aNumber = parseInt(a.linea, 10);
        const bNumber = parseInt(b.linea, 10);

        // Si ambos son números, compararlos numéricamente
        if (!isNaN(aNumber) && !isNaN(bNumber)) {
            return aNumber - bNumber;
        }
        // Si solo uno es un número, el número va primero
        if (!isNaN(aNumber)) {
            return -1;
        }
        if (!isNaN(bNumber)) {
            return 1;
        }
        // Si ambos son letras, compararlos alfabéticamente
        return a.linea.localeCompare(b.linea);
    })

    if (hasRequestedDate && !invalidDateMessage && !hasScheduledService && orderedHorarios.length === 0) {
        const noServiceMessage = scheduleRequestFailed
            ? 'No se han podido cargar los horarios para la fecha seleccionada. Inténtalo de nuevo.'
            : 'No hay servicio de autobús programado para esta parada en la fecha seleccionada.';
        horariosElement.innerHTML += `<p class="horarios-message" role="status">${noServiceMessage}</p>`;
    }

    // Mostramos las líneas disponibles en la cabecera a modo de índice
    orderedHorarios.forEach((group, index) => {
        horariosElement.innerHTML += `<a href="#linea-schedule-group-${index}"><span class="indice-linea linea-${escapeRouteHtml(String(group.linea).replace(/[^a-zA-Z0-9_-]/g, ''))}" style="${routeIconColors(group.route)}">${escapeRouteHtml(group.linea)}</span></a>`;
    });

    orderedHorarios.forEach((group, index) => {
        horariosElement.innerHTML += `
            <div id="linea-schedule-group-${index}" class="linea-${escapeRouteHtml(String(group.linea).replace(/[^a-zA-Z0-9_-]/g, ''))}">
                <h3 class="addLineButton" style="${routeIconColors(group.route)}" data-stop-number="${escapeRouteHtml(stopNumber)}" data-line-number="${escapeRouteHtml(group.linea)}" data-route-id="${escapeRouteHtml(group.routeId || '')}">${escapeRouteHtml(group.linea)}</h3>
                <p class="destino">${escapeRouteHtml(group.destino)}</p>
        `;
        if (group.horarios.length === 0) {
            horariosElement.innerHTML += '<p class="hora">No hay horarios programados para esta fecha</p>';
        } else {
            const clocks=group.horarios.map(scheduledClockLabel).filter(clock=>clock!==null);
            clocks.forEach(clock => {
                horariosElement.innerHTML += '<span class="hora">' + escapeRouteHtml(clock) + '</span> ';
            });
            if (!clocks.length) horariosElement.innerHTML += '<p class="horarios-message horarios-error" role="status">No se han podido cargar los horarios para la fecha seleccionada. Inténtalo de nuevo.</p>';
        }
        horariosElement.innerHTML += '</div>';
    });

    // Agregar líneas sin horarios
    if (horariosBuses && horariosBuses.lineas) {
        horariosBuses.lineas.forEach(bus => {
            if (!(bus.horarios || []).length && !groupedHorarios[JSON.stringify([routeIdOf(bus) || bus.linea, bus.destino])]) {
                horariosElement.innerHTML += `
                    <div class="linea-${bus.linea}">
                        <h3 class="addLineButton" data-stop-number="${stopNumber}" data-line-number="${escapeRouteHtml(bus.linea)}" data-route-id="${escapeRouteHtml(routeIdOf(bus) || '')}">${escapeRouteHtml(bus.linea)}</h3>
                        <p class="destino">${bus.destino}</p>
                        <p class="hora">No hay horarios programados para esta fecha</p>
                    </div>
                `;
            }
        });
    }

    horariosElement.innerHTML += '<p class="notice">Nota: Las actualizaciones de tiempos están pausadas hasta que cierre esta ventana</p>';

    return horariosElement;
}

/**
 * Añade una línea de autobús a la lista de líneas guardadas en el almacenamiento local.
 * 
 * @param {string} stopNumber - El número de la parada de autobús.
 * @param {string} lineNumber - El número de la línea de autobús.
 * @param {boolean} [confirm=false] - Si es true, se mostrará una confirmación antes de añadir la línea.
 * @returns {Promise<void>} - No devuelve nada, pero actualiza la lista de líneas y muestra mensajes de éxito o error.
 * 
 * @description
 * Esta función añade una línea de autobús a la lista de líneas guardadas en el almacenamiento local.
 * Si se proporciona solo la parada, se añaden todas las líneas de esa parada.
 * Si se proporciona tanto la parada como la línea, se añade la línea específica.
 * 
 * @throws {Error} Si no se proporciona una parada o línea válida.
 */
async function addBusLine(stopNumber, lineNumber, confirm = false, routeId = null) {

    let busLines = localStorage.getItem('busLines') ? JSON.parse(localStorage.getItem('busLines')) : [];

    // Buscar la parada en busStops usando stopNumber
    const busStops = await loadBusStops();
    const stopData = await resolveStopMetadata(stopNumber);

    // Si se ha proporcionado solo la línea
    if (!stopNumber && lineNumber) {
        showErrorPopUp('Debe especificar una parada para esta línea');
        return;
    }

    // Si no hay parada o datos de la parada
    if (!stopData) {
        showErrorPopUp('Error: Parada no encontrada o vacía');
        return;
    }

    // Si se ha proporcionado tanto la parada como la línea
    if (stopNumber && lineNumber) {

        // Si se ha llamado a la función con confirm, preguntamos antes de añadir
        if (confirm) {
            if (!window.confirm(`¿Desea añadir la línea ${lineNumber} de la parada ${stopNumber} a su lista?`)) {
                // Si el usuario cancela, no seguimos
                return;
            }
        }

        if (!routeId && !routeMetadataByStop.has(String(stopNumber))) {
            await getBusDestinationsForStop(stopNumber);
        }
        const choices = stopRouteChoices(stopNumber, lineNumber, stopData.lineas?.detalle || []);
        if (!routeId && choices.length > 1) {
            await showLineSelectionDialog(stopData, lineNumber);
            return;
        }
        if (!routeId && choices.length === 1) routeId = routeIdOf(choices[0]);
        const existsInApi = routeId
            ? choices.some(route => routeIdOf(route) === String(routeId))
            : await stopAndLineExist(stopNumber, lineNumber);

        // Si no existe la combinación linea + parada mostrar error
        if (!existsInApi) {
            showErrorPopUp('Error: Actualmente no hay información para esa línea en esa parada');
            return;
        }

        if (stopNumber && lineNumber) {
            const exists = busLines.some(function (line) {
                return favoriteKey(line) === favoriteKey({stopNumber, lineNumber, routeId});
            });
            // Si no la tenemos ya guardada, la guardamos y creamos
            if (!exists) {
                busLines.push({ stopNumber, lineNumber, ...(routeId ? { routeId: String(routeId) } : {}) });
                saveBusLines(busLines);
                updateBusList(false);

                const elementId = favoriteElementId({stopNumber, lineNumber, routeId});
                showSuccessPopUp('Línea añadida al final de tu lista', elementId);
            } else {
                // Si ya la teniamos añadida avisamos.
                const elementId = favoriteElementId({stopNumber, lineNumber, routeId});
                showSuccessPopUp('Ya tienes esa línea añadida', elementId);
            }

            // Limpiar el contenido del input lineNumber
            document.getElementById('lineNumber').value = '';

            // Limpiamos sugerencias de lineas
            document.getElementById('lineSuggestions').innerHTML = '';
        }
    }
    // Si solo se ha proporcionado la parada, añadir todas las líneas de esa parada tras confirmación
    else if (stopNumber && !lineNumber) {
        showLineSelectionDialog(stopData);
    }
}

async function showLineSelectionDialog(stopData, onlyCode = null) {
    displayLoadingSpinner();
    const dialog = document.createElement('div');
    dialog.id = 'lineSelectionDialog';
    dialog.className = 'dialog';
    dialog.style.display = 'block';

    const allLines = [
        ...(stopData.lineas.ordinarias || []),
        ...(stopData.lineas.poligonos || []),
        ...(stopData.lineas.matinales || []),
        ...(stopData.lineas.futbol || []),
        ...(stopData.lineas.buho || []),
        ...(stopData.lineas.universidad || [])
    ].sort((a, b) => {
        const aIsNumeric = /^\d+$/.test(a);
        const bIsNumeric = /^\d+$/.test(b);

        if (aIsNumeric && bIsNumeric) {
            return parseInt(a) - parseInt(b);
        } else if (aIsNumeric) {
            return -1;
        } else if (bIsNumeric) {
            return 1;
        } else {
            return a.localeCompare(b);
        }
    });

    let dialogContent = `
        <button class="dialog-close">X</button>
        <div class="dialog-content">
        <h2>${stopData.parada.nombre} (${stopData.parada.numero})</h2>
        <p class="dialog-subtitle">Selecciona todas las líneas que quieres añadir</p>
        <div class="line-list">
    `;

    // Obtener los destinos de las líneas
    const destinations = await getBusDestinationsForStop(stopData.parada.numero);

    const options = [];
    for (const line of (onlyCode ? [onlyCode] : [...new Set(allLines)])) {
        const choices = stopRouteChoices(stopData.parada.numero, line, stopData.lineas?.detalle || []);
        if (choices.length) {
            choices.forEach(route => options.push({ line: String(line), route, ambiguous: choices.length > 1 }));
        } else options.push({ line: String(line), route: null });
    }
    options.forEach(({line, route, ambiguous}, index) => {
        const description = routeDestinationLabel(route, destinations[line] || [], ambiguous) || 'Destino desconocido';
        dialogContent += `
            <label class="line-pill">
                <input type="checkbox" name="line" value="${index}">
                <span class="pill-content linea-${escapeRouteHtml(line.replace(/[^a-zA-Z0-9_-]/g, ''))}">
                    <span class="line-number">${escapeRouteHtml(line)}</span>
                    <span class="line-destination">${escapeRouteHtml(description)}</span>
                </span>
            </label>`;
    });

    dialogContent += `
        </div>
        <div class="dialog-buttons">
            <button id="addAllLines">Añadir todas</button>
            <button id="addSelectedLines" disabled>Añadir seleccionadas</button>
        </div>
        </div>
    `;

    dialog.innerHTML = dialogContent;
    document.body.appendChild(dialog);
    dialog.querySelectorAll('.pill-content').forEach((pill, index) => paintRoute(pill, options[index].route));

    const addSelectedLinesButton = document.getElementById('addSelectedLines');

    // Función para actualizar el estado del botón
    const updateButtonState = () => {
        const selectedLines = dialog.querySelectorAll('input[name="line"]:checked');
        addSelectedLinesButton.disabled = selectedLines.length === 0;
    };

    // Agregar event listener a cada checkbox
    dialog.querySelectorAll('input[name="line"]').forEach(checkbox => {
        checkbox.addEventListener('change', updateButtonState);
    });

    document.getElementById('addAllLines').addEventListener('click', () => {
        addSelectedLinesForStop(stopData, options);
        document.body.removeChild(dialog);
    });

    // Asegurarse de que el botón existe antes de añadir el event listener
    if (addSelectedLinesButton) {
        addSelectedLinesButton.addEventListener('click', () => {
            const selectedLines = Array.from(dialog.querySelectorAll('input[name="line"]:checked')).map(cb => options[Number(cb.value)]);
            addSelectedLinesForStop(stopData, selectedLines);
            document.body.removeChild(dialog);
        });
    } else {
        console.error('El botón "Añadir seleccionadas" no se encontró en el DOM');
    }

    // Añadir evento para cerrar el diálogo
    const closeButton = dialog.querySelector('.dialog-close');
    closeButton.addEventListener('click', () => {
        document.body.removeChild(dialog);
    });
    hideLoadingSpinner();
}

function addAllLinesForStop(stopData) {
    let busLines = localStorage.getItem('busLines') ? JSON.parse(localStorage.getItem('busLines')) : [];
    const allLines = [
        ...(stopData.lineas.ordinarias || []),
        ...(stopData.lineas.poligonos || []),
        ...(stopData.lineas.matinales || []),
        ...(stopData.lineas.futbol || []),
        ...(stopData.lineas.buho || []),
        ...(stopData.lineas.universidad || [])
    ];

    const stopNumber = stopData.parada.numero;

    allLines.forEach(line => {
        if (!busLines.some(bl => bl.stopNumber === stopNumber && bl.lineNumber === line)) {
            busLines.push({ stopNumber: stopNumber, lineNumber: line });
        }
    });

    // Cerramos cualquier diálogo
    closeAllDialogs(dialogIds);

    saveBusLines(busLines);
    updateBusList(false);
    showSuccessPopUp('Todas las líneas de la parada añadidas');

    // Limpiar el contenido del input stopNumber
    if (typeof clearSelectedStop === 'function') {
        clearSelectedStop();
    } else {
        document.getElementById('stopNumber').value = '';
    }

    // Limpiamos sugerencias de lineas
    document.getElementById('lineSuggestions').innerHTML = '';

    // Quitamos el glow al botón añadir
    updateGlowEffects();

    // Establecemos la URL al home
    const dialogState = {
        dialogType: 'home'
    };
    history.pushState(dialogState, document.title, '#/');

    // Hacer scroll suave a la parada
    scrollToStop(stopNumber);
}

function addSelectedLinesForStop(stopData, selectedLines) {
    let busLines = localStorage.getItem('busLines') ? JSON.parse(localStorage.getItem('busLines')) : [];

    selectedLines.forEach(option => {
        const lineNumber = typeof option === 'string' ? option : option.line;
        const routeId = typeof option === 'string' ? null : routeIdOf(option.route);
        const line = { stopNumber: stopData.parada.numero, lineNumber, ...(routeId ? {routeId} : {}) };
        if (!busLines.some(saved => favoriteKey(saved) === favoriteKey(line))) busLines.push(line);
    });

    saveBusLines(busLines);
    updateBusList(false);
    showSuccessPopUp(`${selectedLines.length} línea${selectedLines.length > 1 ? 's' : ''} añadida${selectedLines.length > 1 ? 's' : ''} a la parada`);

    // Limpiamos sugerencias de lineas
    document.getElementById('lineSuggestions').innerHTML = '';

    // Cerramos cualquier diálogo
    closeAllDialogs(dialogIds);

    // Establecemos la URL al home
    const dialogState = {
        dialogType: 'home'
    };
    history.pushState(dialogState, document.title, '#/');

    // Hacer scroll suave a la parada
    scrollToStop(stopData.parada.numero);
}

function scrollToStop(stopNumber) {
    // Hacer scroll suave a la parada cuando el elemento se haya creado
    const stopElement = document.getElementById(stopNumber);
    if (stopElement) {
        scrollToElement(stopElement);
    } else {
        // Si el elemento no existe, crear un MutationObserver para observar cambios en el contenedor de paradas
        const observer = new MutationObserver((mutationsList, observer) => {
            // Buscar el elemento en cada mutación
            const stopElement = document.getElementById(stopNumber);
            if (stopElement) {
                // Si el elemento existe, hacer scroll y desconectar el observador
                scrollToElement(stopElement);
                observer.disconnect(); // Detener la observación una vez que se haya encontrado el elemento
            }
        });

        // Seleccionar el contenedor que contiene las paradas
        const paradasContainer = document.getElementById('busList');
        if (paradasContainer) {
            // Configurar el observador para observar cambios en los hijos del contenedor
            observer.observe(paradasContainer, { childList: true });
        }
    }
}

/**
 * Guarda las líneas de autobús en el almacenamiento local.
 * 
 * @param {Array} busLines - Un array de objetos que representan las líneas de autobús.
 * @returns {void} - No devuelve nada, pero guarda las líneas en el almacenamiento local.
 * 
 * @description
 * Esta función guarda las líneas de autobús en el almacenamiento local.
 * Utiliza JSON.stringify para convertir el array de líneas en una cadena antes de guardarlo.
 * 
 * @throws {Error} Si no se proporciona un array válido de líneas.
 */
function saveBusLines(busLines) {
    localStorage.setItem('busLines', JSON.stringify(busLines));
}

/**
 * Actualiza la lista de paradas y líneas.
 * 
 * @returns {Promise<void>} - No devuelve nada, pero actualiza la lista de paradas y líneas.
 * 
 * @description
 * Esta función actualiza la lista de paradas y líneas.
 * Recupera las paradas y líneas guardadas previamente en Localstorage, crea los elementos HTML necesarios y actualiza los horarios.
 * También gestiona la visualización de alertas globales y paradas suprimidas.
 * 
 * @throws {Error} Si no se puede recuperar las paradas o líneas desde Localstorage.
 */
// A refresh owns its cancellation signal and the exact favorite snapshot.
const refreshState = { generation: 0, active: null, demandOwner: null, controller: null, cards: new WeakMap(), receipts: new WeakMap(), expiry: new WeakMap() };
const REFRESH_BUDGET = 12000;
const CARD_BUDGET = 10000;
// Future service-day probes must not consume the primary-arrival deadline.
const FUTURE_BUDGET = 18000;
function hasValidFutureSchedule(card, now = Date.now()) {
    const receipt = refreshState.receipts.get(card);
    return receipt?.realtime === false && Number.isFinite(receipt.arrival) &&
        receipt.arrival > now && (new Date(receipt.arrival).toDateString() !== new Date(now).toDateString() ||
        // At midnight a previously verified next-day schedule becomes today's
        // schedule. Keep it visible during date revalidation, not a blank card.
        (Number.isFinite(receipt.received) && new Date(receipt.received).toDateString() !==
            new Date(receipt.arrival).toDateString()));
}
function favoriteSnapshot() {
    const stored = JSON.parse(localStorage.getItem('busLines') || '[]');
    const seen = new Set();
    const lines = stored.filter(line => {
        const key = favoriteElementId(line);
        if (seen.has(key)) return false;
        seen.add(key); return true;
    });
    const fixed = JSON.parse(localStorage.getItem('fixedStops') || '[]').map(String);
    return { lines, fixed, key: JSON.stringify([lines.map(favoriteElementId), fixed]) };
}
function cancelBusRefresh() {
    refreshState.controller?.abort();
    refreshState.active = null;
    refreshState.demandOwner = null;
    refreshState.generation++;
}
function currentCard(card, generation, signal) {
    return !signal?.aborted && refreshState.generation === generation &&
        card.isConnected && refreshState.cards.get(card) === generation &&
        favoriteSnapshot().lines.some(line => favoriteElementId(line) === card.id);
}
function withDeadline(work, parentSignal, ms) {
    const controller = new AbortController();
    const abort = () => controller.abort();
    if (parentSignal?.aborted) abort();
    else parentSignal?.addEventListener('abort', abort, {once: true});
    const timer = setTimeout(abort, ms);
    let rejectAbort;
    const cancelled = new Promise((_, reject) => {
        rejectAbort = () => reject(new Error('Refresh cancelled or timed out'));
        if (controller.signal.aborted) rejectAbort();
        else controller.signal.addEventListener('abort', rejectAbort, {once: true});
    });
    return Promise.race([Promise.resolve().then(() => {
        if (controller.signal.aborted) throw new Error('Refresh cancelled or timed out');
        return work(controller.signal);
    }), cancelled]).finally(() => {
        clearTimeout(timer);
        controller.signal.removeEventListener('abort', rejectAbort);
        parentSignal?.removeEventListener('abort', abort);
        controller.abort();
    });
}
function updateBusList(isInitialLoad = false) {
    if (document.visibilityState === 'hidden') return Promise.resolve();
    const snapshot = favoriteSnapshot();
    if (refreshState.active?.key === snapshot.key && !refreshState.active.controller.signal.aborted)
        return refreshState.active.promise;
    cancelBusRefresh();
    const generation = refreshState.generation;
    const controller = new AbortController();
    refreshState.controller = controller;
    const active = {key: snapshot.key, controller, promise: null, auxiliary: [], future: []};
    refreshState.active = active;
    refreshState.demandOwner = active;
    active.promise = runBusRefresh(snapshot, generation, controller)
        .finally(() => { if (refreshState.active === active) refreshState.active = null; });
    return active.promise;
}
async function runBusRefresh({lines, fixed}, generation, controller) {
    const signal = controller.signal;
    const valid = () => !signal.aborted && generation === refreshState.generation;
    const legend = document.getElementById('legend');
    legend.style.display = lines.length ? 'block' : 'none';
    document.getElementById('removeAllButton').style.display = lines.length ? 'flex' : 'none';
    removeAlertsForUnfollowedLines(lines);
    const stops = groupByStops(lines);
    const list = document.getElementById('busList');
    const sidebar = document.getElementById('sidebar-stops');
    const ids = Object.keys(stops).sort((a,b) => {
        const ai = fixed.indexOf(a), bi = fixed.indexOf(b);
        return ai >= 0 || bi >= 0 ? (bi < 0 ? -1 : ai < 0 ? 1 : bi-ai) : a.localeCompare(b);
    });
    document.querySelectorAll('.stop-block').forEach(el => {
        if (!stops[el.id]) {
            el.querySelectorAll('.line-info').forEach(card => { if (typeof revalidateRoutePositionsForFavorite === 'function') revalidateRoutePositionsForFavorite(card,null,null); clearObservedArrival(card); clearNextPanelLiveness(card); removeExistingEventListeners(card); });
            el.remove();
        } else {
            const wanted = new Set(stops[el.id].map(favoriteElementId));
            el.querySelectorAll('.line-info').forEach(card => {
                if (!wanted.has(card.id)) { if (typeof revalidateRoutePositionsForFavorite === 'function') revalidateRoutePositionsForFavorite(card,null,null); clearObservedArrival(card); clearNextPanelLiveness(card); removeExistingEventListeners(card); card.remove(); }
            });
        }
    });
    const jobs = [];
    sidebar.innerHTML = '<h2>Tus paradas</h2><ul></ul><p class="sidebar-footer">fijará una parada arriba en la lista</p>';
    let stopIndex = 0;
    for (const id of ids) {
        const stop = document.getElementById(id) || createStopElement(id, list);
        // The initial placeholder must not persist while arrivals refresh or
        // metadata is unavailable. Keep the existing name visible.
        stop.classList.remove('skeleton');
        stop.querySelector('.stop-header')?.classList.remove('skeleton-text');
        // Moving an existing block restarts its fade animation on resume.
        if (list.children[stopIndex] !== stop) list.insertBefore(stop, list.children[stopIndex] || null);
        stopIndex++;
        const link = document.createElement('a');
        link.className = 'sidebar-stop-link'; link.dataset.stopid = id; link.href = '#' + id;
        link.textContent = stop.querySelector('.stop-name')?.textContent || id;
        const li = document.createElement('li'); li.appendChild(link); sidebar.querySelector('ul').appendChild(li);
        link.onclick = event => {
            event.preventDefault(); toogleSidebar(); closeAllDialogs(dialogIds);
            history.replaceState({dialogType:'home'}, document.title, '#/');
            scrollToElement(stop);
        };
        const sorted = [...stops[id]].sort((a,b) => {
            const an = parseInt(a.lineNumber,10), bn = parseInt(b.lineNumber,10);
            return Number.isFinite(an) && Number.isFinite(bn) ? an-bn :
                Number.isFinite(an) ? -1 : Number.isFinite(bn) ? 1 : String(a.lineNumber).localeCompare(String(b.lineNumber));
        });
        sorted.forEach((line, index) => {
            const card = document.getElementById(favoriteElementId(line)) ||
                createBusElement(favoriteElementId(line), line, index, stop, true);
            const atIndex = stop.querySelectorAll(':scope > .line-info')[index];
            if (atIndex !== card) stop.insertBefore(card, atIndex || stop.querySelector('.remove-stop, .mostrar-horarios') || null);
            refreshState.cards.set(card, generation);
            carryObservedArrival(card,generation);
            markArrivalFreshness(card);
            const receipt = refreshState.receipts.get(card);
            if (receipt?.realtime) {
                card.classList.add('refresh-pending');
                card.classList.remove('refresh-stale');
                card.title = 'Actualizando; último dato recibido anteriormente';
            }
            jobs.push({line, card});
        });
        // An appended line can land behind the existing footer. Keep both
        // original buttons at the end, in their float-compatible order.
        const remove = stop.querySelector(':scope > .remove-stop') || createRemoveStopButton(id, stop);
        let more = stop.querySelector(':scope > .mostrar-horarios');
        if (!more) {
            createMostrarHorarios(id, stop, document.getElementById('horarios-box'));
            more = stop.querySelector(':scope > .mostrar-horarios');
        } else if (more !== stop.lastElementChild) stop.appendChild(more);
        if (remove.nextElementSibling !== more) stop.insertBefore(remove, more);
    }
    if (!jobs.length) return;
    // Auxiliary data never gates the first arrival.
    Promise.all([fetchAllBusAlerts(signal), fetchSuppressedStops(signal)]).then(([alerts, suppressed]) => {
        if (!valid()) return;
        displayGlobalAlertsBanner(filterBusAlerts(alerts, null));
        for (const id of ids) {
            const stop = document.getElementById(id);
            if (!stop) continue;
            const suppressedNow = suppressed.some(s => String(s.numero) === id);
            stop.classList.toggle('suprimida', suppressedNow);
            if (!suppressedNow) stop.querySelector('.suppressedStopAlert')?.remove();
            else if (!stop.querySelector('.suppressedStopAlert')) {
                const el = document.createElement('div'); el.className = 'suppressedStopAlert';
                el.textContent = 'Parada posiblemente suprimida en este momento, consulta las alertas en las líneas para más información';
                stop.querySelector('.stop-header')?.after(el);
            }
        }
        for (const {line, card} of jobs) {
            if (!currentCard(card, generation, signal)) continue;
            const list = filterBusAlerts(alerts, line.lineNumber);
            updateLineAlerts(line.lineNumber, list);
            const icon = card.querySelector('.alert-icon');
            if (icon) icon.textContent = list.length ? '⚠️' : '';
        }
    }).catch(() => {});
    for (const id of ids) {
        const stop = document.getElementById(id);
        const sample = jobs.find(j => String(j.line.stopNumber) === id);
        // Schedule responses can provide metadata without discovery.
        if (sample) sample.card.addEventListener('stopmetadata', event => {
            if (!valid() || !stop.isConnected) return;
            const data = event.detail;
            if (data?.parada) {
                const p = data.parada;
                const displayName = favoriteStopDisplayName(id, p.parada || id);
                updateStopName(stop, '<span class="stop-name">' + escapeRouteHtml(displayName) + ' <span class="stopId">(' + escapeRouteHtml(id) + ')</span></span>', {x:p.longitud,y:p.latitud});
                sidebar.querySelectorAll('.sidebar-stop-link').forEach(link => {
                    if (link.dataset.stopid === id) link.textContent = displayName;
                });
            }
        }, {once:true, signal});
        Promise.all([getStopName(id), getStopGeo(id)]).then(([name, geo]) => {
            if (!valid() || !stop?.isConnected || !name || !geo) return;
            const displayName = favoriteStopDisplayName(id, name);
            updateStopName(stop, '<span class="stop-name">' + escapeRouteHtml(displayName) + ' <span class="stopId">(' + escapeRouteHtml(id) + ')</span></span>', geo);
            sidebar.querySelectorAll('.sidebar-stop-link').forEach(link => {
                if (link.dataset.stopid === id) link.textContent = displayName;
            });
        }).catch(() => {});
    }
    const auxiliary = refreshState.active.auxiliary;
    const expires = Date.now() + REFRESH_BUDGET;
    let auxIndex = 0, auxRunning = 0;
    function pumpAuxiliary() {
        while (valid() && auxRunning < 4 && auxIndex < auxiliary.length && Date.now() < expires) {
            const task = auxiliary[auxIndex++];
            auxRunning++;
            void withDeadline(task, signal, Math.min(5000, expires - Date.now()))
                .catch(() => {}).finally(() => { auxRunning--; pumpAuxiliary(); });
        }
    }
    let next = 0;
    let deadline = setTimeout(() => controller.abort(), REFRESH_BUDGET);
    try {
        await Promise.all(Array.from({length: Math.min(6, jobs.length)}, async () => {
            while (valid()) {
                const job = jobs[next++];
                if (!job) break;
                const {line, card} = job;
                try {
                    await withDeadline(s => fetchBusTime(line.stopNumber, line.lineNumber, card, [], line.routeId, generation, s), signal, CARD_BUDGET);
                } catch (_) {
                    if (currentCard(card, generation, signal) && !refreshState.receipts.has(card))
                        renderBusDataUnavailable(card, line.lineNumber);
                    else if (currentCard(card, generation, signal)) markRefreshFailed(card);
                }
            }
        }));
        pumpAuxiliary();
        // Search future service days only after every today's schedule has been attempted.
        let futureIndex = 0;
        const future = refreshState.active?.future || [];
        // Today’s cards have finished. Give the sequential future lookup its own
        // bounded continuation without extending today’s latency or aux budget.
        clearTimeout(deadline);
        if (valid() && future.length) deadline = setTimeout(() => controller.abort(), FUTURE_BUDGET);
        await Promise.all(Array.from({length: Math.min(4, future.length)}, async () => {
            while (valid()) {
                const task = future[futureIndex++];
                if (!task) return;
                try { await withDeadline(task.run, signal, FUTURE_BUDGET); }
                catch (_) {
                    if (currentCard(task.card, generation, signal)) {
                        if (hasValidFutureSchedule(task.card)) markRefreshFailed(task.card);
                        else renderBusDataUnavailable(task.card, task.line.lineNumber);
                    }
                }
            }
        }));
    } finally {
        clearTimeout(deadline);
        pumpAuxiliary();
        // Cards still queued at the global deadline must reach a terminal state.
        if (signal.aborted && generation === refreshState.generation) {
            for (const {line, card} of jobs) {
                if (!card.isConnected) continue;
                if (!refreshState.receipts.has(card) && card.querySelector('.skeleton, .skeleton-text, .loading'))
                    renderBusDataUnavailable(card, line.lineNumber);
                else markRefreshFailed(card);
            }
        }
    }
}
const observedCards = new WeakMap();
function carryObservedArrival(card,generation) {
    const record = observedCards.get(card);
    if (!record) return;
    if (record.arrival.expires <= Date.now() || record.favoriteId !== card.id) {
        clearObservedArrival(card); return;
    }
    record.generation = generation;
}
function sameObservationCapability(record,capability) {
    if (!record || !capability?.predictions || record.capability?.routeId !== capability.routeId) return false;
    if (record.arrival.ambiguousStop === true)
        return record.capability.stopIds.length === capability.stopIds.length &&
            record.capability.stopIds.every(id=>capability.stopIds.includes(id));
    return capability.stopIds.includes(record.arrival.stopId);
}
function observationUpdate(previous,arrival) {
    if (!previous) return arrival;
    if (previous.predictionType !== 'propagated' && arrival.predictionType === 'propagated') return previous;
    if (previous.predictionType === 'propagated' && arrival.predictionType !== 'propagated') return arrival;
    if (arrival.received < previous.received) return previous;
    if (arrival.received === previous.received) {
        if (arrival.predictionId === previous.predictionId && arrival.stopId === previous.stopId) {
            if (arrival.arrival !== previous.arrival || arrival.shapeId !== previous.shapeId ||
                arrival.destination !== previous.destination || arrival.sourceStopId !== previous.sourceStopId ||
                (arrival.predictionType !== previous.predictionType &&
                 ![arrival.predictionType,previous.predictionType].every(type=>type==='direct' || type==='retained'))) return null;
            return {...previous,predictionType:arrival.predictionType,expires:Math.min(previous.expires,arrival.expires)};
        }
        // A different observation on the same receipt is not a newer update.
        return previous;
    }
    return arrival;
}
function hasDisplayedObservation(card) {
    const record = observedCards.get(card);
    return !!(record?.surface && card.querySelector('.hora-tiempo') === record.surface);
}
function clearObservedArrival(card) {
    const record = observedCards.get(card);
    if (!record) return;
    clearTimeout(record.timer);
    observedCards.delete(card);
    if (record.fallback && hasObservationSurface(card, record)) {
        const saved = record.fallback;
        card.replaceChildren(...saved.nodes);
        card.className = saved.className;
        if (saved.title === null) card.removeAttribute('title');
        else card.setAttribute('title', saved.title);
        restoreVehicleOnObservedFallback(card);
        const alert = card.querySelector('.alert-icon');
        if (alert) alert.textContent = lineAlertsByLine.has(String(card.dataset.lineNumber)) ? '⚠️' : '';
    }
}
function hasObservationSurface(card, record) {
    return !!(record?.surface && card.querySelector('.hora-tiempo') === record.surface);
}
function paintIndependentArrival(card) {
    const record = observedCards.get(card);
    const now = Date.now();
    if (!record) return false;
    if (!card.isConnected || record.generation !== refreshState.generation ||
        document.visibilityState === 'hidden' || record.arrival.expires <= now) {
        clearObservedArrival(card);
        return false;
    }
    // A linked observation has a real trip identity and takes precedence.
    if (refreshState.receipts.get(card)?.realtime) {
        clearObservedArrival(card);
        return false;
    }
    if (!hasObservationSurface(card, record)) {
        const line = card.querySelector('.linea');
        const details = card.querySelector('.trip-info');
        const time = card.querySelector('.hora-tiempo');
        if (!line || !details || !time?.querySelector('.tiempo') || !time.querySelector('.horaLlegada')) return false;
        // Keep the actual scheduled nodes (and their listeners) off-screen for
        // fallback. The replacement is the same existing card, not a new block.
        const panel = card.querySelector('.additional-info-panel');
        record.fallback = {nodes:[...card.childNodes],className:card.className,title:card.getAttribute('title')};
        // Independent arrival does not own any vehicle observation. Cancel the
        // old selected-trip snapshot/timer; restored scheduled DOM is checked
        // again and cannot revive its previous occupancy.
        clearCardVehicleSnapshot(card);
        const lineCopy = line.cloneNode(true), detailCopy = details.cloneNode(true), timeCopy = time.cloneNode(true);
        // Reuse existing route-name accessibility and official badge color even
        // if the fallback was only a no-schedule placeholder.
        paintRoute(lineCopy, record.route);
        delete lineCopy.dataset.tripId;
        delete lineCopy.dataset.vehicleId;
        delete lineCopy.dataset.matricula;
        const occupancy = detailCopy.querySelector('.ocupacion');
        if (occupancy) {occupancy.className='ocupacion'; occupancy.textContent=''; occupancy.removeAttribute('title');}
        for (const selector of ['.destino','.diferencia']) {
            const node=detailCopy.querySelector(selector);
            if (node) node.textContent='';
        }
        // Display only the independently verified variant destination, in the
        // same existing field and with the original card's truncation rule.
        const destination = record.arrival.destination;
        const destinationNode = detailCopy.querySelector('.destino');
        if (destinationNode && destination) destinationNode.textContent =
            destination.length > 28 ? destination.substring(0,25) + '...' : destination;
        const alert = detailCopy.querySelector('.alert-icon');
        if (alert) alert.addEventListener('click', event => {event.stopPropagation(); showLineAlertsDialog(card.dataset.lineNumber);});
        card.classList.remove('programado','propagated','adelantado','retrasado','no-data','skeleton','skeleton-text','refresh-pending','refresh-stale');
        card.classList.add('realtime');
        card.removeAttribute('title');
        card.replaceChildren(lineCopy,detailCopy,timeCopy);
        record.surface = timeCopy;
        // Recreate only the existing neutral panel (favorite removal). No
        // scheduled-trip follow action or occupancy belongs to this ETA.
        createInfoPanel([],card.dataset.stopNumber,card.dataset.lineNumber,null,card.dataset.routeId || null)
            .then(neutral => {
                if (observedCards.get(card) !== record || !hasObservationSurface(card,record) ||
                    card.querySelector('.additional-info-panel')) return;
                if (panel?.classList.contains('open') || record.pendingPanelOpen) neutral.classList.add('open');
                card.appendChild(neutral);
            }).catch(()=>{});
    }
    card.classList.toggle('propagated',['propagated','retained'].includes(record.arrival.predictionType));
    const liveDestination = card.querySelector('.destino');
    if (liveDestination) { const d = record.arrival.destination || ''; liveDestination.textContent = d.length > 28 ? d.substring(0,25)+'...' : d; }
    const minutes = Math.max(0, Math.floor((record.arrival.arrival - now) / 60000));
    const time = record.surface.querySelector('.tiempo');
    time.className = 'tiempo hoy';
    time.innerHTML = minutes > 59 ? Math.floor(minutes/60) + 'h <p>' + minutes%60 + ' min' : minutes + ' <p>min';
    record.surface.querySelector('.horaLlegada').textContent =
        new Date(record.arrival.arrival).toLocaleTimeString([], {hour:'2-digit',minute:'2-digit',hour12:false});
    return true;
}
// Demand is an opt-in signal only from a foreground favorite actually in view.
// No new observer or polling: scrolling joins the next normal refresh cadence.
function activeMapPredictionStop(card,capability,session) {
    if (!session || session.controller.signal.aborted || capability?.routeId !== session.routeId ||
        String(card.dataset?.stopNumber) !== session.stopId) return null;
    if (session.routeOnly)
        return capability.stopIds.includes(session.observationStopId) ? session.observationStopId : null;
    const interest = session.independentInterest;
    // Only the saved, scheduled favorite that opened this map (not a
    // selected timetable trip or a linked/actively tracked service).
    if (!interest || interest.favoriteId !== card.id || interest.routeId !== capability.routeId ||
        capability.stopIds.length !== 1 || capability.stopIds[0] !== interest.stopId ||
        refreshState.receipts.get(card)?.realtime || window.rideTracking?.getState?.()?.active)
        return null;
    return interest.stopId;
}
function visiblePredictionFavorite(card,capability) {
    if (!card?.isConnected || document.visibilityState !== 'visible') return false;
    // The map and schedule/dialog overlays leave the list in the DOM. A
    // rectangle behind an occluding surface is not an actual consultation.
    if (document.querySelector('#mapContainer.show')) {
        const session = typeof mapSession !== 'undefined' ? mapSession : null;
        return !!activeMapPredictionStop(card,capability,session);
    }
    const rect = card.getBoundingClientRect?.();
    if (!rect || rect.width <= 0 || rect.height <= 0) return false;
    const left = Math.max(0,rect.left), right = Math.min(window.innerWidth,rect.right);
    const top = Math.max(0,rect.top), bottom = Math.min(window.innerHeight,rect.bottom);
    if (right <= left || bottom <= top) return false;
    const y = (top+bottom)/2;
    return [.25,.5,.75].some(fraction => {
        const x = left + (right-left)*fraction;
        // During the half-second exit transition the closed map still covers
        // the page visually. A closing map is not an active consultation.
        const departingMap = document.querySelector('#mapContainer:not(.show):not(.ride-tracking-active)');
        const stack = departingMap && document.elementsFromPoint?.(x,y);
        const hit = stack ? stack.find(node=>!departingMap.contains(node)) : document.elementFromPoint(x,y);
        return hit && card.contains(hit);
    });
}
function visiblePredictionStopIds(owner, routeId, generation) {
    const group = owner.demandObservationCards?.get(routeId);
    if (!group || owner.controller.signal.aborted || generation !== refreshState.generation ||
        document.visibilityState !== 'visible') return new Set();
    const ids = new Set();
    for (const [card,capability] of group) {
        if (currentCard(card,generation,owner.controller.signal) && visiblePredictionFavorite(card,capability)) {
            const activeMap = document.querySelector('#mapContainer.show') ? mapSession : null;
            const idsForCard = activeMap ? [activeMapPredictionStop(card,capability,activeMap)].filter(Boolean) : capability.stopIds;
            for (const id of idsForCard) ids.add(id);
        }
    }
    return ids;
}
async function requestDemandPredictions(owner,routeId,generation,requested = null) {
    const first = requested || visiblePredictionStopIds(owner,routeId,generation);
    const batches = predictionDemandStopBatches([...first]);
    const results = [], pendingStopIds = new Set(), sentStopIds = new Set();
    let index = 0;
    await Promise.all(Array.from({length:Math.min(2,batches.length)},async()=>{
        for (;;) {
            const batch = batches[index++];
            if (!batch) return;
            const visible = visiblePredictionStopIds(owner,routeId,generation);
            const ids = batch.filter(id=>visible.has(id));
            if (!ids.length) continue;
            try {
                ids.forEach(id=>sentStopIds.add(id));
                const response = await boundedFetch(apiEndPoint + '/v2/linePredictions/' + encodeURIComponent(routeId) +
                    '?stopIds=' + encodeURIComponent(ids.join(',')),owner.controller.signal,4500,{cache:'no-store'});
                if (!response.ok) continue;
                const body = await response.json();
                if (body?.version === 1 && Array.isArray(body.predictions) && body.state !== 'unavailable') {
                    results.push(...body.predictions.filter(p=>ids.includes(p?.stopId)));
                    if (body.state === 'pending') for (const id of ids) {
                        const found = selectObservedArrival(body,{predictions:true,routeId,stopIds:[id]});
                        if (found?.predictionType !== 'direct') pendingStopIds.add(id);
                    }
                }
            } catch (_) { /* Scheduled fallback remains; no retries on transport error. */ }
        }
    }));
    return {version:1,predictions:results,pendingStopIds,sentStopIds};
}
const PREDICTION_PENDING_RECHECK_MS = 5500;
function demandRouteState(owner,routeId) {
    owner.demandObservationStates ||= new Map();
    if (!owner.demandObservationStates.has(routeId)) owner.demandObservationStates.set(routeId, {
        requested:new Set(), pending:new Set(), inFlight:null, timer:null, started:false,
        retryUsed:false,retryQueued:false,mapQueued:null
    });
    return owner.demandObservationStates.get(routeId);
}
function startVisibleDemand(owner,routeId,generation,{retry=false,map=null}={}) {
    const signal = owner.controller.signal;
    if (signal.aborted || generation !== refreshState.generation || document.visibilityState !== 'visible') return;
    const state = demandRouteState(owner,routeId);
    if (map && (typeof mapSession === 'undefined' || mapSession !== map || map.controller.signal.aborted ||
        !document.querySelector('#mapContainer.show'))) return;
    if (state.inFlight) {
        if (retry && !state.retryUsed) state.retryQueued = true;
        if (map) state.mapQueued = map;
        return state.inFlight;
    }
    if ((retry && state.retryUsed) || (!retry && !map && state.started)) return;
    const visible = visiblePredictionStopIds(owner,routeId,generation);
    const requested = new Set([...visible].filter(id=>retry ? state.pending.has(id) : !state.requested.has(id)));
    if (!requested.size) return;
    if (retry) state.retryUsed = true;
    else state.started = true;
    requested.forEach(id=>state.requested.add(id));
    state.inFlight = requestDemandPredictions(owner,routeId,generation,requested).then(payload => {
        // An ID withheld because the view changed before its batch was sent is
        // still eligible if that exact stop becomes an explicitly opened map.
        requested.forEach(id=>{if (!payload.sentStopIds.has(id)) state.requested.delete(id);});
        if (signal.aborted || generation !== refreshState.generation) return;
        const group = owner.demandObservationCards?.get(routeId);
        for (const [card,capability] of group || []) {
            const meta = owner.demandObservationMeta?.get(card);
            try { if (meta) applyObservedPayload(owner,card,meta.route,capability,generation,meta.boarding,payload); }
            catch (_) { /* One removed/malformed card must not block other stops. */ }
        }
        if (retry || state.retryUsed || !payload.pendingStopIds.size) return;
        payload.pendingStopIds.forEach(id=>state.pending.add(id));
        if (state.timer !== null || state.retryQueued) return;
        const cancel = () => {clearTimeout(state.timer);state.timer=null;};
        state.timer = setTimeout(()=>{
            state.timer=null;signal.removeEventListener('abort',cancel);
            void startVisibleDemand(owner,routeId,generation,{retry:true});
        },PREDICTION_PENDING_RECHECK_MS);
        signal.addEventListener('abort',cancel,{once:true});
    }).catch(()=>{}).finally(()=>{
        state.inFlight=null;
        const queuedMap=state.mapQueued;state.mapQueued=null;
        const queuedRetry=state.retryQueued;state.retryQueued=false;
        if (queuedMap) void startVisibleDemand(owner,routeId,generation,{map:queuedMap});
        if (queuedRetry) void startVisibleDemand(owner,routeId,generation,{retry:true});
    });
    return state.inFlight;
}
function startOpenedMapDemand(session) {
    const owner=refreshState.demandOwner;
    if (!owner || !session || !(session.independentInterest || session.routeOnly)) return;
    // Only the exact saved favorite's capability in this already existing
    // refresh generation, never a generic line-code or standalone trip map.
    if (!owner.demandObservationCards?.has(session.routeId)) return;
    void startVisibleDemand(owner,session.routeId,refreshState.generation,{map:session});
}
function applyObservedPayload(owner,card,route,capability,generation,boarding,payload) {
    if (!currentCard(card,generation,owner.controller.signal) ||
        (capability.demand && !visiblePredictionFavorite(card,capability))) return;
    const activeMap = document.querySelector('#mapContainer.show') && typeof mapSession !== 'undefined' ? mapSession : null;
    const effectiveCapability = capability.demand && activeMap
        ? {...capability,stopIds:[activeMapPredictionStop(card,capability,activeMap)].filter(Boolean)} : capability;
    const arrival = selectObservedArrival(payload,effectiveCapability);
    if (!arrival || document.visibilityState === 'hidden' || refreshState.receipts.get(card)?.realtime) return;
    let record = observedCards.get(card);
    if (record && sameObservationCapability(record,capability)) {
        const updated = observationUpdate(record.arrival,arrival);
        if (!updated) {clearObservedArrival(card);return;}
        clearTimeout(record.timer);
        record.arrival = updated;
        record.generation = generation;
        record.route = route;
        record.boarding = boarding || record.boarding;
    } else {
        if (record) clearObservedArrival(card);
        record = {generation,arrival,route,capability,boarding,favoriteId:card.id,timer:null,fallback:null,surface:null};
        observedCards.set(card,record);
    }
    paintIndependentArrival(card);
    if (activeMap && !activeMap.routeOnly && activeMap.independentInterest &&
        activeMapPredictionStop(card,capability,activeMap) === record.arrival.stopId &&
        activeMap === mapSession && document.querySelector('#mapContainer.show') &&
        hasDisplayedObservation(card)) {
        // The ETA is not identified with the formerly selected schedule
        // trip. Switch the same map to static route mode, not a new trip.
        openObservedRouteMap(card,{replaceHistory:true});
    }
    record.timer = setTimeout(() => {
        if (observedCards.get(card) !== record) return;
        clearObservedArrival(card);
        if (card.isConnected) markArrivalFreshness(card);
    },Math.max(0,record.arrival.expires-Date.now()));
}
function queueObservedArrival(card, route, generation, boarding = null) {
    const capability = validatedRouteObservations(route);
    if (typeof revalidateRoutePositionsForFavorite === 'function') revalidateRoutePositionsForFavorite(card,route,capability);
    const owner = refreshState.active;
    const prior = observedCards.get(card);
    if (prior && !sameObservationCapability(prior,capability)) clearObservedArrival(card);
    if (!capability?.predictions || !owner || !currentCard(card,generation,owner.controller.signal)) return;
    owner.observationPromises ||= new Map();
    if (capability.demand) {
        if (!capability.stopIds.every(validPredictionDemandStopId)) return;
        owner.demandObservationCards ||= new Map();
        owner.demandObservationMeta ||= new Map();
        if (!owner.demandObservationCards.has(capability.routeId)) owner.demandObservationCards.set(capability.routeId,new Map());
        owner.demandObservationCards.get(capability.routeId).set(card,capability);
        owner.demandObservationMeta.set(card,{route,boarding});
        owner.auxiliary.push(async auxSignal=>{
            if (!currentCard(card,generation,owner.controller.signal) || auxSignal.aborted) return;
            await startVisibleDemand(owner,capability.routeId,generation);
        });
        return;
    }
    owner.auxiliary.push(async auxSignal=>{
        if (!currentCard(card,generation,owner.controller.signal) || auxSignal.aborted) return;
        let pending=owner.observationPromises.get(capability.routeId);
        if (!pending) {
            pending=fetchApi('/v2/linePredictions/' + encodeURIComponent(capability.routeId),false,owner.controller.signal)
                .then(response => response.json()).catch(()=>null);
            owner.observationPromises.set(capability.routeId,pending);
        }
        const payload=await pending;
        if (!currentCard(card,generation,owner.controller.signal) || auxSignal.aborted) return;
        applyObservedPayload(owner,card,route,capability,generation,boarding,payload);
    });
}

const cardListeners = new WeakMap();
function markRefreshFailed(card) {
    card.classList.remove('refresh-pending');
    if (refreshState.receipts.get(card)?.realtime) {
        card.classList.add('refresh-stale');
        card.title = 'Último dato recibido anteriormente';
    }
}
function restoreExpiredCardActions(card) {
    const generation = refreshState.generation;
    const line = card.dataset.lineNumber;
    const stop = card.dataset.stopNumber;
    if (!line || !stop) return;
    addEventListeners(card, {}, line, stop);
    createInfoPanel([], stop, line, null, card.dataset.routeId || null).then(panel => {
        if (card.isConnected && generation === refreshState.generation &&
            !card.querySelector('.additional-info-panel')) card.appendChild(panel);
    }).catch(() => {});
}
function arrivalReceiptRemaining(received, arrival, now = Date.now()) {
    if (!Number.isFinite(received) || !Number.isFinite(arrival)) return 0;
    return Math.max(0, Math.min(received + 90000, arrival) - now);
}
// A short-lived observation belongs only to one exact card/trip/vehicle.
const vehicleSnapshots = new WeakMap();
const vehicleSnapshotTimers = new WeakMap();
function vehicleObservationExpiry(info,received,now=Date.now()) {
    if (!Number.isFinite(received) || received > now) return 0;
    let expires=received+90000;
    if (info?.receivedAt != null) {
        const source=Date.parse(info.receivedAt);
        if (!Number.isFinite(source) || source>now) return 0;
        expires=Math.min(expires,source+90000);
    }
    if (info?.timestamp != null) {
        const seconds=Number(info.timestamp);
        if (!Number.isFinite(seconds)||seconds<=0||seconds*1000>now) return 0;
        expires=Math.min(expires,seconds*1000+90000);
    }
    return expires>now?expires:0;
}
function selectedCardVehicle(previous,tripId,realtime,received,now=Date.now()) {
    // Some schedule rows have a placeholder realtime object with null ETA.
    // That is not a current vehicle observation and must not suppress the
    // existing position lookup for an otherwise scheduled trip.
    if (!tripId || !realtime || String(realtime.tripId)!==String(tripId) ||
        !(Date.parse(realtime.fechaHoraLlegada)>now)) return {record:null,explicit:false};
    const expires=vehicleObservationExpiry(realtime,received,now);
    if (!expires) return {record:null,explicit:false};
    const vehicleId=busIdentity(realtime.vehicleId),matricula=busIdentity(realtime.matricula);
    const explicit=realtime.ocupacion!==undefined;
    if (!explicit && previous?.tripId===String(tripId) && previous.vehicleId && vehicleId===previous.vehicleId &&
        previous.expires>now && (!matricula||!previous.matricula||matricula===previous.matricula))
        return {record:previous,explicit:false}; // Never renew original receipt.
    return {record:{tripId:String(tripId),vehicleId,matricula,ocupacion:normalizeBusOccupancy(realtime.ocupacion),expires},explicit};
}
function paintCardVehicle(card,record) {
    const line=card.querySelector('.linea'),occupancy=card.querySelector('.ocupacion');
    if (!line || (record&&String(line.dataset.tripId)!==record.tripId)) return;
    if (occupancy) {
        const status=record?.ocupacion;
        occupancy.className='ocupacion'+(status?' '+status:' null');
        occupancy.textContent=occupancy.title=BUS_OCCUPANCY_LABELS[status]||BUS_OCCUPANCY_LABELS.no;
    }
    if (record?.vehicleId) line.dataset.vehicleId=record.vehicleId;
    else delete line.dataset.vehicleId;
    if (record?.matricula) line.dataset.matricula=cleanMatricula(record.matricula);
    else delete line.dataset.matricula;
}
function clearCardVehicleSnapshot(card) {
    clearTimeout(vehicleSnapshotTimers.get(card));
    vehicleSnapshotTimers.delete(card);
    vehicleSnapshots.delete(card);
}
function setCardVehicleSnapshot(card,record) {
    clearCardVehicleSnapshot(card);
    if (!record || record.expires<=Date.now()) {paintCardVehicle(card,null);return;}
    vehicleSnapshots.set(card,record);
    paintCardVehicle(card,record);
    vehicleSnapshotTimers.set(card,setTimeout(()=>{
        if (vehicleSnapshots.get(card)!==record) return;
        clearCardVehicleSnapshot(card);
        if (card.isConnected&&String(card.querySelector('.linea')?.dataset.tripId)===record.tripId)
            paintCardVehicle(card,null);
    },Math.max(0,record.expires-Date.now())));
}
// A detached scheduled card can outlive its vehicle observation while a
// separate unlinked ETA is shown. Restoring it cannot revive expired icons.
function restoreVehicleOnObservedFallback(card) {
    expireNextPanelRows(card);
    const record=vehicleSnapshots.get(card);
    if (record && record.expires>Date.now() &&
        String(card.querySelector('.linea')?.dataset.tripId)===record.tripId) {
        paintCardVehicle(card,record);
    } else {
        clearCardVehicleSnapshot(card);
        paintCardVehicle(card,null);
    }
}
// Live rows in the expanded list have their own receipt deadline, even
// when the selected main card is programmed. No network or polling.
const nextPanelLiveness = new WeakMap();
function nextRowRealtimeRemaining(received, realtime, now = Date.now()) {
    if (!realtime) return 0;
    const sourceReceived = realtime.receivedAt == null ? received : Date.parse(realtime.receivedAt);
    if (!Number.isFinite(sourceReceived) || sourceReceived > now) return 0;
    return arrivalReceiptRemaining(Math.min(received, sourceReceived), Date.parse(realtime.fechaHoraLlegada), now);
}
function clearNextPanelLiveness(card) {
    const record = nextPanelLiveness.get(card);
    if (record) clearTimeout(record.timer);
    nextPanelLiveness.delete(card);
}
function bindNextPanelLiveness(card, container, buses, received) {
    clearNextPanelLiveness(card);
    if (!container) return;
    const rows = new Map();
    for (const bus of buses || []) {
        const id = busIdentity(bus.realTime?.tripId || bus.scheduled?.tripId);
        if (!id) continue;
        rows.set(id, {bus, arrival:Date.parse(bus.realTime?.fechaHoraLlegada || bus.scheduled?.fechaHoraLlegada)});
    }
    const record = {container, rows, received, timer:null};
    nextPanelLiveness.set(card, record);
    expireNextPanelRows(card);
}
function expireNextPanelRows(card, now = Date.now()) {
    const record = nextPanelLiveness.get(card);
    if (!record) return;
    clearTimeout(record.timer);
    if (!card.isConnected) { clearNextPanelLiveness(card); return; }
    // A previous generation can still own the exact visible list while a new
    // refresh is pending. Expire only that DOM, never a new/observed list.
    const container = record.container;
    if (!container.isConnected || card.querySelector('.proximos-buses') !== container) return;
    let next = Infinity, changed = false;
    for (const li of container.querySelectorAll('li')) {
        const id = li.dataset.tripId;
        const row = record.rows.get(id);
        if (!row?.bus.realTime) continue;
        const remaining = nextRowRealtimeRemaining(record.received, row.bus.realTime, now);
        if (remaining > 0) { next = Math.min(next, remaining); continue; }
        changed = true;
        const scheduled = row.bus.scheduled;
        const arrival = Date.parse(scheduled?.fechaHoraLlegada);
        if (!scheduled || busIdentity(scheduled.tripId) !== id || !Number.isFinite(arrival) || arrival <= now) {
            li.remove(); record.rows.delete(id); continue;
        }
        // Keep only the verified scheduled fallback for this exact trip.
        // Recreate its old display structure without retaining live occupancy.
        const span = document.createElement('span');
        span.className = 'programado';
        const hour = document.createElement('strong');
        hour.textContent = new Date(arrival).toLocaleString('es-ES', {hour:'2-digit', minute:'2-digit', hour12:false});
        const details = document.createElement('div');
        const occupancy = document.createElement('span');
        occupancy.className = 'ocupacion'; occupancy.dataset.tripId = id;
        details.append(occupancy, document.createTextNode(scheduled.destino || ''));
        span.append(hour, details);
        li.replaceChildren(span);
        row.bus = {...row.bus, realTime:null}; row.arrival = arrival;
    }
    if (changed) {
        const list = container.querySelector('ul');
        if (list) [...list.children].sort((a,b) =>
            (record.rows.get(a.dataset.tripId)?.arrival ?? Infinity) - (record.rows.get(b.dataset.tripId)?.arrival ?? Infinity))
            .forEach(li => list.appendChild(li));
    }
    if (Number.isFinite(next)) record.timer = setTimeout(() => {
        if (nextPanelLiveness.get(card) === record) expireNextPanelRows(card);
    }, Math.max(1,next));
}
function markArrivalFreshness(card) {
    expireNextPanelRows(card);
    if (observedCards.has(card)) {
        // Resume can invalidate request generations without invalidating the
        // still-fresh source observation on this same saved favorite.
        const current = observedCards.get(card);
        if (current.generation !== refreshState.generation && current.favoriteId === card.id &&
            document.visibilityState === 'visible' && card.isConnected)
            carryObservedArrival(card,refreshState.generation);
        if (paintIndependentArrival(card)) return;
    }
    const receipt = refreshState.receipts.get(card);
    if (!receipt) return;
    const now = Date.now();
    if (receipt.realtime && !arrivalReceiptRemaining(receipt.received, receipt.arrival, now)) {
        card.classList.remove('realtime', 'propagated', 'refresh-pending', 'refresh-stale');
        card.removeAttribute('title');
        receipt.realtime = false;
        if (Number.isFinite(receipt.scheduled) && receipt.scheduled > now) {
            receipt.arrival = receipt.scheduled;
            card.classList.add('programado');
            // Discard live vehicle actions and occupancy with the expired observation.
            clearCardVehicleSnapshot(card);
            removeExistingEventListeners(card);
            clearNextPanelLiveness(card);
            card.querySelector('.additional-info-panel')?.remove();
            const vehicle = card.querySelector('.linea');
            if (vehicle) {
                delete vehicle.dataset.tripId;
                delete vehicle.dataset.vehicleId;
                delete vehicle.dataset.matricula;
            }
            const occupancy = card.querySelector('.ocupacion');
            if (occupancy) { occupancy.className = 'ocupacion'; occupancy.textContent = ''; occupancy.removeAttribute('title'); }
            const label = card.querySelector('.horaLlegada');
            if (label) label.textContent = new Date(receipt.scheduled).toLocaleTimeString([], {hour:'2-digit', minute:'2-digit', hour12:false});
            const diff = card.querySelector('.diferencia');
            if (diff) diff.textContent = 'programado';
        } else {
            refreshState.receipts.delete(card);
            renderBusDataUnavailable(card, card.dataset.lineNumber);
            restoreExpiredCardActions(card);
            return;
        }
    }
    const minutes = Math.max(0, Math.floor((receipt.arrival - now) / 60000));
    if (receipt.arrival <= now) {
        refreshState.receipts.delete(card);
        renderBusDataUnavailable(card, card.dataset.lineNumber);
        restoreExpiredCardActions(card);
        return;
    }
    const time = card.querySelector('.tiempo');
    if (!receipt.realtime && new Date(receipt.arrival).toDateString() !== new Date(now).toDateString()) {
        if (time) {
            time.className = 'tiempo futuro';
            time.textContent = ['Domingo','Lunes','Martes','Miércoles','Jueves','Viernes','Sábado'][new Date(receipt.arrival).getDay()];
        }
        return;
    }
    if (time) time.innerHTML = minutes > 59 ? Math.floor(minutes/60) + 'h <p>' + minutes%60 + ' min' : minutes + ' <p>min';
}
// El diálogo de avisos vive fuera de las tarjetas porque las tarjetas se
// reconstruyen cada 30 segundos. Mantener un único estado evita que una
// actualización cierre el diálogo o acumule elementos/listeners duplicados.
const lineAlertsByLine = new Map();
let activeLineAlertsLine = null;

function removeAlertsForUnfollowedLines(busLines) {
    const followedLineNumbers = new Set(
        busLines.map(line => String(line.lineNumber))
    );

    for (const lineNumber of lineAlertsByLine.keys()) {
        if (!followedLineNumbers.has(lineNumber)) {
            lineAlertsByLine.delete(lineNumber);
            if (activeLineAlertsLine === lineNumber) {
                hideLineAlertsDialog();
            }
        }
    }
}

function ensureLineAlertsDialog() {
    const dialog = document.getElementById('lineAlertsDialog');
    if (!dialog) {
        return null;
    }

    if (dialog.dataset.listenersBound !== 'true') {
        const closeButton = document.getElementById('lineAlertsDialogClose');
        if (closeButton) {
            closeButton.addEventListener('click', hideLineAlertsDialog);
        }
        dialog.dataset.listenersBound = 'true';
    }

    return dialog;
}

function getLineAlertClass(lineNumber) {
    const lineClass = String(lineNumber).replace(/[^a-zA-Z0-9_-]/g, '');
    return lineClass ? `linea-${lineClass}` : '';
}

function splitLineAlertDescription(description) {
    const normalized = String(description || '')
        .replace(/\r\n?/g, '\n')
        .trim();

    if (!normalized) {
        return [];
    }

    return normalized
        .split(/\n{2,}|\s+-\s+(?=[^:\n]{1,80}:\s*)/)
        .map(section => section.trim())
        .filter(Boolean)
        .map(section => {
            const labelMatch = section.match(/^([^:\n]{1,80}):\s*(.*)$/s);
            if (!labelMatch) {
                return { label: '', text: section };
            }
            return {
                label: labelMatch[1].trim(),
                text: labelMatch[2].trim(),
            };
        });
}

function getLineAlertSummary(alert) {
    const summary = String(alert.resumen || alert.header_text || 'Aviso de servicio').trim();
    const withoutLineNumber = summary.replace(/\s+línea\s+\S+/i, '').trim();
    return withoutLineNumber || 'Aviso de servicio';
}

function renderLineAlertHeader(container, lineNumber, alert) {
    container.replaceChildren();
    container.className = 'line-alert-dialog-header';

    const lineBadge = document.createElement('span');
    const lineClass = getLineAlertClass(lineNumber);
    lineBadge.className = `line-alert-line${lineClass ? ` ${lineClass}` : ''}`;
    lineBadge.textContent = String(lineNumber);
    lineBadge.setAttribute('aria-label', `Línea ${lineNumber}`);

    const summary = document.createElement('span');
    summary.className = 'line-alert-summary';
    summary.textContent = getLineAlertSummary(alert);

    container.append(lineBadge, summary);
}

function createLineAlertItem(alert) {
    const item = document.createElement('li');
    item.className = 'line-alert-item';

    const body = document.createElement('div');
    body.className = 'line-alert-body';
    splitLineAlertDescription(alert.descripcion).forEach(section => {
        const paragraph = document.createElement('p');
        if (section.label) {
            const label = document.createElement('strong');
            label.textContent = `${section.label}:`;
            paragraph.append(label);
            if (section.text) {
                paragraph.append(` ${section.text}`);
            }
        } else {
            paragraph.textContent = section.text;
        }
        body.appendChild(paragraph);
    });

    item.appendChild(body);
    return item;
}

function renderLineAlertsDialog(lineNumber, alerts) {
    const dialog = ensureLineAlertsDialog();
    if (!dialog) {
        return;
    }

    const title = document.getElementById('lineAlertsDialogTitle');
    const header = document.getElementById('lineAlertsDialogHeader');
    const list = document.getElementById('lineAlertsDialogList');
    if (!title || !header || !list) {
        return;
    }

    title.textContent = `Avisos para la línea ${lineNumber}`;
    dialog.setAttribute('aria-label', title.textContent);
    list.replaceChildren();

    const firstAlert = alerts.find(alert => alert && alert.descripcion != null);
    if (!firstAlert) {
        header.replaceChildren();
        return;
    }

    renderLineAlertHeader(header, lineNumber, firstAlert);
    alerts.forEach(alert => {
        if (alert && alert.descripcion != null) {
            list.appendChild(createLineAlertItem(alert));
        }
    });
}

function hideLineAlertsDialog() {
    const dialog = ensureLineAlertsDialog();
    if (!dialog) {
        return;
    }

    dialog.style.display = 'none';
    dialog.setAttribute('aria-hidden', 'true');
    activeLineAlertsLine = null;
}

function showLineAlertsDialog(lineNumber) {
    const key = String(lineNumber);
    const alerts = lineAlertsByLine.get(key) || [];
    const dialog = ensureLineAlertsDialog();
    if (!dialog || alerts.length === 0) {
        return;
    }

    activeLineAlertsLine = key;
    renderLineAlertsDialog(lineNumber, alerts);
    dialog.style.display = 'flex';
    dialog.setAttribute('aria-hidden', 'false');
}

function updateLineAlerts(lineNumber, alerts) {
    const key = String(lineNumber);
    const lineAlerts = Array.isArray(alerts) ? alerts : [];

    if (lineAlerts.length > 0) {
        lineAlertsByLine.set(key, lineAlerts);
    } else {
        lineAlertsByLine.delete(key);
    }

    // Si el usuario tiene abierto el aviso de esta línea, actualizamos solo
    // su contenido y no tocamos la visibilidad del diálogo.
    if (activeLineAlertsLine === key) {
        if (lineAlerts.length > 0) {
            renderLineAlertsDialog(lineNumber, lineAlerts);
        } else {
            hideLineAlertsDialog();
        }
    }
}

/**
 * Actualiza los datos de una línea específica.
 * 
 * @param {string} stopNumber - El número de la parada.
 * @param {string} lineNumber - El número de la línea.
 * @param {HTMLElement} lineItem - El elemento HTML que representa la línea.
 * @param {Array} allAlerts - Un array de alertas de autobuses.
 * @returns {void} - No devuelve nada, pero actualiza los datos de la línea.
 * 
 * @description
 * Esta función actualiza los datos de una línea específica.
 * Recupera los datos del API, procesa los datos y actualiza el HTML de la línea.
 * También gestiona la visualización de alertas para la línea.
 * 
 * @throws {Error} Si no se puede recuperar los datos del API.
 */
function renderBusDataUnavailable(lineItem, lineNumber, alertIcon = '', message = 'Sin datos ahora') {
    clearNextPanelLiveness(lineItem);
    clearCardVehicleSnapshot(lineItem);
    refreshState.receipts.delete(lineItem);
    removeExistingEventListeners(lineItem);
    lineItem.removeAttribute('title');
    clearTimeout(refreshState.expiry.get(lineItem));
    lineItem.classList.remove(
        'skeleton', 'skeleton-text', 'realtime',
        'programado',
        'propagated',
        'loading-state',
        'skeleton',
        'skeleton-text',
        'highlight-update'
    );
    lineItem.classList.add('no-data');
    lineItem.innerHTML = `
            <div class="linea">
                <h3>${escapeRouteHtml(lineNumber)}</h3>
            </div>
            <div class="trip-info">
                <div class="ocupacion"></div>
                <div class="ruta">
                    <p class="destino"></p>
                    <span class="diferencia"></span>
                </div>
                <div class="alerta"><a class="alert-icon">${alertIcon}</a></div>
            </div>
            <div class="hora-tiempo">
                <div class="tiempo sin-datos" role="status">${message}</div>
                <div class="horaLlegada"></div>
            </div>
        `;
    if (observedCards.has(lineItem)) paintIndependentArrival(lineItem);
}

async function fetchBusTime(stopNumber, lineNumber, lineItem, allAlerts, routeId = null, generation = refreshState.generation, signal = undefined, futurePass = false, initialData = null, receivedAt = null) {
    const valid = () => currentCard(lineItem, generation, signal);
    let received;
    // URL del API con estáticos y tiempo real
    // Recuperamos si hay alertas para esa linea
    const busLineAlerts = filterBusAlerts(allAlerts, lineNumber);
    if (busLineAlerts.length) updateLineAlerts(lineNumber, busLineAlerts);
    let alertIcon = (lineAlertsByLine.get(String(lineNumber)) || busLineAlerts).length > 0 ? '⚠️' : '';

    let busesProximos;
    let busMasCercano = null;

    try {
        const scheduledData = initialData || await fetchRouteSchedule(stopNumber, lineNumber, null, routeId, signal);
        received = receivedAt ?? Date.now();
        if (!valid()) return;
        alertIcon = lineAlertsByLine.has(String(lineNumber)) ? '⚠️' : '';
        let panelWasOpen = !!lineItem.querySelector('.additional-info-panel.open');
        lineItem.classList.remove('no-data', 'refresh-pending', 'refresh-stale');
        lineItem.removeAttribute('title');

        // Agrupar los datos por trip_id para una mejor búsqueda
        rememberStopRoutes(stopNumber, scheduledData.lineas);
        const selectedRows = selectRouteRows(scheduledData, lineNumber, routeId);
        if (!selectedRows.length) {
            if (typeof revalidateRoutePositionsForFavorite === 'function') revalidateRoutePositionsForFavorite(lineItem,null,null);
            clearObservedArrival(lineItem);
            const ids = new Set((scheduledData.lineas || []).filter(r => String(r.linea) === String(lineNumber) || routeCodeOf(r) === String(lineNumber)).map(routeIdOf).filter(Boolean));
            const message = !routeId && ids.size > 1
                ? 'Sin datos inequívocos. Añade la ruta concreta desde el selector.'
                : 'Sin datos para esta ruta';
            renderBusDataUnavailable(lineItem, lineNumber, alertIcon, message);
            removeExistingEventListeners(lineItem);
            addEventListeners(lineItem, {}, lineNumber, stopNumber);
            const panel = await createInfoPanel([], stopNumber, lineNumber, null, routeId);
            if (valid()) lineItem.appendChild(panel);
            return;
        }
        const effectiveRouteId = routeId || routeIdOf(selectedRows[0]);
        if (!futurePass) queueObservedArrival(lineItem,selectedRows[0],generation,scheduledData.parada?.[0]);
        const combinedData = combineBusData({lineas: selectedRows}, lineNumber, effectiveRouteId, true);
        let busesLinea = combinedData[lineNumber];

        // Si no hay datos para esa línea, no hacemos nada
        if (busesLinea) {
            // Filtrar y encontrar el bus más cercano para la línea específica
            busMasCercano = await elegirBusMasCercano(busesLinea, stopNumber, lineNumber, routeId, effectiveRouteId, signal, () => {
                if (valid() && !hasValidFutureSchedule(lineItem)) {
                    renderBusDataUnavailable(lineItem, lineNumber, alertIcon, '');
                    const time = lineItem.querySelector('.tiempo');
                    if (time) time.className = 'tiempo loading';
                }
            }, !futurePass);
            if (!valid()) return;
            if (busMasCercano?.pendingFuture) {
                refreshState.active?.future.push({card:lineItem, line:{lineNumber}, run:s =>
                    fetchBusTime(stopNumber, lineNumber, lineItem, allAlerts, routeId, generation, s, true, scheduledData, received)});
                return;
            }

            // Selection can finish long after the response was received.
            if (busMasCercano?.realTime?.fechaHoraLlegada && !arrivalReceiptRemaining(
                received, Date.parse(busMasCercano.realTime.fechaHoraLlegada))) {
                const scheduled = busMasCercano.scheduled;
                const scheduledArrival = Date.parse(scheduled?.fechaHoraLlegada);
                if (!scheduled || String(scheduled.tripId) !== String(busMasCercano.trip_id) ||
                    !Number.isFinite(scheduledArrival) || scheduledArrival <= Date.now()) {
                    renderBusDataUnavailable(lineItem, lineNumber, alertIcon);
                    restoreExpiredCardActions(lineItem);
                    return;
                }
                busMasCercano = {...busMasCercano, realTime:null};
            }

            if (busMasCercano) {
                // The user may have toggled the panel while future dates were resolving.
                panelWasOpen = !!lineItem.querySelector('.additional-info-panel.open') ||
                    (panelWasOpen && !lineItem.querySelector('.additional-info-panel'));
                lineItem.classList.remove('no-data');
                let horaLlegada, tiempoRestante, diferencia, futureDate;
                const tripId = busMasCercano.trip_id;
                const ocupacionClass = null, ocupacionDescription = 'Sin datos de ocupación';
                const vehicleId = null, matricula = null;
                let estado;
                // Si hay datos en tiempo real, usarlos, de lo contrario, usar los programados
                if (busMasCercano.realTime && busMasCercano.realTime.fechaHoraLlegada) {
                    // Crear un objeto Date con la fecha y hora de llegada
                    horaLlegada = new Date(busMasCercano.realTime.fechaHoraLlegada);
                    // Calculamos el tiempo en el cliente porque el api puede tener cacheado este cálculo
                    // Si horaLlegada es menor de 60 segundos, mostramos 0 minutos
                    if (Math.floor((horaLlegada - new Date()) / 60000) < 1) {
                        tiempoRestante = 0;
                    } else {
                        tiempoRestante = Math.floor((horaLlegada - new Date()) / 60000);
                    }
                    // Comparamos la hora de llegada programada con la hora de llegada en tiempo real sin mirar los segundos
                    // Check por si en scheduled no hay datos o es null
                    if (busMasCercano.scheduled) {
                        let realTimeArrival = horaLlegada;
                        let scheduledArrival = new Date(busMasCercano.scheduled.fechaHoraLlegada);
                        realTimeArrival.setSeconds(0);
                        scheduledArrival.setSeconds(0);
                        diferencia = Math.ceil((realTimeArrival - scheduledArrival) / 60000);
                    } else {
                        diferencia = 0;
                    }

                    let propagated_delay = 'false';
                    // Marcamos si la hora RT es propagada de una anterior
                    if (busMasCercano.realTime.propagated_delay) {
                        propagated_delay = busMasCercano.realTime.propagated_delay;

                        if (propagated_delay === 'true') {
                            lineItem.classList.add('propagated');
                        } else {
                            lineItem.classList.remove('propagated');
                        }
                    }

                    lineItem.classList.remove('programado');
                    lineItem.classList.add('realtime');
                    estado = busMasCercano.realTime.estado;
                } else {
                    // Si no hay datos en tiempo real calculamos el tiempo restante a partir de la hora de llegada programada

                    // Crear un objeto Date con la fecha y hora de llegada
                    horaLlegada = new Date(busMasCercano.scheduled.fechaHoraLlegada);

                    // Si el horaLlegada es menor de 60 segundos, mostramos 0 minutos
                    if (Math.round((horaLlegada - new Date()) / 60000) < 1) {
                        tiempoRestante = 0;
                    } else {
                        tiempoRestante = Math.floor((horaLlegada - new Date()) / 60000);
                    }

                    // Crear un objeto Date para el día actual, estableciendo la hora a medianoche
                    let hoy = new Date();
                    hoy.setHours(0, 0, 0, 0);

                    // Ajustar horaLlegada para que represente el inicio del día
                    let diaLlegada = new Date(horaLlegada.getFullYear(), horaLlegada.getMonth(), horaLlegada.getDate());

                    // Si el bus es de un día próximo
                    if (diaLlegada > hoy) {
                        futureDate = true;
                        // Si el tiempo restante es mayor de 24 horas, lo mostramos en días y horas
                        if (tiempoRestante > 1440) { // 1440 minutos equivalen a 24 horas
                            let days = Math.floor(tiempoRestante / 1440);
                            let hours = Math.floor((tiempoRestante % 1440) / 60);
                            tiempoRestante = `${days}d <p> ${hours}h`;
                        } else if (tiempoRestante > 59) {
                            let hours = Math.floor(tiempoRestante / 60);
                            let minutes = tiempoRestante % 60;
                            tiempoRestante = `${hours}h <p>${minutes} min`;
                        } else {
                            tiempoRestante = `${tiempoRestante} <p>min`;
                        }
                    }

                    lineItem.classList.remove('realtime');
                    lineItem.classList.add('programado');
                }

                // Calculos de retrasos/adelantos
                if (diferencia > 0) {
                    diferencia = `retraso ${diferencia} min`;
                    lineItem.classList.remove('adelantado');
                    lineItem.classList.add('retrasado');
                }
                else if (diferencia < 0) {
                    diferencia = `adelanto ${Math.abs(diferencia)} min`;
                    lineItem.classList.add('adelantado');
                    lineItem.classList.remove('retrasado');
                }
                else if (diferencia == 0) {
                    diferencia = "en hora";
                    lineItem.classList.remove('adelantado');
                    lineItem.classList.remove('retrasado');
                }
                else {
                    diferencia = "programado";
                    lineItem.classList.remove('adelantado');
                    lineItem.classList.remove('retrasado');
                }

                // Recuperamos el destino desde los datos del trip_id, buses con la misma línea pueden tener destinos diferentes.
                let destino = "";
                if (busMasCercano.scheduled && busMasCercano.scheduled.destino) {
                    destino = busMasCercano.scheduled.destino;
                }
                // Cortamos destino a máximo 25 caracteres
                if (destino.length > 28) {
                    destino = destino.substring(0, 25) + "...";
                }

                let horaLlegadaProgramada = new Date(busMasCercano.scheduled?.fechaHoraLlegada || horaLlegada).toLocaleString('es-ES', { hour: '2-digit', minute: '2-digit', hour12: false });

                // Formato tiempo restante a mostrar
                let tiempoRestanteHTML;
                // Por defecto los tiempos son de hoy
                let tiempoClass = 'hoy';
                // Si el bus próximo es para un día diferente mostramos el día de la semana
                if (futureDate) {
                    // Obtener el nombre del día de la semana
                    const daysOfWeek = ['Domingo', 'Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes', 'Sábado'];
                    var dayOfWeek = daysOfWeek[horaLlegada.getDay()];
                    horaLlegada = horaLlegadaProgramada;
                    tiempoRestanteHTML = dayOfWeek;
                    tiempoClass = 'futuro';
                } else if (tiempoRestante > 59) {
                    // Si el tiempo restante es mayor de 59 minutos, lo mostramos en horas y minutos
                    let horas = Math.floor(tiempoRestante / 60);
                    let minutos = tiempoRestante % 60;
                    tiempoRestanteHTML = `${horas}h <p>${minutos} min`;
                    horaLlegada = horaLlegada.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false });
                } else {
                    tiempoRestanteHTML = `${tiempoRestante} <p>min`;
                    // Pasamos la fecha y hora completa de llegada a hora HH:MM
                    horaLlegada = horaLlegada.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false });
                }

                // TODO: Solo actualizar los datos que hayan cambiado desde la anterior actualización cambiado el texto de dentro de los elementos placeholder creados por createBusElement()
                // Actualizar el HTML con los datos del bus más cercano
                lineItem.innerHTML = `
                    <div class="linea" data-trip-id="${tripId}" data-vehicle-id="${vehicleId}" data-matricula="${matricula}">
                        <h3>${escapeRouteHtml(lineNumber)}</h3>
                    </div>
                    <div class="trip-info">
                        <div class="ocupacion ${ocupacionClass}" title="${ocupacionDescription}">${ocupacionDescription}</div>
                        <div class="ruta">
                            <p class="destino">${destino}</p>
                            <span class="diferencia">${diferencia}</span>
                        </div>
                        <div class="alerta"><a class="alert-icon">${alertIcon}</a></div>
                    </div>
                    <div class="hora-tiempo">
                        <div class="tiempo ${tiempoClass}">${tiempoRestanteHTML}</div>
                        <div class="horaLlegada">${horaLlegada}</div>
                    </div>
                `;

                // Si el estado en tiempo real es SKIPPED mostramos aviso
                if (estado && estado == 'SKIPPED') {
                    lineItem.innerHTML = `
                    <div class="linea" data-trip-id="${tripId}" data-vehicle-id="${vehicleId}" data-matricula="${matricula}">
                        <h3>${escapeRouteHtml(lineNumber)}</h3>
                    </div>
                    <div class="trip-info">
                        <div class="ocupacion ${ocupacionClass}" title="${ocupacionDescription}">${ocupacionDescription}</div>
                        <div class="ruta">
                            <p class="destino">${destino}</p>
                            <span class="diferencia"></span>
                        </div>
                        <div class="alerta"><a class="alert-icon">${alertIcon}</a></div>
                    </div>
                    <div class="hora-tiempo">
                        <div class="tiempo sin-servicio">Desviado</div>
                    </div>
                `;
                }

                refreshState.receipts.set(lineItem, {
                    received, arrival: horaLlegada instanceof Date ? horaLlegada.getTime() : Date.parse(busMasCercano.realTime?.fechaHoraLlegada || busMasCercano.scheduled?.fechaHoraLlegada),
                    scheduled: Date.parse(busMasCercano.scheduled?.fechaHoraLlegada),
                    realtime: !!busMasCercano.realTime?.fechaHoraLlegada
                });
                clearTimeout(refreshState.expiry.get(lineItem));
                if (refreshState.receipts.get(lineItem).realtime) {
                    const timer = setTimeout(() => {
                        if (lineItem.isConnected) markArrivalFreshness(lineItem);
                    }, arrivalReceiptRemaining(received, refreshState.receipts.get(lineItem).arrival));
                    refreshState.expiry.set(lineItem, timer);
                }
                lineItem.dispatchEvent(new CustomEvent('stopmetadata', {detail: {parada: scheduledData.parada?.[0]}}));
                // Comprobamos si hay que mandar notificaciones
                if (!observedCards.has(lineItem)) checkAndSendBusArrivalNotification(tiempoRestante, lineNumber, stopNumber, scheduledData.parada?.[0]?.parada || stopNumber);

            } else {
                // Si no hay bus más cercano
                let destino = "";
                if (scheduledData.lineas && scheduledData.lineas[0] && scheduledData.lineas[0].destino) {
                    destino = scheduledData.lineas[0].destino;
                }
                lineItem.innerHTML = `
                    <div class="linea">
                        <h3>${escapeRouteHtml(lineNumber)}</h3>
                    </div>
                    <div class="trip-info">
                        <div class="ocupacion"></div>
                        <div class="ruta">
                            <p class="destino">${destino}</p>
                            <span class="diferencia"></span>
                        </div>
                        <div class="alerta"><a class="alert-icon">${alertIcon}</a></div>
                    </div>
                    <div class="hora-tiempo">
                        <div class="tiempo sin-servicio">Sin servicio próximo</div>
                        <div class="horaLlegada"></div>
                    </div>
                `;
            }
        } else {
            let destino = selectedRows[0]?.destino || "";
            lineItem.innerHTML = `
                    <div class="linea">
                        <h3>${escapeRouteHtml(lineNumber)}</h3>
                    </div>
                    <div class="trip-info">
                        <div class="ocupacion"></div>
                        <div class="ruta">
                            <p class="destino">${destino}</p>
                            <span class="diferencia"></span>
                        </div>
                        <div class="alerta"><a class="alert-icon">${alertIcon}</a></div>
                    </div>
                    <div class="hora-tiempo">
                        <div class="tiempo sin-servicio">Sin servicio próximo</div>
                        <div class="horaLlegada"></div>
                    </div>
                `;
        }

        // Borramos event listeners antes de añadir los nuevos
        removeExistingEventListeners(lineItem);

        // Alerts may have arrived while the schedule was pending.
        alertIcon = lineAlertsByLine.has(String(lineNumber)) ? '⚠️' : '';
        const alertElement = lineItem.querySelector('.alert-icon');
        if (alertElement) alertElement.textContent = alertIcon;
        // Eventos click a diferentes elementos generados dinámicamente
        paintRoute(lineItem.querySelector('.linea'), busMasCercano?.route || selectedRows[0]);
        const selectedTrip = busIdentity(busMasCercano?.trip_id);
        const initialVehicle = selectedCardVehicle(vehicleSnapshots.get(lineItem),selectedTrip,busMasCercano?.realTime,received);
        setCardVehicleSnapshot(lineItem,initialVehicle.record);
        addEventListeners(lineItem, { ...scheduledData, lineas: selectedRows }, lineNumber, stopNumber, busMasCercano?.route, busMasCercano?.scheduled);

        lineItem.classList.remove('skeleton', 'skeleton-text');
        const initialBuses = knownNextBuses(busMasCercano, busesLinea, lineNumber, 2, effectiveRouteId, received);
        // Keep the live observation surface painted before yielding to the
        // asynchronous panel creation. The new schedule remains its fallback.
        const retainedObservation = observedCards.get(lineItem);
        if (retainedObservation) {
            retainedObservation.pendingPanelOpen = panelWasOpen;
            paintIndependentArrival(lineItem);
        }
        const initialPanel = await createInfoPanel(initialBuses, stopNumber, lineNumber, busMasCercano, routeId);
        if (!valid()) return;
        if (panelWasOpen) {
            initialPanel.classList.add('open');
            const arrow = initialPanel.querySelector('.arrow-button');
            if (arrow) arrow.style.backgroundImage = "url('img/arrow-left-light.png')";
        }
        if (!hasDisplayedObservation(lineItem)) lineItem.appendChild(initialPanel);
        else {
            const record = observedCards.get(lineItem);
            if (record?.fallback) record.fallback.nodes.push(initialPanel);
        }
        bindNextPanelLiveness(lineItem, initialPanel.querySelector('.proximos-buses'), initialBuses, received);
        if (observedCards.has(lineItem)) paintIndependentArrival(lineItem);
        const auxiliaryValid = () => currentCard(lineItem, generation);
        refreshState.active?.auxiliary.push(async auxSignal => {
            if (!auxiliaryValid() || auxSignal.aborted || hasDisplayedObservation(lineItem)) return;
            // The primary exact realtime row already provides occupancy.
            // Avoid an unnecessary position request when its status is explicit.
            if (selectedTrip && !initialVehicle.explicit) {
                const result=await fetchBusInfoResult(selectedTrip,auxSignal,initialVehicle.record?.vehicleId);
                if (!auxiliaryValid() || auxSignal.aborted || hasDisplayedObservation(lineItem) ||
                    String(lineItem.querySelector('.linea')?.dataset.tripId)!==selectedTrip) return;
                if (result.status==='absent') setCardVehicleSnapshot(lineItem,null);
                else if (result.status==='ok') {
                    const expires=vehicleObservationExpiry(result.info,result.received);
                    const record=expires?{tripId:selectedTrip,vehicleId:busIdentity(result.info.vehicleId),
                        matricula:busIdentity(result.info.matricula),ocupacion:normalizeBusOccupancy(result.info.ocupacion),expires}:null;
                    setCardVehicleSnapshot(lineItem,record);
                }
                // On an unavailable request preserve any still-valid matching
                // snapshot; its own timer, not a refresh, ends freshness.
            }
            let buses = initialBuses;
            try {
                if (busMasCercano && busesLinea)
                    buses = await getNextBuses(busMasCercano, busesLinea, stopNumber, lineNumber, 2, routeId, effectiveRouteId, auxSignal, received);
            } catch (_) {}
            if (!auxiliaryValid() || auxSignal.aborted || hasDisplayedObservation(lineItem)) return;
            const panel = await createInfoPanel(buses, stopNumber, lineNumber, busMasCercano, routeId);
            if (auxiliaryValid() && !auxSignal.aborted && !hasDisplayedObservation(lineItem)) {
                const existing = lineItem.querySelector('.additional-info-panel');
                if (existing) {
                    // Updating the rows must not close an open panel, replace its
                    // arrow/follow action or leave the empty initial placeholder.
                    const oldRows = existing.querySelector('.proximos-buses');
                    const nextRows = panel.querySelector('.proximos-buses');
                    if (oldRows && nextRows && nextPanelRowsKey(oldRows) !== nextPanelRowsKey(nextRows)) {
                        oldRows.replaceWith(nextRows);
                        bindNextPanelLiveness(lineItem, nextRows, buses, received);
                    } else expireNextPanelRows(lineItem);
                } else {
                    lineItem.appendChild(panel);
                    bindNextPanelLiveness(lineItem, panel.querySelector('.proximos-buses'), buses, received);
                }
            }
        });
    } catch (error) {
        if (!valid()) return;
        console.warn('No se han podido cargar los datos de la línea:', error);
        if (refreshState.receipts.has(lineItem)) {
            markRefreshFailed(lineItem);
        } else {
            renderBusDataUnavailable(lineItem, lineNumber, alertIcon);
            removeExistingEventListeners(lineItem);
            addEventListeners(lineItem, {}, lineNumber, stopNumber);
            const panel = await createInfoPanel([], stopNumber, lineNumber, null, routeId);
            if (valid()) lineItem.appendChild(panel);
        }

    };
}

/**
 * Elimina los listeners de eventos existentes en un elemento específico.
 * Esto es necesario para evitar que se ejecuten múltiples listeners al mismo tiempo.
 * 
 * @param {HTMLElement} lineItem - El elemento HTML del que se deben eliminar los listeners.
 * @returns {void} - No devuelve nada, pero elimina los listeners de los elementos.
 * 
 * @description 
 * Esta función elimina los listeners de eventos existentes en un elemento específico.
 * Recorre los listeners de alerta, ocupación y línea y elimina los correspondientes.
 * 
 * @throws {Error} Si no se puede encontrar un elemento específico.
 */
function removeExistingEventListeners(lineItem) {
    cardListeners.get(lineItem)?.abort();
    cardListeners.delete(lineItem);
}

/**
 * Añade listeners a elementos generados dinámicamente.
 * 
 * @param {HTMLElement} lineItem - El elemento HTML que representa la línea.
 * @param {Object} scheduledData - Los datos programados de la línea.
 * @param {string} lineNumber - El número de la línea.
 * @returns {void} - No devuelve nada, pero añade los listeners a los elementos.
 * 
 * @description
 * Esta función añade listeners a elementos generados dinámicamente.
 * Añade un listener para la alerta, ocupación y línea.
 * 
 * @throws {Error} Si no se puede encontrar un elemento específico.
 */
function openTripMap(busData, paradaData, options = {}) {
    const mapBox = document.querySelector('#mapContainer');
    const routeOnly = options.routeOnly === true;
    const tripId = routeOnly ? null : busIdentity(busData?.tripId);
    if (!mapBox || (!routeOnly && !tripId) || !busData?.lineNumber) {
        return false;
    }

    window.globalState = window.globalState || {};
    const mapContext = {
        ...busData,
        tripId,
        routeOnly,
        // The automatic scheduled→observed replacement is the same logical
        // map; explicit new opens start a fresh view intent.
        viewIntent:options.replaceHistory === true ? mapSession?.viewIntent : null,
        independentInterest:routeOnly ? null : options.independentInterest || null,
        stopNumber: busData.stopNumber ?? paradaData?.numero ?? '',
        stopName: paradaData?.nombre || busData.stopName || '',
        stopLatitud: paradaData?.latitud ?? busData.stopLatitud ?? null,
        stopLongitud: paradaData?.longitud ?? busData.stopLongitud ?? null
    };

    // Ocultar el sidebar si estuviera abierto.
    toogleSidebar(true);

    // Mostrar el mapa y compartir el contexto con el MVP de seguimiento.
    mapBox.classList.add('show');
    if (routeOnly || mapContext.scheduledShapeScope) window.rideTracking?.clearMapContext?.();
    if (!routeOnly && !mapContext.scheduledShapeScope && typeof window.rideTracking?.setMapContext === 'function') {
        window.rideTracking.setMapContext(mapContext);
    }
    const session = startTripMapSession(mapContext, paradaData);
    updateBusMap(mapContext, paradaData, true, session);
    startOpenedMapDemand(session);

    if (options.replaceHistory === true) {
        history.replaceState({dialogType:'showTripMap'}, 'Mostrar mapa', '#/mapa/recorrido');
    } else if (options.pushHistory !== false) {
        const dialogState = {
            dialogType: 'showTripMap'
        };
        history.pushState(dialogState, `Mostrar mapa`, routeOnly ? '#/mapa/recorrido' : `#/mapa/${encodeURIComponent(tripId)}`);
        trackCurrentUrl();
    }

    // Si intervalMap ya está definido, limpiar el intervalo existente.
    if (window.globalState.intervalMap) {
        clearInterval(window.globalState.intervalMap);
        window.globalState.intervalMap = null;
    }

    if (!routeOnly) window.globalState.intervalMap = setInterval(() => updateBusMap(mapContext, paradaData, false, session), 5000);

    // Clonamos el botón para eliminar listeners anteriores y evitar acumulación.
    const oldCloseButton = mapBox.querySelector('.map-close');
    if (oldCloseButton) {
        const newCloseButton = oldCloseButton.cloneNode(true);
        oldCloseButton.parentNode.replaceChild(newCloseButton, oldCloseButton);
        newCloseButton.addEventListener('click', function () {
            if (typeof window.rideTracking?.stop === 'function') {
                window.rideTracking.stop('map-closed', { silent: true });
            }
            closeTripMapSession();
            mapBox.classList.remove('show');
            if (window.globalState.intervalMap) {
                clearInterval(window.globalState.intervalMap);
                window.globalState.intervalMap = null;
            }
            const dialogState = {
                dialogType: 'home'
            };
            history.replaceState(dialogState, document.title, '#/');
        });
    }

    return true;
}

window.openTripMap = openTripMap;
function openObservedRouteMap(card,options = {}) {
    const record = observedCards.get(card);
    if (!record || record.arrival.expires <= Date.now()) return false;
    const boarding = record.boarding;
    const stopNumber = String(card.dataset.stopNumber);
    const cachedStop = busStops.find(stop => String(stop?.parada?.numero) === stopNumber);
    return openTripMap({
        routeId:record.capability.routeId, route:record.route, lineNumber:card.dataset.lineNumber,
        shapeId:record.arrival.shapeId, observationStopId:record.arrival.stopId, stopNumber,favoriteId:card.id
    }, {
        numero:stopNumber, nombre:boarding?.parada || cachedStop?.parada?.nombre || stopNumber,
        latitud:boarding?.latitud ?? cachedStop?.ubicacion?.y,
        longitud:boarding?.longitud ?? cachedStop?.ubicacion?.x
    }, {...options,routeOnly:true});
}


function addEventListeners(lineItem, scheduledData, lineNumber, stopNumber, route = null, selectedSchedule = null) {
    removeExistingEventListeners(lineItem);
    const owner = new AbortController();
    cardListeners.set(lineItem, owner);
    const options = {signal: owner.signal};
    // Add alert icon listener
    const alertIcon = lineItem.querySelector('.alert-icon');
    if (alertIcon) {
        const alertListener = function (event) {
            event.stopPropagation();
            showLineAlertsDialog(lineNumber);
        };
        alertIcon.addEventListener('click', alertListener, options);
    }

    // Add occupancy listener para mostrar la ocupación al hacer clic
    const occupancyElement = lineItem.querySelector('.ocupacion');
    if (occupancyElement) {
        const occupancyListener = function (event) {
            event.stopPropagation();
            showNotice('', occupancyElement.textContent);
        };
        occupancyElement.addEventListener('click', occupancyListener, options);
    }

    // Add lineItem listener para mostrar el mapa al hacer clic
    const lineItemListener = function (event) {
        if (!lineItem.isConnected || owner.signal.aborted) return;
        if (hasDisplayedObservation(lineItem)) {
            event.stopPropagation();
            if (openObservedRouteMap(lineItem)) {
                if (lineItem.isConnected) scrollToElement(this);
                return;
            }
            clearObservedArrival(lineItem);
        }
        // Obtenemos el tripId del elemento hermano llamado .linea
        const brotherElement = this.firstElementChild;
        const tripId = brotherElement.getAttribute('data-trip-id');
        const vehicleId = brotherElement.getAttribute('data-vehicle-id');
        const matricula = brotherElement.getAttribute('data-matricula');

        /* Efecto visual hightlight al hacer click */
        this.classList.add('clicked');
        setTimeout(() => {
            this.classList.remove('clicked');
        }, 300);

        if (tripId && tripId !== 'undefined' && tripId !== 'null') {
            const lineData = route || scheduledData?.lineas?.find(line => String(line.linea) === String(lineNumber));
            const scheduledTrip = selectedSchedule?.shapeId && selectedSchedule?.stopId && selectedSchedule.tripId === tripId ? selectedSchedule : lineData?.horarios?.find(schedule => String(schedule.trip_id) === String(tripId));
            const realtimeTrip = lineData?.realtime?.find(realtime => String(realtime.trip_id) === String(tripId));
            const paradaData = {
                latitud: scheduledData.parada[0].latitud,
                longitud: scheduledData.parada[0].longitud,
                nombre: scheduledData.parada[0].parada,
                numero: stopNumber
            };

            const busData = {
                tripId: tripId,
                matricula: matricula,
                vehicleId: vehicleId,
                lineNumber: lineNumber,
                route: lineData,
                stopNumber: stopNumber,
                stopName: paradaData.nombre,
                arrivalLabel: this.querySelector('.horaLlegada')?.textContent.trim() || '',
                etaLabel: this.querySelector('.tiempo')?.textContent.replace(/\s+/g, ' ').trim() || '',
                arrivalTime: realtimeTrip?.fechaHoraLlegada
                    || scheduledTrip?.fechaHoraLlegada
                    || null,
                destination: scheduledTrip?.destino
                    || this.querySelector('.destino')?.textContent.trim()
                    || ''
            };

            const scheduledCard = lineItem.classList.contains('programado') && !refreshState.receipts.get(lineItem)?.realtime;
            const capability = scheduledCard ? validatedRouteObservations(lineData) : null;
            const independentInterest = scheduledCard && capability?.demand && capability.predictions &&
                capability.stopIds.length === 1 && validPredictionDemandStopId(capability.stopIds[0]) &&
                !window.rideTracking?.getState?.()?.active
                ? {favoriteId:lineItem.id,routeId:capability.routeId,stopId:capability.stopIds[0]} : null;
            const scoped = scheduledCard && selectedSchedule && typeof scheduledRoutePositionScope === 'function'
                ? scheduledRoutePositionScope(selectedSchedule,tripId,lineData,refreshState.receipts.get(lineItem),lineItem.id) : null;
            if (scoped) {
                busData.scheduledShapeScope=scoped;
                busData.favoriteId=lineItem.id;
                busData.routeId=scoped.routeId;
                busData.shapeId=scoped.shapeId;
                busData.observationStopId=scoped.stopId;
            }
            openTripMap(busData, paradaData, independentInterest ? {independentInterest} : {});
            event.stopPropagation();
        }

        scrollToElement(this);
    };
    lineItem.addEventListener('click', lineItemListener, options);
}

/**
 * Combina los datos programados y en tiempo real agrupados por trip_id.
 * 
 * @param {Object} scheduledData - Los datos programados de la línea.
 * @returns {Object} - Un objeto combinado de datos programados y en tiempo real.
 * 
 * @description
 * Esta función combina los datos programados y en tiempo real en un solo objeto.
 * 
 * @throws {Error} Si no se proporciona un objeto válido de datos programados.
 */
function combineBusData(scheduledData, requestedCode = null, routeId = null, undatedPrimary = false) {
    if (requestedCode !== null) scheduledData = {lineas: selectRouteRows(scheduledData, requestedCode, routeId)};
    let combined = {};
    const explicitDatesByLine = new Map(), ambiguousByLine = new Map();
    for (const bus of scheduledData.lineas) {
        const line=requestedCode ?? bus.linea;
        if (!explicitDatesByLine.has(line)) explicitDatesByLine.set(line,new Map());
        const dates=explicitDatesByLine.get(line);
        for (const row of bus.horarios || []) {
            if (!Object.prototype.hasOwnProperty.call(row,'serviceDate')) continue;
            const date=explicitScheduleServiceDate(row);
            const id=String(row.trip_id);
            if (!dates.has(id)) dates.set(id,new Set());
            dates.get(id).add(date);
        }
    }
    for (const [line,dates] of explicitDatesByLine)
        ambiguousByLine.set(line,new Set([...dates].filter(([,values])=>values.size>1 || values.has(null)).map(([id])=>id)));

    // Procesar los datos programados
    scheduledData.lineas.forEach(bus => {
        const linea = requestedCode ?? bus.linea;
        if (!combined[linea]) {
            combined[linea] = {};
        }

        // Procesar datos programados si existen
        if (bus.horarios && bus.horarios.length > 0) {
            bus.horarios.forEach(schedule => {
                if (Object.prototype.hasOwnProperty.call(schedule,'serviceDate') && explicitScheduleServiceDate(schedule)===null) return;
                const ambiguous=ambiguousByLine.get(linea)?.has(String(schedule.trip_id));
                const previous=combined[linea][schedule.trip_id]?.scheduled;
                if (ambiguous && previous) {
                    const old=Date.parse(previous.fechaHoraLlegada), next=Date.parse(schedule.fechaHoraLlegada), now=Date.now();
                    if (Number.isFinite(old) && (old>now ? next<=now || old<=next : next<=now && old>=next)) return;
                }
                if (!combined[linea][schedule.trip_id]) {
                    combined[linea][schedule.trip_id] = { scheduled: null, realTime: null };
                }
                combined[linea][schedule.trip_id].route = bus;
                combined[linea][schedule.trip_id].scheduled = {
                    llegada: schedule.llegada,
                    fechaHoraLlegada: schedule.fechaHoraLlegada,
                    tripId: schedule.trip_id ? schedule.trip_id.toString() : undefined,
                    destino: schedule.destino,
                    ...(Object.prototype.hasOwnProperty.call(schedule,'serviceDate') ? {serviceDate:schedule.serviceDate} : {}),
                    ...(undatedPrimary && !ambiguous && schedule.shapeId && schedule.stopId
                        ? {shapeId:schedule.shapeId,stopId:schedule.stopId,stopSequence:schedule.stop_sequence}
                        : {})
                };
            });
        }

        // Procesar datos en tiempo real
        if (bus.realtime && bus.realtime.length > 0) {
            bus.realtime.forEach(realtime => {
                if (ambiguousByLine.get(linea)?.has(String(realtime.trip_id))) return;
                // Si no existe la entrada para este trip_id, crearla
                if (!combined[linea][realtime.trip_id]) {
                    combined[linea][realtime.trip_id] = {
                        scheduled: {
                            destino: bus.destino // Usar el destino general de la línea
                        },
                        realTime: null
                    };
                }

                combined[linea][realtime.trip_id].route = bus;
                combined[linea][realtime.trip_id].realTime = {
                    llegada: realtime.llegada,
                    fechaHoraLlegada: realtime.fechaHoraLlegada,
                    tripId: realtime.trip_id ? realtime.trip_id.toString() : undefined,
                    ocupacion: realtime.ocupacion,
                    timestamp: realtime.timestamp,
                    receivedAt: realtime.receivedAt,
                    vehicleId: realtime.vehicleId ? realtime.vehicleId.toString() : undefined,
                    matricula: realtime.matricula ? realtime.matricula.toString() : undefined,
                    latitud: realtime.latitud ? realtime.latitud.toString() : undefined,
                    longitud: realtime.longitud ? realtime.longitud.toString() : undefined,
                    velocidad: realtime.velocidad ? realtime.velocidad.toString() : undefined,
                    estado: realtime.estado ? realtime.estado.toString() : undefined,
                    propagated_delay: realtime.propagated_delay ? realtime.propagated_delay : null,
                };
            });
        }
    });
    return combined;
}

// Combina los datos programados y tiempo real de dos días diferentes y agrupa por trip_id
// Esto es necesario cuando de madrugada tiene datos en tiempo real de buses cuyos datos
// programados están en el día anterior
function combineBusDataFromTwoDays(day1Data, day2Data) {
    let combined = { ...day1Data }; // Comenzamos con los datos del primer día
    // Iteramos sobre las claves del segundo día
    Object.keys(day2Data).forEach(tripId => {
        // Si el tripId ya existe en el primer día, comparamos las fechas
        if (combined[tripId]) {
            // Comparamos las fechas de llegada de los datos programados y en tiempo real
            const day1ScheduledDate = combined[tripId].scheduled ? new Date(combined[tripId].scheduled.fechaHoraLlegada) : null;
            const day2ScheduledDate = day2Data[tripId].scheduled ? new Date(day2Data[tripId].scheduled.fechaHoraLlegada) : null;
            const day1RealTimeDate = combined[tripId].realTime ? new Date(combined[tripId].realTime.fechaHoraLlegada) : null;
            const day2RealTimeDate = day2Data[tripId].realTime ? new Date(day2Data[tripId].realTime.fechaHoraLlegada) : null;

            // Si hay datos en tiempo real en el segundo día y son más recientes que los del primer día, los usamos
            if (day2RealTimeDate && (!day1RealTimeDate || day2RealTimeDate > day1RealTimeDate)) {
                combined[tripId].realTime = day2Data[tripId].realTime;
            }

            // Cuando haya datos programados de ayer y sean de horas nocturnas (0:00 a 5:00) y
            // Si no hay datos programados del primer día (hoy) o
            // Si hay datos programados en el segundo día (ayer) y son más antiguos que los del primer día (hoy)
            // Usamos los programados del segundo día (ayer)
            // Esto permite que si un bus nocturno solo tiene datos el segundo día (ayer) y no hoy, podemos usar los datos
            if (day2ScheduledDate && day2ScheduledDate.getHours() < 5 && (!day1ScheduledDate || day2ScheduledDate < day1ScheduledDate)) {
                combined[tripId].scheduled = day2Data[tripId].scheduled;
            }
        } else {
            // Si el tripId no existe, simplemente agregamos los datos del segundo día
            combined[tripId] = day2Data[tripId];
        }
    });

    return combined;
}

/**
 * Elige el bus más cercano en función de la hora actual.
 * 
 * @param {Object} buses - Un objeto que contiene los datos de los buses ordenados por tripID.
 * @param {string} stopNumber - El número de la parada.
 * @param {string} lineNumber - El número de la línea.
 * @returns {Object|null} - Un objeto que contiene los datos del bus más cercano o null si no se encuentra ninguno.
 * 
 * @description
 * Esta función elige el bus más cercano en función de la hora actual.
 * 
 * @throws {Error} Si no se proporciona un objeto válido de buses.
 */
async function elegirBusMasCercano(buses, stopNumber, lineNumber, routeId = null, identityId = routeId, signal = undefined, onNoToday = null, deferFuture = false) {
    if (!buses) return null;

    let busMasCercanoHoy = null;
    let fechaHoraLlegadaMinima = Infinity;

    const hoy = new Date();
    // GTFS service dates belong to Madrid, not the browser's locale. A
    // 24+ hour belongs to the preceding service date, not its arrival date.
    const madridFormatter = new Intl.DateTimeFormat('en-GB', {
        timeZone:'Europe/Madrid', year:'numeric', month:'2-digit', day:'2-digit',
        hour:'2-digit', hourCycle:'h23'
    });
    const madridParts = date => Object.fromEntries(madridFormatter.formatToParts(date).map(part => [part.type, part.value]));
    const dateKey = (date, offset = 0) => {
        if (!Number.isFinite(date.getTime())) return null;
        const parts = madridParts(date);
        const day = new Date(Date.UTC(Number(parts.year), Number(parts.month)-1, Number(parts.day)+offset));
        return String(day.getUTCFullYear()).padStart(4,'0') +
            String(day.getUTCMonth()+1).padStart(2,'0') + String(day.getUTCDate()).padStart(2,'0');
    };
    const todayDate = dateKey(hoy);
    const currentHour = Number(madridParts(hoy).hour);
    const yesterdayDate = dateKey(hoy,-1);
    const serviceDateOf = bus => {
        const schedule = bus?.scheduled;
        if (schedule && Object.prototype.hasOwnProperty.call(schedule,'serviceDate'))
            return explicitScheduleServiceDate(schedule);
        const hour = /^(\d{1,3}):[0-5]\d:[0-5]\d$/.exec(schedule?.llegada || '');
        return hour ? dateKey(new Date(schedule.fechaHoraLlegada), -Math.floor(Number(hour[1])/24)) : null;
    };
    const primaryHasToday = Object.values(buses).some(bus => serviceDateOf(bus) === todayDate);
    let todayChecked = primaryHasToday;
    let yesterdayUnavailable = false;
    let elapsedOvernightRows = null;

    // Función auxiliar para buscar el bus más cercano
    const buscarBusMasCercano = (buses, tripIdBusLlegado = null) => {
        let busMasCercano = null;
        let fechaHoraLlegadaMinima = Infinity;

        Object.entries(buses).forEach(([tripId, bus]) => {
            if (bus.scheduled && Object.prototype.hasOwnProperty.call(bus.scheduled,'serviceDate') &&
                serviceDateOf(bus)===null) return;
            // Verificar si el tripId actual es diferente del tripId del bus que ya llegó 
            // Ignora buses adelantados y no muestra hora programada cuando ya han llegado
            if (!tripIdBusLlegado || tripId !== tripIdBusLlegado) {
                if (bus.realTime && bus.realTime.fechaHoraLlegada) {
                    const fechaHoraLlegada = new Date(bus.realTime.fechaHoraLlegada);
                    if (fechaHoraLlegada > hoy && fechaHoraLlegada < fechaHoraLlegadaMinima) {
                        fechaHoraLlegadaMinima = fechaHoraLlegada;
                        busMasCercano = bus;
                    }
                } else if (bus.scheduled && bus.scheduled.fechaHoraLlegada) {
                    const fechaHoraLlegada = new Date(bus.scheduled.fechaHoraLlegada);
                    if (fechaHoraLlegada > hoy && fechaHoraLlegada < fechaHoraLlegadaMinima) {
                        fechaHoraLlegadaMinima = fechaHoraLlegada;
                        busMasCercano = bus;
                    }
                }
            }
        });
        return busMasCercano;
    };

    const arrival = bus => Date.parse(bus?.realTime?.fechaHoraLlegada || bus?.scheduled?.fechaHoraLlegada);
    const chooseEarlier = (a,b) => {
        if (!a) return b;
        if (!b) return a;
        // For the same exact dated scheduled trip a verified current RT row
        // wins over its scheduled time. Never blend repeating IDs across days.
        if (a.scheduled?.tripId != null && a.scheduled.tripId === b.scheduled?.tripId &&
            a.scheduled.fechaHoraLlegada === b.scheduled.fechaHoraLlegada) {
            if (a.realTime) return a;
            if (b.realTime) return b;
        }
        return arrival(a) <= arrival(b) ? a : b;
    };
    const datedRows = (data, requestedDate) => {
        if (!Array.isArray(data?.lineas) ||
            (Array.isArray(data.parada) && data.parada.some(stop =>
                stop?.datosFecha !== undefined && String(stop.datosFecha) !== requestedDate))) return null;
        const selected = selectRouteRows(data,lineNumber,identityId);
        if (!selected.length && data.lineas.length) return null;
        // A nonempty response from another service day is not an authoritative
        // empty timetable for the requested day. Never advance on that error.
        for (const row of selected) {
            if (!Array.isArray(row?.horarios) ||
                row.horarios.some(scheduled => serviceDateOf({scheduled}) !== requestedDate)) return null;
        }
        return combineBusData({lineas:selected.map(row => ({...row,realtime:[]}))},
            lineNumber, identityId)[lineNumber] || {};
    };
    const checkToday = async () => {
        if (todayChecked) return;
        const data = await fetchScheduledBuses(stopNumber, lineNumber, todayDate, routeId, signal);
        if (signal?.aborted) throw new Error('Cancelled');
        const rows = datedRows(data,todayDate);
        if (rows === null) {
            // Unknown today is not evidence that the next service is tomorrow.
            if (!busMasCercanoHoy) throw new Error('Schedule unavailable');
            return;
        }
        todayChecked = true;
        busMasCercanoHoy = chooseEarlier(busMasCercanoHoy,buscarBusMasCercano(rows));
    };
    busMasCercanoHoy = buscarBusMasCercano(buses);
    if (currentHour < 5) {
        const busesYesterdayData = await fetchScheduledBuses(stopNumber, lineNumber, yesterdayDate, routeId, signal);
        if (signal?.aborted) throw new Error('Cancelled');
        const yesterdayRows = datedRows(busesYesterdayData,yesterdayDate);
        if (yesterdayRows !== null) {
            // Only verified 24+ service from yesterday arriving this morning.
            // Compare cohorts as separate candidates: urban trip IDs recur.
            const overnight = Object.fromEntries(Object.entries(yesterdayRows).filter(([,bus]) => {
                const arrivalDate = new Date(bus.scheduled?.fechaHoraLlegada);
                return serviceDateOf(bus) === yesterdayDate && dateKey(arrivalDate) === todayDate &&
                    Number(madridParts(arrivalDate).hour) < 5 && arrivalDate > hoy;
            }));
            // The new explicit-service cohort is already verified/fetched;
            // keep it for the next-arrivals panel even if today's bus wins.
            if (Object.values(overnight).some(bus=>bus.scheduled && Object.prototype.hasOwnProperty.call(bus.scheduled,'serviceDate')))
                elapsedOvernightRows=overnight;
            busMasCercanoHoy = chooseEarlier(busMasCercanoHoy,buscarBusMasCercano(overnight));
        } else yesterdayUnavailable = true;
        // Even a valid overnight candidate may be later than today's first
        // departure if the undated response was cached before midnight.
        if (busMasCercanoHoy && !todayChecked) await checkToday();
    }

    // Verificar si el bus más cercano ya llegó (hora realtime pasada)
    if (busMasCercanoHoy && busMasCercanoHoy.realTime && busMasCercanoHoy.realTime.fechaHoraLlegada) {
        const fechaHoraLlegadaRealTime = new Date(busMasCercanoHoy.realTime.fechaHoraLlegada);
        if (fechaHoraLlegadaRealTime <= hoy) {
            const tripIdBusLlegado = busMasCercanoHoy.realTime.tripId;
            busMasCercanoHoy = null;
            fechaHoraLlegadaMinima = Infinity;
            // Buscamos el bus más cercano ignorando el bus adelantado
            busMasCercanoHoy = buscarBusMasCercano(buses, tripIdBusLlegado);
        }
    }

    // Si no se encontró un bus para hoy, buscar en los días siguientes
    if (!busMasCercanoHoy) {
        if (signal?.aborted) throw new Error("Cancelled");
        if (onNoToday) onNoToday();
        if (deferFuture) return {pendingFuture:true};
        if (!todayChecked) await checkToday();
        if (!busMasCercanoHoy && yesterdayUnavailable) throw new Error('Schedule unavailable');
        const maxDaysToLookAhead = 10; // Límite de días a buscar
        for (let i = 1; !busMasCercanoHoy && i <= maxDaysToLookAhead; i++) {
            const futureDate = dateKey(hoy,i);
            // Realizar una llamada a la API para obtener los buses programados de i días en el futuro
            const scheduledBusesFuture = await fetchScheduledBuses(stopNumber, lineNumber, futureDate, routeId, signal);
            if (signal?.aborted) throw new Error("Cancelled");
            // Agrupar los datos por trip_id para una mejor búsqueda
            const busesLinea = datedRows(scheduledBusesFuture,futureDate);
            if (busesLinea === null) throw new Error("Schedule unavailable");
            if (busesLinea) {
                busMasCercanoHoy = buscarBusMasCercano(busesLinea);
                if (busMasCercanoHoy) break;
            }
        }
    }

    return busMasCercanoHoy ? {
        trip_id: busMasCercanoHoy.realTime ? busMasCercanoHoy.realTime.tripId : busMasCercanoHoy.scheduled.tripId,
        route: busMasCercanoHoy.route,
        destination: busMasCercanoHoy.scheduled ? busMasCercanoHoy.scheduled.destino : '',
        scheduled: busMasCercanoHoy.scheduled,
        realTime: busMasCercanoHoy.realTime,
        ...(elapsedOvernightRows ? {elapsedOvernightRows} : {})
    } : null;
}

/**
 * Obtiene los buses siguientes a mostrar en la lista.
 * 
 * @param {Object} busMasCercano - El bus más cercano encontrado.
 * @param {Object} busesLinea - Los buses de la línea actual.
 * @param {string} stopNumber - El número de la parada.
 * @param {string} lineNumber - El número de la línea.
 * @param {number} numBuses - El número de buses a mostrar.
 * @returns {Array} - Un array de buses siguientes.
 * 
 * @description
 * Esta función obtiene los buses siguientes a mostrar en la lista.
 * 
 * @throws {Error} Si no se proporciona un objeto válido de buses.
 */
function nextPanelRowsKey(container) {
    // Ignore occupancy-only changes, which are fetched separately on expansion.
    return JSON.stringify([...container.querySelectorAll('li')].map(li => {
        const clone = li.cloneNode(true);
        clone.querySelectorAll('.ocupacion').forEach(node => node.remove());
        return [clone.dataset.tripId, clone.firstElementChild?.className, clone.textContent.trim()];
    }));
}
function knownNextBuses(busMasCercano, busesLinea, lineNumber, numBuses, identityId, received, additionalRows = null, now = Date.now()) {
    const arrival = bus => Date.parse(bus?.realTime?.fechaHoraLlegada || bus?.scheduled?.fechaHoraLlegada);
    const first = arrival(busMasCercano);
    if (!Number.isFinite(first)) return [];
    const candidates = new Map(), ambiguousDates = new Set();
    const collect = (rows, dated = false) => {
        for (const [id, source] of Object.entries(rows || {})) {
            // The expiry record and DOM must describe exactly the same trip.
            if (!source || busIdentity(id) !== id) continue;
            const exact = tripId => busIdentity(tripId) === id && String(tripId) === id;
            const explicit=source.scheduled && Object.prototype.hasOwnProperty.call(source.scheduled,'serviceDate')
                ? explicitScheduleServiceDate(source.scheduled) : undefined;
            if (explicit===null) continue;
            const scheduled = exact(source.scheduled?.tripId) ? source.scheduled : null;
            const realTime = exact(source.realTime?.tripId) && !dated &&
                nextRowRealtimeRemaining(received, source.realTime, now) ? source.realTime : null;
            if (!scheduled && !realTime) continue;
            const bus = {...source, scheduled, realTime};
            const time = arrival(bus);
            if (Number.isFinite(time) && time > first && time > now && id !== String(busMasCercano.trip_id)) {
                const previous = candidates.get(id);
                // A dated static row must not replace an already valid realtime
                // row for the same trip, nor appear a second time.
                const previousDate=previous?.scheduled?.serviceDate;
                if (previous && (explicit!==undefined || previousDate!==undefined) && explicit!==previousDate) {
                    ambiguousDates.add(id);
                    // Same display identity across different service days: keep the
                    // earlier verified static row only; never choose an ambiguous RT.
                    const a=previous.scheduled,b=scheduled;
                    if (!a || !b) {candidates.delete(id);continue;}
                    const chosen=Date.parse(a.fechaHoraLlegada)<=Date.parse(b.fechaHoraLlegada)?previous:bus;
                    if (Date.parse(chosen.scheduled.fechaHoraLlegada)>first && Date.parse(chosen.scheduled.fechaHoraLlegada)>now)
                        candidates.set(id,{...chosen,realTime:null});
                    else candidates.delete(id);
                } else if (ambiguousDates.has(id)) {
                    if (scheduled && Date.parse(scheduled.fechaHoraLlegada)>first && Date.parse(scheduled.fechaHoraLlegada)>now && !previous) candidates.set(id,{...bus,realTime:null});
                } else if (!previous?.realTime || bus.realTime) candidates.set(id, bus);
            }
        }
    };
    collect(busesLinea);
    // Future-date selection already returned the exact route with the full
    // service-day timetable. Reuse it instead of rendering an empty panel.
    if (busMasCercano.route) {
        const isFutureDate = new Date(first).toDateString() !== new Date(now).toDateString();
        collect(combineBusData({lineas:[busMasCercano.route]}, lineNumber, identityId)[lineNumber], isFutureDate);
    }
    collect(busMasCercano.elapsedOvernightRows, true);
    collect(additionalRows, true);
    return [...candidates.values()].sort((a,b) => arrival(a) - arrival(b)).slice(0, numBuses);
}
async function getNextBuses(busMasCercano, busesLinea, stopNumber, lineNumber, numBuses, routeId = null, identityId = routeId, signal = undefined, received = Date.now()) {
    const first = Date.parse(busMasCercano?.realTime?.fechaHoraLlegada || busMasCercano?.scheduled?.fechaHoraLlegada);
    if (!Number.isFinite(first)) return [];
    let candidates = knownNextBuses(busMasCercano, busesLinea, lineNumber, numBuses, identityId, received);
    if (candidates.length < numBuses && !signal?.aborted) {
        const date = new Date(busMasCercano.scheduled?.fechaHoraLlegada || first);
        const overnight = new Date().getHours() < 5 && date.getHours() < 5 &&
            date.toDateString() === new Date().toDateString();
        const explicit=busMasCercano.scheduled && Object.prototype.hasOwnProperty.call(busMasCercano.scheduled,'serviceDate')
            ? explicitScheduleServiceDate(busMasCercano.scheduled) : undefined;
        if (explicit===null) return candidates;
        const serviceDate = explicit ?? (overnight ? getYesterdayDate() : getFormattedDate(date));
        const data = await fetchScheduledBuses(stopNumber, lineNumber, serviceDate, routeId, signal);
        const wrongExplicitDate=data?.lineas?.some(row=>row.horarios?.some(schedule=>
            Object.prototype.hasOwnProperty.call(schedule,'serviceDate') &&
            (explicitScheduleServiceDate(schedule)!==serviceDate ||
             (Array.isArray(data.parada) && data.parada.some(stop=>stop?.datosFecha!==undefined && String(stop.datosFecha)!==serviceDate)))));
        if (data && !signal?.aborted && !wrongExplicitDate)
            candidates = knownNextBuses(busMasCercano, busesLinea, lineNumber, numBuses, identityId, received,
                combineBusData(data, lineNumber, identityId)[lineNumber]);
    }
    return candidates;
}

/**
 * Elimina una línea de autobús de la lista de líneas.
 * 
 * @param {string} stopNumber - El número de la parada.
 * @param {string} lineNumber - El número de la línea.
 * @returns {void} - No devuelve nada, pero elimina la línea de la lista.
 * 
 * @description
 * Esta función elimina una línea de autobús de la lista de líneas.
 * 
 * @throws {Error} Si no se proporciona un número de parada o línea.
 */
function removeBusLine(stopNumber, lineNumber, routeId = null) {

    let avisoBorrado = `¿Seguro que quieres borrar la línea ${lineNumber} de la parada ${stopNumber}?`;

    let busLines = localStorage.getItem('busLines') ? JSON.parse(localStorage.getItem('busLines')) : [];
    let fixedStops = localStorage.getItem('fixedStops') ? JSON.parse(localStorage.getItem('fixedStops')) : [];

    if (confirm(avisoBorrado)) {
        busLines = busLines.filter(function (line) {
            return favoriteKey(line) !== favoriteKey({stopNumber, lineNumber, routeId});
        });

        // Comprobar si quedan líneas para esa parada
        const remainingLinesForStop = busLines.filter(line => line.stopNumber === stopNumber);
        if (remainingLinesForStop.length === 0) {
            // Si no quedan líneas para esa parada, la borramos de paradas fijas
            fixedStops = fixedStops.filter(stop => stop !== stopNumber);
            localStorage.setItem('fixedStops', JSON.stringify(fixedStops));
        }

        // Si no quedan paradas, mostramos el mensaje de bienvenida de nuevo
        if (busLines.length === 0) {
            // Volvemos a mostrar el welcome-box
            showWelcomeMessage();

            // Ocultamos el boton removeallbutton
            let removeAllButton = document.getElementById('removeAllButton');
            removeAllButton.style.display = 'none';
            let horariosBox = document.getElementById('horarios-box');
            horariosBox.innerHTML = '';
        }

        saveBusLines(busLines);
        updateBusList(false);
        updateNotifications(null, stopNumber, lineNumber);
    } else {
        // El usuario eligió no eliminar las líneas de autobús
        console.log("Eliminación cancelada.");
    }
}

/**
 * Elimina una parada y todas sus líneas.
 * 
 * @param {string} stopId - El número de la parada.
 * @returns {void} - No devuelve nada, pero elimina la parada y todas sus líneas.
 * 
 * @description
 * Esta función elimina una parada y todas sus líneas.
 * 
 * @throws {Error} Si no se proporciona un número de parada.
 */
function removeStop(stopId) {
    let avisoBorrado = `¿Seguro que quieres quitar la parada ${stopId} y todas sus líneas?`;

    let busLines = localStorage.getItem('busLines') ? JSON.parse(localStorage.getItem('busLines')) : [];
    let fixedStops = localStorage.getItem('fixedStops') ? JSON.parse(localStorage.getItem('fixedStops')) : [];

    if (confirm(avisoBorrado)) {
        busLines = busLines.filter(function (line) {
            return line.stopNumber !== stopId;
        });

        // Eliminar la parada de paradas fijadas si está allí
        fixedStops = fixedStops.filter(stop => stop !== stopId);
        localStorage.setItem('fixedStops', JSON.stringify(fixedStops));

        // Si no quedan paradas, mostramos el mensaje de bienvenida de nuevo
        if (busLines.length === 0) {
            // Volvemos a mostrar el welcome-box
            showWelcomeMessage();

            // Ocultamos el boton removeallbutton
            let removeAllButton = document.getElementById('removeAllButton');
            removeAllButton.style.display = 'none';
            let horariosBox = document.getElementById('horarios-box');
            horariosBox.innerHTML = '';

            // Ocultamos el legend
            const legend = document.getElementById('legend');
            legend.style.display = 'none';
        }

        saveBusLines(busLines);
        updateBusList(false);
        updateNotifications(null, stopNumber, null);
    }
}

/**
 * Elimina todas las líneas y paradas en seguimiento.
 * 
 * @returns {void} - No devuelve nada, pero elimina todas las líneas y paradas en seguimiento.
 * 
 * @description
 * Esta función elimina todas las líneas y paradas en seguimiento.
 * 
 * @throws {Error} Si no se proporciona un número de parada o línea.
 */
function removeAllBusLines() {
    // Mostrar un cuadro de diálogo de confirmación
    if (confirm("¿Seguro que quieres borrar todas las líneas y paradas en seguimiento?")) {
        let busLines = [];
        saveBusLines(busLines);
        updateBusList(false);

        // Borramos todas las notifiaciones
        updateNotifications(null, null, null);
        // Borramos todas las paradas fijadas
        let fixedStops = [];
        localStorage.setItem('fixedStops', JSON.stringify(fixedStops));

        // Volvemos a mostrar el welcome-box
        showWelcomeMessage();

        // Ocultamos el boton removeallbutton
        let removeAllButton = document.getElementById('removeAllButton');
        removeAllButton.style.display = 'none';
        let horariosBox = document.getElementById('horarios-box');
        horariosBox.innerHTML = '';

        // Hacemos scroll arriba
        const headerTitle = document.getElementById('title');
        if (headerTitle) {
            const headerHeight = document.querySelector('header').offsetHeight;
            window.scrollTo({ top: -headerHeight, behavior: 'smooth' });
        }

        showSuccessPopUp('Borradas todas las paradas');
    } else {
        // El usuario eligió no eliminar las líneas de autobús
        console.log("Eliminación cancelada.");
    }
}

// Stop catalogue: keep recent data available immediately; coalesce background refreshes.
const DISCOVERY_CACHE_VERSION = '20261225-metro';
const DISCOVERY_REFRESH_MS = 15 * 60 * 1000;
const DISCOVERY_RETRY_MS = 60 * 1000;
let discoveryPending = null;
let discoveryLoadedAt = 0;
let discoveryRetryAt = 0;
function validDiscoveryCatalogue(data) {
    return Array.isArray(data) && data.length > 0 && data.every(stop => stop?.parada?.numero != null && typeof stop.parada.nombre === 'string');
}
function hydrateDiscoveryCatalogue() {
    if (busStops.length) return;
    try {
        const cached = JSON.parse(localStorage.getItem('busStops') || 'null');
        if (validDiscoveryCatalogue(cached?.data)) {
            busStops = cached.data;
            discoveryLoadedAt = cached.version === DISCOVERY_CACHE_VERSION ? Date.parse(cached.timestamp) || 0 : 0;
            rememberDiscoveryRoutes(busStops);
        }
    } catch (_) { /* invalid local cache: fetch normally */ }
}
function refreshDiscoveryCatalogue() {
    if (discoveryPending) return discoveryPending;
    if (Date.now() < discoveryRetryAt) return Promise.resolve(busStops.length ? busStops : null);
    discoveryPending = (async () => {
        try {
            // Do not replace current metropolitan data with an older fallback dataset.
            // Revalidate the primary HTTP cache too; the server/CDN may have
            // a longer max-age than the app's discovery freshness window.
            const response = await boundedFetch(apiEndPoint + '/v2/paradas/', undefined, 4500, {cache:'no-cache'});
            if (!response.ok) throw new Error(`HTTP ${response.status}`);
            const data = await response.json();
            if (!validDiscoveryCatalogue(data)) throw new Error('Catálogo de paradas inválido');
            busStops = data;
            discoveryLoadedAt = Date.now();
            discoveryRetryAt = 0;
            rememberDiscoveryRoutes(busStops);
            // Persist data, receipt time and version together. An unsuccessful write cannot mark older data fresh.
            try {
                localStorage.setItem('busStops', JSON.stringify({data, timestamp: new Date(discoveryLoadedAt).toISOString(), type: 'busStops', version: DISCOVERY_CACHE_VERSION}));
            } catch (_) { /* current in-memory catalogue still usable */ }
            document.dispatchEvent(new CustomEvent('vallabus:stops-updated'));
            return busStops;
        } catch (error) {
            console.error('Error al actualizar catálogo de paradas:', error);
            discoveryRetryAt = Date.now() + DISCOVERY_RETRY_MS;
            return busStops.length ? busStops : null;
        }
    })().finally(() => { discoveryPending = null; });
    return discoveryPending;
}
function loadBusStops() {
    hydrateDiscoveryCatalogue();
    if (busStops.length) {
        const age = Date.now() - discoveryLoadedAt;
        if (age < 0 || age >= DISCOVERY_REFRESH_MS) void refreshDiscoveryCatalogue();
        return Promise.resolve(busStops);
    }
    return refreshDiscoveryCatalogue();
}
// Start/resume refreshes at most once per freshness window, never once per keystroke.
document.addEventListener('DOMContentLoaded', () => { void loadBusStops(); }, {once: true});
document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') void loadBusStops();
});
window.addEventListener('focus', () => { void loadBusStops(); });

// Función para guardar un JSON con todas las paradas GBFS
async function loadBikeStops() {

    // Realiza una llamada al API
    try {
        const url = '/v2/gbfs/paradas/';
        const response = await fetchApi(url);
        if (!response.ok) {
            throw new Error(`HTTP error! status: ${response.status}`);
        }
        const data = await response.json();
        bikeStops = data;

        return bikeStops;
    } catch (error) {
        console.error('Error al recuperar y cachear los datos de paradas GBFS:', error);
        return null;
    }
}

/**
 * Muestra las paradas más cercanas.
 * 
 * @param {Object} position - La posición del usuario.
 * @returns {void} - No devuelve nada, pero muestra las paradas más cercanas.
 * 
 * @description
 * Esta función muestra las paradas más cercanas al usuario.
 * 
 * @throws {Error} Si no se proporciona una posición válida.
 */
const VALLADOLID_CENTER = Object.freeze({ x: -4.724532, y: 41.652251 });

async function showNearestStops(position = null) {
    const hasUserLocation = Number.isFinite(Number(position?.coords?.longitude))
        && Number.isFinite(Number(position?.coords?.latitude));
    const userLocation = hasUserLocation
        ? { x: Number(position.coords.longitude), y: Number(position.coords.latitude) }
        : { ...VALLADOLID_CENTER };
    const isApproximate = !hasUserLocation;
    const busStops = await loadBusStops();
    const bikeStops = await loadBikeStops();

    if (!Array.isArray(busStops)) {
        hideLoadingSpinner();
        showErrorPopUp('No se han podido cargar las paradas cercanas.');
        return;
    }

    // Paradas de bus
    let sortedStops = busStops.map(stop => {
        let distance = calculateDistance(userLocation, stop.ubicacion);
        return { ...stop, distance: distance };
    }).sort((a, b) => a.distance - b.distance);

    // Filtrar las paradas a 1 km o menos
    let nearbyStops = sortedStops.filter(stop => stop.distance <= 1000);

    // Si no hay paradas a 1 km o menos, mostrar las 20 más cercanas
    if (nearbyStops.length === 0) {
        nearbyStops = sortedStops.slice(0, 20);
    }

    // Paradas de bicis
    let nearbyBikeStops = null;
    if (bikeStops) {
        let sortedBikeStops = bikeStops.map(stop => {
            let ubicacion = {
                "x": stop.lon,
                "y": stop.lat
            };
            let distance = calculateDistance(userLocation, ubicacion);
            return { ...stop, distance: distance };
        }).sort((a, b) => a.distance - b.distance);

        // Filtrar las paradas a 1 km o menos
        //nearbyBikeStops = sortedBikeStops.filter(stop => stop.distance <= 1000);

        // Si no hay paradas a 1 km o menos, mostrar las 20 más cercanas
        //if (nearbyBikeStops.length === 0) {
        //    nearbyBikeStops = sortedBikeStops.slice(0, 20);
        //}

        // Mostramos todas las paradas
        nearbyBikeStops = sortedBikeStops;
    }

    displayNearestStopsResults(nearbyStops, nearbyBikeStops, userLocation, { isApproximate });
}

let currentResultsListener = null;

/**
 * Muestra los resultados de las paradas más cercanas.
 * 
 * @param {Array} stops - Los datos de las paradas más cercanas.
 * @param {Array} bikeStops - Los datos de todas las paradas de bicicletas.
 * @param {Object} userLocation - La ubicación del usuario.
 * @returns {void} - No devuelve nada, pero muestra los resultados.
 * 
 * @description
 * Esta función muestra los resultados de las paradas más cercanas al usuario.
 * 
 * @throws {Error} Si no se proporcionan datos válidos.
 */
async function displayNearestStopsResults(stops, bikeStops, userLocation, options = {}) {
    let resultsDiv = document.getElementById('nearestStopsResults');
    resultsDiv.style.display = 'block';
    const isApproximate = options.isApproximate === true;

    resultsDiv.innerHTML = '<button id="close-nearest-stops">X</button>';

    // Añadir otros elementos estáticos al resultsDiv
    const locationMessage = isApproximate
        ? `<p class="nearby-location-notice" role="status">
                <strong>Ubicación no disponible.</strong>
                Mostramos las paradas cercanas al centro de Valladolid.
                <button type="button" id="nearby-location-retry">Habilitar ubicación</button>
           </p>`
        : '<p>Estas son las paradas más cercanas a tu ubicación.</p>';
    resultsDiv.innerHTML += `
        <h2>Paradas cercanas</h2>
        ${locationMessage}
        <div id="mapaParadasCercanas"></div>
        <p><strong>Pulsa sobre la linea para añadirla</strong> o sobre el botón <strong>+</strong> para añadir todas las líneas de la parada.</p>`;

    // Restablecer el scroll arriba
    resultsDiv.scrollTo(0, 0);

    // Eliminar el listener anterior si existe
    if (currentResultsListener) {
        resultsDiv.removeEventListener('click', currentResultsListener);
    }

    function closeNearestStops() {
        resultsDiv.style.display = 'none';
        // Eliminar el event listener cuando se cierra el diálogo
        resultsDiv.removeEventListener('click', currentResultsListener);
        currentResultsListener = null;
        // Regresamos al home
        const dialogState = {
            dialogType: 'home'
        };
        history.replaceState(dialogState, document.title, '#/');
    }

    // Crear una nueva función para el event listener
    currentResultsListener = async function (event) {
        if (event.target.matches('#close-nearest-stops')) {
            closeNearestStops();
        } else if (event.target.matches('#nearby-location-retry')) {
            if (!navigator.geolocation) {
                showErrorPopUp('Este navegador no permite usar la ubicación.');
                return;
            }

            displayLoadingSpinner();
            navigator.geolocation.getCurrentPosition(
                showNearestStops,
                function () {
                    hideLoadingSpinner();
                    showErrorPopUp('Habilita los permisos de ubicación para ver las paradas más cercanas a ti.');
                },
                { maximumAge: 6000, timeout: 15000 }
            );
        } else if (event.target.matches('.stopResult .addStopButton')) {
            let stopNumber = event.target.getAttribute('data-stop-number');
            await addBusLine(stopNumber);
        } else if (event.target.matches('#show-bikes')) {
            if (bikeStops) {
                // Si está activado el toogle ocultamos paradas
                if (event.target.classList.contains('enabled')) {
                    try {
                        await limpiarMapaParadasBiciCercanas();
                        event.target.classList.remove('enabled');
                        localStorage.setItem('showBikes', 'false');
                    } catch (error) {
                        console.error('Error al limpiar datos GBFS:', error.message);
                        // Ocultamos el botón si hubo errores
                        event.target.remove();
                    }
                    // Si no está activado el toogle mostramos paradas
                } else {
                    try {
                        await mapaParadasBiciCercanas(bikeStops);
                        event.target.classList.add('enabled');
                        localStorage.setItem('showBikes', 'true');
                    } catch (error) {
                        console.error('Error al recuperar datos GBFS:', error.message);
                        // Ocultamos el botón si hubo errores
                        event.target.remove();
                    }
                }
            }
        }
    };

    // Manejar los eventos de clic usando delegación de eventos
    // Lo hacemos antes del resto para que no espere a aplicarse el evento
    // hasta que no carguen todas las paradas
    resultsDiv.addEventListener('click', currentResultsListener);

    // Generamos el mapa de paradas
    await mapaParadasCercanas(stops, userLocation.x, userLocation.y, { isApproximate });
    const showBikes = localStorage.getItem('showBikes');
    if (showBikes) {
        const showBikesElement = document.getElementById('show-bikes');
        if (showBikes === 'true') {
            try {
                await mapaParadasBiciCercanas(bikeStops);
                showBikesElement.classList.add('enabled');
            } catch (error) {
                // Ocultamos el botón si hubo errores
                showBikesElement.remove();
                console.error('Error al recuperar datos GBFS:', error.message);
            }
        } else {
            showBikesElement.classList.remove('enabled');
        }
    }
    hideLoadingSpinner();

    for (let stop of stops) {
        // Obtener destino para todas las líneas de la parada
        let lineasDestinos = await getBusDestinationsForStop(stop.parada.numero);

        // Procesar cada línea y su destino
        let lineasHTML = stop.lineas.ordinarias.map(linea => {
            let destino = lineasDestinos[linea] || '';
            return `
                <div>
                    <span style="${routeIconColors(cachedRouteForCode(stop.parada.numero, linea))}" class="addLineButton linea-${escapeRouteHtml(String(linea).replace(/[^a-zA-Z0-9_-]/g, ''))}" data-stop-number="${escapeRouteHtml(stop.parada.numero)}" data-line-number="${linea}">${linea}</span><span class="addLineButton destino linea-${linea}" data-stop-number="${stop.parada.numero}" data-line-number="${linea}">${destino}</span>
                </div>
            `;
        }).join(" ");

        // Crear y añadir el div para cada parada
        let stopDiv = document.createElement('div');
        stopDiv.classList.add('stopResult');

        stopDiv.innerHTML = `
            <h2>
                <span>
                    ${stop.parada.nombre} 
                    <span class="numParada">(${stop.parada.numero})</span>
                </span>
                <a class="mapIcon" title="Cómo llegar" href="#">Mapa</a>
            </h2>
            <div class="lineas-correspondencia">
                ${lineasHTML}
            </div>
            <div class="stopResultFooter">
                <p>Distancia: ${stop.distance}m</p>
                <button class="addStopButton" data-stop-number="${stop.parada.numero}">+</button>
            </div>
        `;

        // Añadir el evento click al elemento mapIcon
        let mapIconElement = stopDiv.querySelector('.mapIcon');
        mapIconElement.addEventListener('click', function (event) {
            // Prevenir la acción por defecto del enlace
            event.preventDefault();

            // Abrimos el planeador de rutas
            let plannerURL;

            if (navigator.geolocation) {
                navigator.geolocation.getCurrentPosition(function (position) {
                    displayLoadingSpinner();
                    plannerURL = `https://rutas.vallabus.com/#/?ui_activeItinerary=0&&fromPlace=(Ubicación actual)::${position.coords.latitude},${position.coords.longitude}&toPlace=${stop.parada.nombre}::${stop.ubicacion.y},${stop.ubicacion.x}&arriveBy=false&mode=WALK&showIntermediateStops=true&maxWalkDistance=2000&ignoreRealtimeUpdates=true&numItineraries=3&otherThanPreferredRoutesPenalty=900`
                    showIframe(plannerURL);
                    // URL para rutas
                    const dialogState = {
                        dialogType: 'planRoute'
                    };
                    history.pushState(dialogState, `Planificar ruta`, `#/rutas/parada/${stop.parada.numero}`);
                    trackCurrentUrl();
                }, showError,
                    { maximumAge: 6000, timeout: 15000 });
            } else {
                console.log("Geolocalización no soportada por este navegador.");
            }
        });

        resultsDiv.appendChild(stopDiv);
    }
}
