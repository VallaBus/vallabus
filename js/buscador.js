// Definir getUserLocation al principio del archivo
let lastKnownLocation = null;
let lastLocationTime = 0;

function getSelectedStopNumber() {
    const stopInput = document.getElementById('stopNumber');
    return stopInput?.dataset.stopNumber?.trim() || stopInput?.value.trim() || '';
}

function setSelectedStop(stop) {
    const stopInput = document.getElementById('stopNumber');
    stopInput.value = stop.parada.nombre;
    stopInput.dataset.stopNumber = stop.parada.numero;
}

function clearSelectedStop() {
    const stopInput = document.getElementById('stopNumber');
    stopInput.value = '';
    stopInput.removeAttribute('data-stop-number');
}

function getFreshKnownLocation() {
    return lastKnownLocation && Date.now() - lastLocationTime < 30000
        && Number.isFinite(lastKnownLocation.x) && Number.isFinite(lastKnownLocation.y)
        && Math.abs(lastKnownLocation.x) <= 180 && Math.abs(lastKnownLocation.y) <= 90
        ? lastKnownLocation : null;
}

function getUserLocation(callback) {
    const now = Date.now();
    if (lastKnownLocation && (now - lastLocationTime < 30000)) {
        callback(lastKnownLocation);
        return;
    }

    if ("geolocation" in navigator) {
        navigator.geolocation.getCurrentPosition(
            function(position) {
                lastKnownLocation = {
                    x: position.coords.longitude,
                    y: position.coords.latitude
                };
                lastLocationTime = now;
                callback(lastKnownLocation);
            },
            function(error) {
                console.error("Error obteniendo la ubicación:", error);
                callback(null);
            },
            { maximumAge: 30000, timeout: 15000 }
        );
    } else {
        console.log("Geolocalización no soportada por este navegador.");
        callback(null);
    }
}

// Mostrar sugerencias de paradas al introducir texto
document.getElementById('stopNumber').addEventListener('click', async function() {
    const inputText = this.value;
    const resultsContainer = document.getElementById('autocompleteResults');

    // Solo mostramos sugerencias si no hay texto
    if (inputText.trim() === '') {
        resultsContainer.innerHTML = '';
        resultsContainer.style.display = 'block';

        getUserLocation(function(location) {
            if (location) {
                showTop5NearestStops(resultsContainer);
            } else {
                showNearbyStopsLink(resultsContainer);
            }
        });
    }
});

// Evento de input para el campo de búsqueda de paradas
document.getElementById('stopNumber').addEventListener('input', async function() {
    const inputText = this.value;
    const resultsContainer = document.getElementById('autocompleteResults');

    // Al editar el nombre seleccionado, dejamos de usar el número interno anterior.
    this.removeAttribute('data-stop-number');

    // Limpia resultados previos
    resultsContainer.innerHTML = '';

    // Si hay texto, mostramos las sugerencias de búsqueda
    if (inputText.trim() !== '') {
        const matchingStops = await searchByStopNumber(inputText);
        displaySearchResults(matchingStops, resultsContainer);
    } else {
        // Si el campo está vacío, volvemos a mostrar las paradas cercanas o el enlace
        getUserLocation(function(location) {
            if (location) {
                showTop5NearestStops(resultsContainer);
            } else {
                showNearbyStopsLink(resultsContainer);
            }
        });
    }

    updateGlowEffects();
});

function showNearbyStopsLink(container) {
    let resultElement = document.createElement('div');
    resultElement.innerHTML = `Ver paradas cercanas`;
    resultElement.classList.add('autocomplete-result', 'nearbyStopsSuggestion');
    resultElement.addEventListener('click', function() {
        container.innerHTML = '';
        displayLoadingSpinner();
        closeAllDialogs(dialogIds);
        showNearestStops(null);
        toogleSidebar();
    });
    container.appendChild(resultElement);
}

async function showTop5NearestStops(container) {
    getUserLocation(async function(userLocation) {
        if (!userLocation) return;
        const stops = await loadBusStops();
        if (!Array.isArray(stops)) return;
        const top5 = stops.map(stop => ({...stop, distance: calculateDistance(userLocation, stop.ubicacion)}))
            .sort((a, b) => a.distance - b.distance).slice(0, 5);
        displayTop5NearestStops(top5, container, userLocation);
    });
}

function displayTop5NearestStops(stops, container, userLocation) {
    container.innerHTML = '';
    const header = document.createElement('div');
    header.textContent = 'Paradas cercanas';
    header.classList.add('autocomplete-header');
    container.appendChild(header);
    displayStops(stops, container, userLocation);
}

function displayStops(stops, container, userLocation = null) {
    stops.forEach(stop => {
        let resultElement = document.createElement('div');
        let numParadaSpan = document.createElement('span');
        numParadaSpan.classList.add('numParada');
   
        const match = stop.parada.numero.match(/^([^:]+):/);
        if (match) {
            const className = match[1].toLowerCase();
            numParadaSpan.classList.add(className);
        }
   
        numParadaSpan.textContent = stop.parada.numero;
   
        // Crear un array con todas las líneas
        const allLines = [
            ...(stop.lineas.ordinarias || []),
            ...(stop.lineas.poligonos || []),
            ...(stop.lineas.matinales || []),
            ...(stop.lineas.futbol || []),
            ...(stop.lineas.buho || []),
            ...(stop.lineas.universidad || [])
        ];

        // Ordenar las líneas: primero numéricas, luego alfanuméricas
        const sortedLines = allLines.sort((a, b) => {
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

        // Limitar a 5 líneas y añadir "..." si hay más
        const displayedLines = sortedLines.slice(0, 5);
        const lineText = displayedLines.map(line => `<span class="linea linea-${line}">${line}</span>`).join(' ') + (sortedLines.length > 5 ? ' ...' : '');
   
        resultElement.innerHTML = `
            ${numParadaSpan.outerHTML}
            <div class="stop-info">
                <span class="stopName">${stop.parada.nombre}</span>
                <span class="stopLines">${lineText}</span>
            </div>
            <span class="distance">(${Math.round(stop.distance)}m)</span>
        `;
        resultElement.classList.add('autocomplete-result');
        resultElement.addEventListener('click', function() {
            setSelectedStop(stop);
            container.innerHTML = '';
            updateGlowEffects();
        });
        container.appendChild(resultElement);
    });

    let moreStopsLink = document.createElement('div');
    moreStopsLink.innerHTML = 'Ver más paradas cercanas';
    moreStopsLink.classList.add('autocomplete-result', 'nearbyStopsSuggestion');
    moreStopsLink.addEventListener('click', function() {
        displayLoadingSpinner();
        closeAllDialogs(dialogIds);
        const fresh = getFreshKnownLocation();
        const location = fresh && userLocation && fresh.x === userLocation.x && fresh.y === userLocation.y ? fresh : null;
        showNearestStops(location ? { coords: { latitude: location.y, longitude: location.x } } : null);
        toogleSidebar();
    });
    container.appendChild(moreStopsLink);
}

function displaySearchResults(stops, container) {
    stops.forEach(function(stop) {
        let resultElement = document.createElement('div');
        let numParadaSpan = document.createElement('span');
        numParadaSpan.classList.add('numParada');
   
        const match = stop.parada.numero.match(/^([^:]+):/);
        if (match) {
            const className = match[1].toLowerCase();
            numParadaSpan.classList.add(className);
        }
   
        numParadaSpan.textContent = stop.parada.numero;
   
        resultElement.innerHTML = `${numParadaSpan.outerHTML} <span class="stopName">${stop.parada.nombre}</span>`;
        resultElement.classList.add('autocomplete-result');
        resultElement.addEventListener('click', function() {
            setSelectedStop(stop);
            container.innerHTML = '';
            updateGlowEffects();
        });
        container.appendChild(resultElement);
    });
}

const STOP_SEARCH_IGNORABLE_WORDS = new Set([
    'a',
    'al',
    'de',
    'del',
    'el',
    'en',
    'la',
    'las',
    'los',
    'y'
]);

function normalizeStopSearchText(value) {
    return String(value ?? '')
        .normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "")
        .toLowerCase()
        .replace(/\s+/g, ' ')
        .trim();
}

function getStopSearchTokens(value) {
    return normalizeStopSearchText(value)
        .split(' ')
        .filter(token => token && !STOP_SEARCH_IGNORABLE_WORDS.has(token));
}

// Función para buscar paradas por nombre o número
async function searchByStopNumber(name) {
    const normalizedSearchName = normalizeStopSearchText(name);
    const searchTokens = getStopSearchTokens(name);
    const busStops = await loadBusStops();

    if (!Array.isArray(busStops) || !normalizedSearchName) {
        return [];
    }

    // La coincidencia directa conserva el comportamiento actual para nombres y
    // números. La coincidencia por palabras permite tolerar espacios extra y
    // conectores habituales en direcciones como "de" o "la".
    return busStops.filter(stop => {
        const normalizedStopName = normalizeStopSearchText(stop?.parada?.nombre);
        const normalizedStopNumber = normalizeStopSearchText(stop?.parada?.numero);

        if (normalizedStopName.includes(normalizedSearchName)
            || normalizedStopNumber.includes(normalizedSearchName)) {
            return true;
        }

        if (searchTokens.length === 0) {
            return false;
        }

        const stopTokens = new Set(getStopSearchTokens(normalizedStopName));
        return searchTokens.every(token => stopTokens.has(token));
    });
}

// Evento de enfoque para el campo stopNumber
document.getElementById('stopNumber').addEventListener('focus', function() {
    const inputText = this.value;
    const resultsContainer = document.getElementById('autocompleteResults');

    // Solo muestra el cuadro de autocompletado si hay texto en el campo
    if (inputText.trim() !== '') {
        resultsContainer.style.display = 'block';
    }

    toggleClearButton(this, this.clearButton);
});

// Cerrar el cuadro de búsqueda si se hace clic fuera de él
window.addEventListener('click', function(event) {
    const searchBox = document.getElementById('autocompleteResults');
    const stopNumberInput = document.getElementById('stopNumber');

    // Ignora los clics que se originen en los elementos
    if (event.target !== searchBox && 
        !searchBox.contains(event.target) &&
        event.target !== stopNumberInput) {
            searchBox.style.display = 'none';
    }
});

let timeoutId;
// Sugerencias de lineas si hemos introducido parada
document.getElementById('lineNumber').addEventListener('focus', async function() {
    // Cancela cualquier timeout previo
    clearTimeout(timeoutId);

    const lineNumber = this.value;
    const stopNumber = getSelectedStopNumber();

    // Verifica si lineNumber ya está rellenado o si stopNumber no es alfanumérico o contiene dos puntos
    if (!(/^[a-zA-Z0-9:]+$/.test(stopNumber))) {
        return; // No muestra sugerencias si stopNumber no es alfanumérico o contiene dos puntos
    }

    // Encuentra la parada en busStops usando stopNumber
    const stopData = await resolveStopMetadata(stopNumber);

    if (stopData) {
        const destinations = await getBusDestinationsForStop(stopNumber);
        if (getSelectedStopNumber() !== stopNumber || document.activeElement !== this) return;
        const lineSuggestions = [
            ...(stopData.lineas.ordinarias || []), 
            ...(stopData.lineas.poligonos || []), 
            ...(stopData.lineas.matinales || []), 
            ...(stopData.lineas.futbol || []), 
            ...(stopData.lineas.buho || []), 
            ...(stopData.lineas.universidad || [])
        ].flatMap(line => {
            const choices = stopRouteChoices(stopNumber, line, stopData.lineas?.detalle || []);
            return choices.length ? choices.map(route => ({linea: line, route, destination: routeDestinationLabel(route, destinations[line] || [], choices.length > 1)})) : [{linea: line, destination: routeDestinationLabel(null, destinations[line] || [])}];
        });

        displayLineSuggestions(lineSuggestions);
    } else {
        console.error('Error: Parada no encontrada en los datos locales');
    }

    updateGlowEffects();
});

// Si el input de línea pierde el foco, borramos las sugerencias
document.getElementById('lineNumber').addEventListener('blur', function() {
    // Establece un timeout para esperar a ver si el usuario hace clic en #lineSuggestions
    timeoutId = setTimeout(() => {
        const lineSuggestions = document.getElementById('lineSuggestions');
        lineSuggestions.innerHTML = ''; // Vacía el contenido de #lineSuggestions
    }, 200);
});

// Cancela el timeout si el usuario hace clic en #lineSuggestions
document.getElementById('lineSuggestions').addEventListener('mousedown', function() {
    clearTimeout(timeoutId);
});

function displayLineSuggestions(buses) {
    let resultsContainer = document.getElementById('lineSuggestions');
    const lineNumber = document.getElementById('lineNumber');

    resultsContainer.innerHTML = '';

    // Ordenar las sugerencias de líneas primero numéricamente y luego alfabéticamente
    buses.sort((a, b) => {
        const aNumber = parseInt(a.linea, 10);
        const bNumber = parseInt(b.linea, 10);
        const aIsNumber = !isNaN(aNumber);
        const bIsNumber = !isNaN(bNumber);

        if (aIsNumber && bIsNumber) {
            // Si ambos son números, compararlos numéricamente
            return aNumber - bNumber;
        } else if (aIsNumber && !bIsNumber) {
            // Si a es un número y b no, a va primero
            return -1;
        } else if (!aIsNumber && bIsNumber) {
            // Si a no es un número y b sí, b va primero
            return 1;
        } else {
            // Si ambos no son números, compararlos alfabéticamente
            return a.linea.localeCompare(b.linea);
        }
    });

    buses.forEach(function(bus) {
        let resultElement = document.createElement('div');

        let lineElement = document.createElement('span');
        lineElement.classList.add('linea', `linea-${ bus.linea}`);
        lineElement.textContent = bus.linea;
        paintRoute(lineElement, bus.route);

        resultElement.classList.add('line-suggestion');
        resultElement.setAttribute('role', 'button');
        resultElement.setAttribute('tabindex', '0');
        resultElement.setAttribute('aria-label', `Añadir línea ${bus.linea}`);
        resultElement.appendChild(lineElement);
        if (bus.destination) {
            const description = document.createElement('span');
            description.className = 'line-suggestion-destination';
            description.textContent = bus.destination;
            resultElement.appendChild(description);
        }

        const addSelectedLine = async function() {
            const stopNumber = getSelectedStopNumber();
            lineNumber.value = bus.linea;
            resultsContainer.innerHTML = ''; // Limpia los resultados después de seleccionar

            if (!stopNumber) {
                updateGlowEffects();
                return;
            }

            try {
                await addBusLine(stopNumber, String(bus.linea), false, routeIdOf(bus.route));
            } finally {
                updateGlowEffects();
            }
        };

        resultElement.addEventListener('click', addSelectedLine);
        resultElement.addEventListener('keydown', function(event) {
            if (event.key === 'Enter' || event.key === ' ') {
                event.preventDefault();
                addSelectedLine();
            }
        });
        resultsContainer.appendChild(resultElement);
    });
}

// Función para actualizar los efectos de glow
function updateGlowEffects() {
    const stopNumber = getSelectedStopNumber();
    const lineNumber = document.getElementById('lineNumber');
    const addButton = document.getElementById('addButton');

    if (stopNumber.trim() !== '') {
        addButton.classList.add('glow-blue');
        lineNumber.classList.remove('glow-red');
        document.getElementById('stopNumber').classList.remove('glow-red');
    } else {
        addButton.classList.remove('glow-blue');
        if (lineNumber.value.trim() !== '') {
            document.getElementById('stopNumber').classList.add('glow-red');
        } else {
            document.getElementById('stopNumber').classList.remove('glow-red');
        }
    }
}

// Añadir nuevos event listeners
document.getElementById('stopNumber').addEventListener('input', updateGlowEffects);
document.getElementById('lineNumber').addEventListener('input', updateGlowEffects);
document.getElementById('stopNumber').addEventListener('blur', function() {
    setTimeout(updateGlowEffects, 100);
});

// Nuevo event listener para el botón de añadir
document.getElementById('addButton').addEventListener('click', function() {
    this.classList.remove('glow-blue');
});

// Actualizar el glow después de que se complete la acción del botón
document.getElementById('addButton').addEventListener('click', function() {
    setTimeout(updateGlowEffects, 100);
});

// Añadir estas funciones al principio del archivo
function addClearButton(inputElement) {
    const clearButton = document.createElement('span');
    clearButton.innerHTML = '&times;';
    clearButton.className = 'clear-input';
    clearButton.style.display = 'none';
    inputElement.parentNode.insertBefore(clearButton, inputElement.nextSibling);

    clearButton.addEventListener('click', function(e) {
        e.stopPropagation(); // Evita que el clic se propague al botón de añadir
        clearSelectedStop();
        this.style.display = 'none';
        inputElement.focus();
        updateGlowEffects();
        // Limpiamos sugerencias de paradas
        document.getElementById('autocompleteResults').innerHTML = '';
    });

    return clearButton;
}

function toggleClearButton(inputElement, clearButton) {
    if (inputElement.value.trim() !== '') {
        clearButton.style.display = 'inline';
    } else {
        clearButton.style.display = 'none';
    }
}

// Añadir el botón de borrar al input de stopNumber
document.addEventListener('DOMContentLoaded', function() {
    const stopNumberInput = document.getElementById('stopNumber');

    stopNumberInput.clearButton = addClearButton(stopNumberInput);

    stopNumberInput.addEventListener('input', function() {
        toggleClearButton(this, this.clearButton);
    });

    // Ocultar el botón de borrar si el usuario hace clic fuera del input
    stopNumberInput.addEventListener('blur', function() {
        setTimeout(() => {
            this.clearButton.style.display = 'none';
        }, 100);
    });

});
