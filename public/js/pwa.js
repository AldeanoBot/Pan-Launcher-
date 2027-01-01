(function () {
  'use strict';

  const Nexus = (window.Nexus = window.Nexus || {});

  function tr(key, vars, fallback) {
    if (Nexus.i18n && typeof Nexus.i18n.t === 'function') {
      const val = Nexus.i18n.t(key, vars);
      if (val !== key || fallback === undefined) return val;
    }
    return fallback !== undefined ? fallback : key;
  }

  function escapeHtml(value) {
    return String(value === undefined || value === null ? '' : value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function detectPlatform() {
    const ua = String((typeof navigator !== 'undefined' && navigator.userAgent) || '').toLowerCase();
    const maxTouch = typeof navigator !== 'undefined' ? (Number(navigator.maxTouchPoints) || 0) : 0;
    const width = typeof window !== 'undefined' ? (Number(window.innerWidth) || 1280) : 1280;
    const isAndroid = /android/.test(ua);
    const isIOS = /iphone|ipad|ipod/.test(ua) || (/macintosh/.test(ua) && maxTouch > 1);
    const isMobileUa = isAndroid || isIOS || /mobile|windows phone|silk/.test(ua);
    const isTablet = (isAndroid && !/mobile/.test(ua)) || /ipad/.test(ua) || (width >= 600 && width <= 1024 && maxTouch > 1);
    const isMobile = isMobileUa || (width > 0 && width <= 767);
    return { isAndroid, isIOS, isMobile, isTablet };
  }

  function detectStandalone() {
    if (typeof window === 'undefined') return false;
    const byMatch = typeof window.matchMedia === 'function' && (
      window.matchMedia('(display-mode: standalone)').matches ||
      window.matchMedia('(display-mode: fullscreen)').matches
    );
    const byIos = Boolean(typeof navigator !== 'undefined' && navigator.standalone === true);
    return byMatch || byIos;
  }

  let deferredPrompt = null;
  let isInstalled = detectStandalone();
  let isOnline = typeof navigator !== 'undefined' ? navigator.onLine !== false : true;
  const changeListeners = new Set();

  function getStatus() {
    const plat = detectPlatform();
    return {
      isInstallable: Boolean(deferredPrompt),
      isInstalled,
      isOnline,
      isAndroid: plat.isAndroid,
      isIOS: plat.isIOS,
      isMobile: plat.isMobile,
      isTablet: plat.isTablet,
      isMobileOrAndroid: plat.isAndroid || plat.isIOS || plat.isMobile
    };
  }

  function updateDomIndicators() {
    if (typeof document === 'undefined') return;
    const st = getStatus();

    const offlinePill = document.getElementById('pwa-offline-pill');
    if (offlinePill) {
      offlinePill.hidden = st.isOnline;
      offlinePill.textContent = tr('pwa.offlineBadge', null, 'Sin conexión');
    }

    const installBtn = document.getElementById('btn-pwa-install');
    if (installBtn) {
      const shouldShow = !st.isInstalled && (st.isInstallable || st.isMobileOrAndroid);
      installBtn.hidden = !shouldShow;
      const labelEl = installBtn.querySelector('.topbar-pwa-label');
      if (labelEl) {
        labelEl.textContent = st.isInstallable
          ? tr('pwa.installBtn', null, 'Instalar App')
          : st.isIOS
            ? tr('pwa.installIosBtn', null, 'Añadir a iPhone')
            : tr('pwa.installAndroidBtn', null, 'App Android');
      }
    }

    if (document.body) {
      document.body.classList.toggle('is-standalone-pwa', st.isInstalled);
      document.body.classList.toggle('is-android-device', st.isAndroid);
      document.body.classList.toggle('is-mobile-device', st.isMobileOrAndroid);
    }
  }

  function notifyChange() {
    updateDomIndicators();
    const st = getStatus();
    for (const fn of [...changeListeners]) {
      try {
        fn(st);
      } catch {
        // Ignore subscriber error
      }
    }
  }

  function closeInstallGuideModal() {
    const existing = document.getElementById('pwa-guide-modal');
    if (existing) existing.remove();
  }

  function showInstallGuideModal() {
    if (typeof document === 'undefined' || !document.body) return;
    closeInstallGuideModal();

    const st = getStatus();
    const overlay = document.createElement('div');
    overlay.id = 'pwa-guide-modal';
    overlay.className = 'pan-modal-backdrop';
    overlay.setAttribute('role', 'dialog');
    overlay.setAttribute('aria-modal', 'true');
    overlay.setAttribute('aria-labelledby', 'pwa-guide-title');

    const badgeText = st.isIOS
      ? tr('pwa.guideIosBadge', null, 'IPHONE / IPAD')
      : tr('pwa.guideAndroidBadge', null, 'ANDROID PWA');
    const titleText = st.isIOS
      ? tr('pwa.guideIosTitle', null, 'Instalar Pan-Launcher en iPhone / iPad')
      : tr('pwa.guideAndroidTitle', null, 'Instalar Pan-Launcher en Android');
    const subText = st.isIOS
      ? tr('pwa.guideIosSub', null, 'Safari permite instalar la web como app nativa en tu pantalla de inicio:')
      : tr('pwa.guideAndroidSub', null, 'Añade Pan-Launcher a tu pantalla de inicio para abrirlo a pantalla completa sin barras del navegador:');
    const stepsHtml = st.isIOS
      ? `
        <li>${escapeHtml(tr('pwa.guideIosStep1', null, '1. Pulsa el botón Compartir (cuadrado con flecha arriba) en Safari.'))}</li>
        <li>${escapeHtml(tr('pwa.guideIosStep2', null, '2. Desliza y elige «Añadir a pantalla de inicio».'))}</li>
        <li>${escapeHtml(tr('pwa.guideIosStep3', null, '3. Confirma pulsando «Añadir».'))}</li>
      `
      : `
        <li>${escapeHtml(tr('pwa.guideAndroidStep1', null, '1. Abre el menú ⋮ (tres puntos) arriba a la derecha en Chrome, Edge o Samsung Internet.'))}</li>
        <li>${escapeHtml(tr('pwa.guideAndroidStep2', null, '2. Pulsa «Instalar aplicación» o «Añadir a pantalla de inicio».'))}</li>
        <li>${escapeHtml(tr('pwa.guideAndroidStep3', null, '3. Para jugar Minecraft Java en Android, exporta tu Pack Android (.zip) e impórtalo en Zalith Launcher o PojavLauncher.'))}</li>
      `;

    overlay.innerHTML = `
      <div class="pan-modal">
        <div class="pan-modal-head">
          <div class="pan-modal-title-group">
            <span class="badge badge-release">${escapeHtml(badgeText)}</span>
            <h3 id="pwa-guide-title">${escapeHtml(titleText)}</h3>
          </div>
          <button type="button" class="btn btn-xs" data-pwa-close aria-label="${escapeHtml(tr('pwa.guideClose', null, 'Cerrar'))}">✕</button>
        </div>
        <p class="pan-modal-subtitle">${escapeHtml(subText)}</p>
        <ul class="pan-modal-list pwa-guide-list">
          ${stepsHtml}
        </ul>
        <div class="pan-modal-actions">
          <button type="button" class="btn btn-primary btn-sm" data-pwa-close>
            ${escapeHtml(tr('pwa.guideGotIt', null, 'Entendido'))}
          </button>
        </div>
      </div>`;

    const onKeyDown = (ev) => {
      if (ev.key === 'Escape') {
        document.removeEventListener('keydown', onKeyDown);
        closeInstallGuideModal();
      }
    };
    document.addEventListener('keydown', onKeyDown);

    overlay.addEventListener('click', (ev) => {
      if (ev.target === overlay || ev.target.closest('[data-pwa-close]')) {
        document.removeEventListener('keydown', onKeyDown);
        closeInstallGuideModal();
      }
    });

    document.body.appendChild(overlay);
  }

  async function promptInstall() {
    if (isInstalled) {
      return { outcome: 'already-installed' };
    }
    if (deferredPrompt && typeof deferredPrompt.prompt === 'function') {
      try {
        await deferredPrompt.prompt();
        const choice = await deferredPrompt.userChoice;
        if (choice && choice.outcome === 'accepted') {
          isInstalled = true;
          deferredPrompt = null;
          notifyChange();
          return { outcome: 'accepted' };
        }
        return { outcome: 'dismissed' };
      } catch {
        // Fallback to visual guide if prompt call throws
      }
    }
    showInstallGuideModal();
    return { outcome: 'guide' };
  }

  function onChange(fn) {
    if (typeof fn !== 'function') return () => {};
    changeListeners.add(fn);
    return () => changeListeners.delete(fn);
  }

  async function cleanupDesktopServiceWorker() {
    if (typeof window === 'undefined' || !window.location) return;
    const host = String(window.location.hostname || '').toLowerCase();
    const port = Number(window.location.port || 0);
    const isLoopback = host === '127.0.0.1' || host === 'localhost' || host === '[::1]';
    if (!isLoopback) return;
    const isDesktopPort = port >= 41730 && port <= 41760;
    let shouldPurge = isDesktopPort;
    if (!shouldPurge) {
      try {
        const res = await fetch('/api/health', { cache: 'no-store' });
        if (res.ok) {
          const data = await res.json().catch(() => null);
          if (data && (data.host === 'desktop' || data.canLaunchJava)) shouldPurge = true;
        }
      } catch {
        // Ignore network errors
      }
    }
    if (!shouldPurge) return;
    try {
      if (typeof navigator !== 'undefined' && navigator.serviceWorker && typeof navigator.serviceWorker.getRegistrations === 'function') {
        const regs = await navigator.serviceWorker.getRegistrations();
        await Promise.all(regs.map((r) => r.unregister().catch(() => false)));
      }
      if (typeof caches !== 'undefined' && typeof caches.keys === 'function') {
        const keys = await caches.keys();
        await Promise.all(keys.map((k) => caches.delete(k).catch(() => false)));
      }
    } catch {
      // Ignore storage/serviceWorker API restrictions
    }
  }

  function init() {
    if (typeof window === 'undefined') return;
    void cleanupDesktopServiceWorker();

    window.addEventListener('beforeinstallprompt', (ev) => {
      ev.preventDefault();
      deferredPrompt = ev;
      notifyChange();
    });

    window.addEventListener('appinstalled', () => {
      isInstalled = true;
      deferredPrompt = null;
      notifyChange();
    });

    window.addEventListener('online', () => {
      isOnline = true;
      notifyChange();
    });

    window.addEventListener('offline', () => {
      isOnline = false;
      notifyChange();
    });

    window.addEventListener('resize', () => {
      updateDomIndicators();
    }, { passive: true });

    if (typeof window.matchMedia === 'function') {
      const mq = window.matchMedia('(display-mode: standalone)');
      if (mq && typeof mq.addEventListener === 'function') {
        mq.addEventListener('change', (ev) => {
          isInstalled = Boolean(ev.matches) || detectStandalone();
          notifyChange();
        });
      }
    }

    updateDomIndicators();
  }

  if (typeof document !== 'undefined') {
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', init);
    } else {
      init();
    }
  }

  Nexus.pwa = Object.freeze({
    init,
    getStatus,
    isMobileOrAndroid: () => getStatus().isMobileOrAndroid,
    isStandalone: () => isInstalled,
    promptInstall,
    showInstallGuideModal,
    updateDomIndicators,
    onChange
  });
})();
