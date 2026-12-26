/* Descubrimiento contextual del seguimiento, mostrado una sola vez. */
(function () {
    'use strict';

    const STORAGE_KEY = 'vallabus.rideTrackingOnboarding.v1';
    const forceOnboarding = new URLSearchParams(window.location.search).get('rideOnboarding') === '1';
    let activeTarget = null;
    let spotlight = null;
    let dialog = null;
    let previousFocus = null;
    let repositionTimer = null;
    let pendingTarget = null;
    let pendingToken = 0;

    function hasSeenOnboarding() {
        if (forceOnboarding) return false;
        try {
            return localStorage.getItem(STORAGE_KEY) === 'seen';
        } catch (_error) {
            return false;
        }
    }

    function markSeen() {
        if (forceOnboarding) return;
        try {
            localStorage.setItem(STORAGE_KEY, 'seen');
        } catch (_error) {
            // El onboarding sigue funcionando aunque el almacenamiento esté bloqueado.
        }
    }

    function eligibleTarget(target) {
        if (!target?.isConnected || target.hidden || !document.body.contains(target)) return false;
        if (target.id === 'mapFollowButton') {
            // A scheduled/linked trip must still own the open map. Route-only
            // observations and a closed map cannot offer trip following.
            if (!document.getElementById('mapContainer')?.classList.contains('show') ||
                typeof mapSession === 'undefined' || !mapSession?.tripId || mapSession.routeOnly) return false;
        }
        const rect = target.getBoundingClientRect();
        return !!(rect.width && rect.height);
    }

    function positionSpotlight() {
        if (!activeTarget || !spotlight) return;
        if (!eligibleTarget(activeTarget)) { destroy({ mark: false, restoreFocus: false }); return; }
        const rect = activeTarget.getBoundingClientRect();
        spotlight.style.left = `${Math.max(6, rect.left - 6)}px`;
        spotlight.style.top = `${Math.max(6, rect.top - 6)}px`;
        spotlight.style.width = `${Math.min(window.innerWidth - 12, rect.width + 12)}px`;
        spotlight.style.height = `${rect.height + 12}px`;
    }

    function destroy(options = {}) {
        if (!dialog) return;
        if (options.mark !== false) markSeen();
        window.removeEventListener('resize', positionSpotlight);
        window.removeEventListener('scroll', positionSpotlight, true);
        if (repositionTimer !== null) window.clearTimeout(repositionTimer);
        repositionTimer = null;
        dialog.remove();
        spotlight?.remove();
        dialog = null;
        spotlight = null;
        activeTarget = null;
        if (options.restoreFocus !== false) previousFocus?.focus?.();
        previousFocus = null;
    }

    function createDialog(target) {
        previousFocus = document.activeElement;
        activeTarget = target;

        spotlight = document.createElement('div');
        spotlight.className = 'ride-onboarding-spotlight';
        spotlight.setAttribute('aria-hidden', 'true');

        dialog = document.createElement('section');
        dialog.className = 'ride-onboarding';
        dialog.setAttribute('role', 'dialog');
        dialog.setAttribute('aria-modal', 'true');
        dialog.setAttribute('aria-labelledby', 'rideOnboardingTitle');
        dialog.innerHTML = `
            <div class="ride-onboarding-icon" aria-hidden="true">
                <span class="ride-follow-icon"></span>
            </div>
            <p class="ride-onboarding-eyebrow">Nuevo · seguimiento en directo</p>
            <h2 id="rideOnboardingTitle">Tu viaje, parada a parada</h2>
            <p>Consulta por dónde va el bus y recibe un aviso antes de llegar a tu destino.</p>
            <div class="ride-onboarding-actions">
                <button class="ride-onboarding-primary" type="button">Seguir este bus</button>
                <button class="ride-onboarding-secondary" type="button">Ahora no</button>
            </div>`;

        document.body.append(spotlight, dialog);
        positionSpotlight();
        // El panel de próximos buses entra con una transición horizontal.
        // Recalculamos al terminar para que el foco quede sobre el botón real.
        repositionTimer = window.setTimeout(positionSpotlight, 560);

        const ownDialog = dialog;
        const ownsDialog = () => dialog === ownDialog && activeTarget === target;
        ownDialog.querySelector('.ride-onboarding-primary').addEventListener('click', () => {
            if (!ownsDialog()) return;
            const selectedTarget = target;
            if (!eligibleTarget(selectedTarget)) { destroy({ mark: false, restoreFocus: false }); return; }
            destroy({ restoreFocus: false });
            selectedTarget?.click();
        });
        ownDialog.querySelector('.ride-onboarding-secondary').addEventListener('click', () => { if (ownsDialog()) destroy(); });
        ownDialog.addEventListener('keydown', event => {
            if (!ownsDialog()) return;
            if (event.key === 'Escape') destroy();
            if (event.key !== 'Tab') return;
            const buttons = [...ownDialog.querySelectorAll('button')];
            if (!buttons.length) return;
            const currentIndex = buttons.indexOf(document.activeElement);
            const nextIndex = event.shiftKey
                ? (currentIndex <= 0 ? buttons.length - 1 : currentIndex - 1)
                : (currentIndex === buttons.length - 1 ? 0 : currentIndex + 1);
            event.preventDefault();
            buttons[nextIndex].focus();
        });
        window.addEventListener('resize', positionSpotlight);
        window.addEventListener('scroll', positionSpotlight, true);
        dialog.querySelector('.ride-onboarding-primary').focus();
    }

    function consider(target) {
        if (!target || dialog || pendingTarget || hasSeenOnboarding()) return;
        pendingTarget = target;
        const token = ++pendingToken;
        requestAnimationFrame(() => {
            if (token !== pendingToken) return;
            pendingTarget = null;
            if (dialog || hasSeenOnboarding() || !eligibleTarget(target)) return;
            createDialog(target);
        });
    }

    // Automatic surface invalidation is not a user dismissal: don't consume
    // the one-time tour or focus a hidden/orphaned follow button.
    function dismissFor(target) {
        if (!target) return;
        if (pendingTarget === target) { pendingTarget = null; ++pendingToken; }
        if (activeTarget === target) destroy({ mark: false, restoreFocus: false });
    }

    function complete() {
        markSeen();
        destroy({ mark: false, restoreFocus: false });
    }

    window.rideTrackingOnboarding = { consider, complete, dismissFor, reset: () => {
        try { localStorage.removeItem(STORAGE_KEY); } catch (_error) { /* noop */ }
        destroy({ mark: false });
    } };
})();
