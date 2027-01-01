(function () {
  'use strict';

  // Si se ejecuta dentro de Electron con preload real, respeta el bridge nativo.
  if (window.nexus) return;

  const STORAGE_KEY = 'pan_launcher_web_state_v1';

  const DEFAULT_CONFIG = Object.freeze({
    general: {
      theme: 'dark',
      language: 'es',
      closeBehavior: 'quit',
      lowEndMode: false
    },
    launch: {
      ramMb: 4096,
      minRamMb: 512,
      javaPath: '',
      versionId: '1.21.4',
      loader: 'vanilla',
      loaderVersion: null,
      activeInstallationId: null
    },
    account: {
      activeId: null
    },
    session: {
      mode: 'online',
      localId: null
    },
    skins: {
      activeId: null
    },
    microsoft: {
      clientId: ''
    },
    performance: {
      presetId: 'pvp',
      hardwareTier: 'auto',
      exportLoader: 'Fabric',
      gc: 'ZGC',
      alwaysPreTouch: false,
      stringDeduplication: false,
      parallelThreads: 4,
      renderDistance: 12,
      simulationDistance: 6,
      maxFps: 260,
      graphicsMode: 'fast',
      smoothLighting: false,
      entityShadows: false,
      particles: 'minimal',
      clouds: 'off',
      vsync: false,
      biomeBlend: 0,
      entityDistanceScaling: 95,
      guiScale: 2,
      fullbright: true,
      rawMouseInput: true,
      lowFireOverlay: true,
      viewBobbing: true,
      mipmapZero: false,
      disableVisualEffects: false,
      disableTelemetry: true,
      modIds: [
        'pan-client',
        'sodium',
        'sodium-extra',
        'reeses-sodium-options',
        'lithium',
        'ferritecore',
        'entityculling',
        'immediatelyfast',
        'moreculling',
        'modernfix',
        'krypton',
        'badoptimizations',
        'noisium',
        'threadtweak',
        'dynamic-fps',
        'scalablelux'
      ],
      panClient: {
        enabled: true,
        menuKeyCode: 340,
        menuKeyName: 'key.keyboard.left.shift',
        particleCulling: true,
        particleDensityPercent: 35,
        entityCulling: true,
        entityMaxDistance: 64,
        blockEntityCulling: true,
        blockEntityMaxDistance: 48,
        fastHudBatching: true,
        unfocusedFpsCap: 15,
        showFpsHud: true,
        showFrametimeHud: true,
        showCoordsHud: false,
        toggleSprint: true
      }
    },
    bedrock: {
      preferredEdition: 'release'
    }
  });

  const DEFAULT_BEDROCK_SERVERS = Object.freeze([
    { id: 'srv-hive', name: 'The Hive', host: 'geo.hivebedrock.network', port: 19132, featured: true },
    { id: 'srv-cubecraft', name: 'CubeCraft Games', host: 'play.cubecraft.net', port: 19132, featured: true },
    { id: 'srv-lifeboat', name: 'Lifeboat Network', host: 'play.lbsg.net', port: 19132, featured: true },
    { id: 'srv-galaxite', name: 'Galaxite', host: 'play.galaxite.net', port: 19132, featured: true }
  ]);

  function clone(value) {
    return JSON.parse(JSON.stringify(value));
  }

  function randomId(prefix) {
    if (window.crypto && typeof window.crypto.randomUUID === 'function') {
      return prefix ? `${prefix}-${window.crypto.randomUUID().slice(0, 8)}` : window.crypto.randomUUID();
    }
    const rand = Math.random().toString(16).slice(2, 10);
    return prefix ? `${prefix}-${rand}` : rand;
  }

  function deterministicUuid(name) {
    const raw = `OfflinePlayer:${name}`;
    let h1 = 0x811c9dc5;
    let h2 = 0x9e3779b9;
    let h3 = 0x85ebca6b;
    let h4 = 0xc2b2ae35;
    for (let i = 0; i < raw.length; i++) {
      const ch = raw.charCodeAt(i);
      h1 = Math.imul(h1 ^ ch, 0x01000193) >>> 0;
      h2 = Math.imul(h2 ^ (ch + i), 0x85ebca6b) >>> 0;
      h3 = Math.imul(h3 ^ (ch * 31), 0xc2b2ae35) >>> 0;
      h4 = Math.imul(h4 ^ (ch + 7), 0x27d4eb2f) >>> 0;
    }
    const hex = [h1, h2, h3, h4].map((n) => n.toString(16).padStart(8, '0')).join('');
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-3${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
  }

  function tr(key, vars, fallback) {
    const i18n = window.Nexus && window.Nexus.i18n;
    if (i18n && typeof i18n.t === 'function') {
      const translated = i18n.t(key, vars);
      if (translated !== key || !fallback) return translated;
    }
    if (!fallback) return key;
    if (!vars) return fallback;
    return String(fallback).replace(/\{([A-Za-z0-9_]+)\}/g, (full, k) => (
      Object.prototype.hasOwnProperty.call(vars, k) && vars[k] !== undefined && vars[k] !== null ? String(vars[k]) : full
    ));
  }

  function defaultStore() {
    return {
      config: clone(DEFAULT_CONFIG),
      installed: [],
      installations: [],
      loadersInstalled: [],
      locals: [],
      skinsLocal: [],
      customMods: [],
      resourcePacks: [],
      bedrockServers: clone(DEFAULT_BEDROCK_SERVERS),
      msaAccount: null,
      skinOverrides: {},
      optionsPresets: {},
      lastInstallResult: null,
      lastLoaderResult: null,
      lastInstallationResult: null
    };
  }

  function mergeConfig(base, patch) {
    const next = clone(base);
    if (!patch || typeof patch !== 'object') return next;
    for (const section of Object.keys(DEFAULT_CONFIG)) {
      if (patch[section] && typeof patch[section] === 'object' && !Array.isArray(patch[section])) {
        if (section === 'performance' && patch.performance.panClient && typeof patch.performance.panClient === 'object') {
          const mergedPanClient = {
            ...(next.performance && next.performance.panClient ? next.performance.panClient : DEFAULT_CONFIG.performance.panClient),
            ...patch.performance.panClient
          };
          next.performance = { ...next.performance, ...patch.performance, panClient: mergedPanClient };
        } else {
          next[section] = { ...next[section], ...patch[section] };
        }
      }
    }
    return next;
  }

  function loadStore() {
    try {
      const raw = window.localStorage.getItem(STORAGE_KEY);
      if (!raw) {
        const fresh = defaultStore();
        fresh.perfSafetyMigratedV2 = true;
        fresh.perfPresetRebalancedV3 = true;
        fresh.perfHighVisionV4 = true;
        fresh.optionsPendingApply = false;
        return fresh;
      }
      const parsed = JSON.parse(raw);
      const base = defaultStore();
      const loaded = {
        ...base,
        ...parsed,
        config: mergeConfig(base.config, parsed && parsed.config),
        installed: Array.isArray(parsed && parsed.installed) ? parsed.installed : [],
        installations: Array.isArray(parsed && parsed.installations) ? parsed.installations : [],
        loadersInstalled: Array.isArray(parsed && parsed.loadersInstalled) ? parsed.loadersInstalled : [],
        locals: Array.isArray(parsed && parsed.locals) ? parsed.locals : [],
        skinsLocal: Array.isArray(parsed && parsed.skinsLocal) ? parsed.skinsLocal : [],
        customMods: Array.isArray(parsed && parsed.customMods) ? parsed.customMods : [],
        resourcePacks: Array.isArray(parsed && parsed.resourcePacks) ? parsed.resourcePacks : [],
        bedrockServers: Array.isArray(parsed && parsed.bedrockServers) ? parsed.bedrockServers : clone(DEFAULT_BEDROCK_SERVERS),
        msaAccount: (parsed && parsed.msaAccount && parsed.msaAccount.uuid) ? parsed.msaAccount : null,
        skinOverrides: (parsed && parsed.skinOverrides) || {},
        optionsPresets: (parsed && parsed.optionsPresets) || {},
        optionsPendingApply: Boolean(parsed && parsed.optionsPendingApply)
      };
      if (!parsed || !parsed.perfSafetyMigratedV2) {
        loaded.perfSafetyMigratedV2 = true;
      }
      if (!parsed || !parsed.perfPresetRebalancedV3) {
        loaded.perfPresetRebalancedV3 = true;
      }
      if (!parsed || !parsed.perfHighVisionV4) {
        const perfCfg = loaded.config && loaded.config.performance;
        if (perfCfg) {
          if (perfCfg.presetId === 'pvp' && Number(perfCfg.renderDistance || 0) <= 6) {
            perfCfg.renderDistance = 12;
            perfCfg.simulationDistance = 6;
            perfCfg.entityDistanceScaling = 95;
          } else if (perfCfg.presetId === 'potato' && Number(perfCfg.renderDistance || 0) <= 4) {
            perfCfg.renderDistance = 10;
            perfCfg.simulationDistance = 5;
            perfCfg.entityDistanceScaling = 85;
          } else if (perfCfg.presetId === 'survival' && Number(perfCfg.renderDistance || 0) <= 14) {
            perfCfg.renderDistance = 16;
            perfCfg.simulationDistance = 8;
            perfCfg.entityDistanceScaling = 100;
          }
          if (Array.isArray(perfCfg.modIds) && perfCfg.presetId !== 'vanilla' && !perfCfg.modIds.includes('vulkanmod')) {
            const expanded = new Set(perfCfg.modIds);
            for (const id of DEFAULT_CONFIG.performance.modIds) {
              expanded.add(id);
            }
            perfCfg.modIds = [...expanded];
          }
          perfCfg.panClient = {
            ...DEFAULT_CONFIG.performance.panClient,
            ...(perfCfg.panClient && typeof perfCfg.panClient === 'object' ? perfCfg.panClient : {})
          };
          loaded.optionsPendingApply = true;
        }
        loaded.perfHighVisionV4 = true;
      }
      return loaded;
    } catch {
      const fresh = defaultStore();
      fresh.perfSafetyMigratedV2 = true;
      fresh.perfPresetRebalancedV3 = true;
      fresh.perfHighVisionV4 = true;
      fresh.optionsPendingApply = false;
      return fresh;
    }
  }

  let store = loadStore();

  function saveStore() {
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(store));
    } catch {
      // Ignora límite de almacenamiento si falla
    }
  }
  saveStore();

  // IndexedDB binary store para resource packs (.zip) en modo web
  const RPACK_DB_NAME = 'pan_launcher_rpacks_db';
  const RPACK_STORE_NAME = 'packs';

  function openRpackDb() {
    return new Promise((resolve, reject) => {
      if (typeof window === 'undefined' || !window.indexedDB) {
        resolve(null);
        return;
      }
      const req = window.indexedDB.open(RPACK_DB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(RPACK_STORE_NAME)) {
          db.createObjectStore(RPACK_STORE_NAME);
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error || new Error('IndexedDB error'));
    });
  }

  async function rpackStorePut(id, buffer) {
    try {
      const db = await openRpackDb();
      if (!db) return;
      await new Promise((resolve, reject) => {
        const tx = db.transaction(RPACK_STORE_NAME, 'readwrite');
        tx.objectStore(RPACK_STORE_NAME).put(buffer, id);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
      db.close();
    } catch {
      // Ignore IndexedDB quota errors gracefully
    }
  }

  async function rpackStoreGet(id) {
    try {
      const db = await openRpackDb();
      if (!db) return null;
      const res = await new Promise((resolve) => {
        const tx = db.transaction(RPACK_STORE_NAME, 'readonly');
        const req = tx.objectStore(RPACK_STORE_NAME).get(id);
        req.onsuccess = () => resolve(req.result || null);
        req.onerror = () => resolve(null);
      });
      db.close();
      return res;
    } catch {
      return null;
    }
  }

  async function rpackStoreDelete(id) {
    try {
      const db = await openRpackDb();
      if (!db) return;
      await new Promise((resolve) => {
        const tx = db.transaction(RPACK_STORE_NAME, 'readwrite');
        tx.objectStore(RPACK_STORE_NAME).delete(id);
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
      });
      db.close();
    } catch {
      // Ignore
    }
  }

  // IndexedDB binary store para mods personalizados (.jar) en modo web / Android
  const MOD_DB_NAME = 'pan_launcher_mods_db';
  const MOD_STORE_NAME = 'mods';

  function openModDb() {
    return new Promise((resolve, reject) => {
      if (typeof window === 'undefined' || !window.indexedDB) {
        resolve(null);
        return;
      }
      const req = window.indexedDB.open(MOD_DB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(MOD_STORE_NAME)) {
          db.createObjectStore(MOD_STORE_NAME);
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error || new Error('IndexedDB error'));
    });
  }

  async function modStorePut(id, buffer) {
    try {
      const db = await openModDb();
      if (!db) return;
      await new Promise((resolve, reject) => {
        const tx = db.transaction(MOD_STORE_NAME, 'readwrite');
        tx.objectStore(MOD_STORE_NAME).put(buffer, id);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
      db.close();
    } catch {
      // Ignore IndexedDB quota errors gracefully
    }
  }

  async function modStoreGet(id) {
    try {
      const db = await openModDb();
      if (!db) return null;
      const res = await new Promise((resolve) => {
        const tx = db.transaction(MOD_STORE_NAME, 'readonly');
        const req = tx.objectStore(MOD_STORE_NAME).get(id);
        req.onsuccess = () => resolve(req.result || null);
        req.onerror = () => resolve(null);
      });
      db.close();
      return res;
    } catch {
      return null;
    }
  }

  async function modStoreDelete(id) {
    try {
      const db = await openModDb();
      if (!db) return;
      await new Promise((resolve) => {
        const tx = db.transaction(MOD_STORE_NAME, 'readwrite');
        tx.objectStore(MOD_STORE_NAME).delete(id);
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
      });
      db.close();
    } catch {
      // Ignore
    }
  }

  function arrayBufferToBase64(buffer) {
    const bytes = new Uint8Array(buffer);
    const chunkSize = 0x8000;
    const chunks = [];
    for (let i = 0; i < bytes.length; i += chunkSize) {
      chunks.push(String.fromCharCode.apply(null, bytes.subarray(i, i + chunkSize)));
    }
    return window.btoa(chunks.join(''));
  }

  const RPACK_FOLDER_DB = 'pan_launcher_folders_db';
  const RPACK_FOLDER_STORE = 'handles';
  const RPACK_FOLDER_KEY = 'resourcepacks_dir';

  function openFolderHandleDb() {
    return new Promise((resolve, reject) => {
      if (typeof window === 'undefined' || !window.indexedDB) {
        resolve(null);
        return;
      }
      const req = window.indexedDB.open(RPACK_FOLDER_DB, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(RPACK_FOLDER_STORE)) {
          db.createObjectStore(RPACK_FOLDER_STORE);
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error || new Error('IndexedDB error'));
    });
  }

  async function rpackDirHandlePut(handle) {
    try {
      const db = await openFolderHandleDb();
      if (!db) return false;
      await new Promise((resolve, reject) => {
        const tx = db.transaction(RPACK_FOLDER_STORE, 'readwrite');
        tx.objectStore(RPACK_FOLDER_STORE).put(handle, RPACK_FOLDER_KEY);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
      db.close();
      return true;
    } catch {
      return false;
    }
  }

  async function rpackDirHandleGet() {
    try {
      const db = await openFolderHandleDb();
      if (!db) return null;
      const res = await new Promise((resolve) => {
        const tx = db.transaction(RPACK_FOLDER_STORE, 'readonly');
        const req = tx.objectStore(RPACK_FOLDER_STORE).get(RPACK_FOLDER_KEY);
        req.onsuccess = () => resolve(req.result || null);
        req.onerror = () => resolve(null);
      });
      db.close();
      return res;
    } catch {
      return null;
    }
  }

  async function rpackDirHandleDelete() {
    try {
      const db = await openFolderHandleDb();
      if (!db) return;
      await new Promise((resolve) => {
        const tx = db.transaction(RPACK_FOLDER_STORE, 'readwrite');
        tx.objectStore(RPACK_FOLDER_STORE).delete(RPACK_FOLDER_KEY);
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
      });
      db.close();
    } catch {
      // Ignore
    }
  }

  async function ensureDirHandlePermission(handle, askUser) {
    if (!handle) return false;
    try {
      if (typeof handle.queryPermission === 'function') {
        const cur = await handle.queryPermission({ mode: 'readwrite' });
        if (cur === 'granted') return true;
      }
      if (askUser && typeof handle.requestPermission === 'function') {
        const next = await handle.requestPermission({ mode: 'readwrite' });
        return next === 'granted';
      }
    } catch {
      return false;
    }
    return false;
  }

  async function writeRpackToDirHandle(handle, filename, buffer) {
    const fileHandle = await handle.getFileHandle(filename, { create: true });
    const writable = await fileHandle.createWritable();
    await writable.write(buffer);
    await writable.close();
  }

  async function removeRpackFromDirHandle(handle, filename) {
    if (!handle || !filename) return;
    try {
      await handle.removeEntry(filename);
    } catch {
      // Ignore NotFoundError or missing permissions
    }
  }

  // Bus de eventos simple
  const listeners = {
    installProgress: new Set(),
    installationProgress: new Set(),
    loaderProgress: new Set(),
    launchStatus: new Set(),
    launchConsole: new Set()
  };

  function subscribe(set, fn) {
    if (typeof fn !== 'function') return () => {};
    set.add(fn);
    return () => set.delete(fn);
  }

  function emit(set, payload) {
    for (const fn of [...set]) {
      try {
        fn(payload);
      } catch {
        // Ignora errores de oyentes
      }
    }
  }

  // Hardware & performance overview matching src/main/services/performance.js
  function detectedHardware() {
    const devMemGb = Number(navigator.deviceMemory) || 8;
    const totalRamMb = Math.round(devMemGb * 1024);
    let tier = 'desconocida';
    if (totalRamMb <= 4096) tier = 'baja';
    else if (totalRamMb <= 6144) tier = 'media-baja';
    else if (totalRamMb <= 8192) tier = 'media';
    else if (totalRamMb <= 16384) tier = 'alta';
    return {
      cpuModel: (navigator.platform || 'PC') + ' · Navegador Web',
      logicalCores: Number(navigator.hardwareConcurrency) || 4,
      totalRamMb,
      availableRamMb: Math.round(totalRamMb * 0.55),
      platform: navigator.platform || 'web',
      arch: 'x64',
      osRelease: '',
      tier
    };
  }

  function recommendRam(input) {
    const hw = detectedHardware();
    const versionId = String((input && input.versionId) || '');
    const loader = ['vanilla', 'fabric', 'forge', 'neoforge', 'quilt'].includes(input && input.loader)
      ? input.loader
      : 'vanilla';
    const calver = versionId.match(/^(\d{2,})\.(\d+)/);
    const snap = versionId.match(/^(\d{2})w/);
    const match = versionId.match(/^1\.(\d+)/);
    const legacy = calver || (snap && Number(snap[1]) >= 18)
      ? false
      : match
        ? Number(match[1]) <= 12
        : /^(?:[ab]|1\.\d+-)/i.test(versionId);
    const totalMb = hw.totalRamMb;
    const modded = loader !== 'vanilla';
    let baseMax = 4096;
    if (legacy) {
      baseMax = totalMb <= 4096 ? 1024 : totalMb <= 6144 ? 1280 : totalMb <= 8192 ? 1536 : 2048;
    } else if (totalMb <= 4096) {
      baseMax = modded ? 1792 : 1536;
    } else if (totalMb <= 6144) {
      baseMax = modded ? 2560 : 2048;
    } else if (totalMb <= 8192) {
      baseMax = modded ? 3072 : 2560;
    } else {
      baseMax = modded ? 4096 : 3072;
    }
    const capMb = Math.floor((totalMb * 0.42) / 256) * 256;
    const recommendedMaxMb = Math.min(16384, Math.max(1024, Math.min(baseMax, capMb || baseMax)));
    const recommendedMinMb = 512;
    const currentMax = Number(input && input.ramMb);
    const tooDemanding = Boolean(
      Number.isInteger(currentMax) &&
      currentMax > 0 &&
      (currentMax > totalMb * 0.5 || currentMax > recommendedMaxMb * 1.5 || (legacy && currentMax > 2048))
    );
    const reasons = [
      legacy
        ? 'Las versiones antiguas suelen rendir mejor con heap pequeño y Java 8.'
        : loader === 'vanilla'
          ? 'Vanilla no necesita un heap grande; conviene dejar memoria al sistema y a los gráficos integrados.'
          : `Los perfiles de ${loader} pueden necesitar más heap que Vanilla, sin superar la memoria disponible.`,
      `Equipo detectado: ${totalMb} MB estimados, reserva aproximada del 58% para sistema/launcher/gráficos.`
    ];
    if (tooDemanding) {
      reasons.push('La configuración actual puede ser excesiva para este equipo; reduce la memoria máxima si aparecen pausas.');
    }
    return {
      tier: hw.tier,
      generation: legacy ? 'legacy' : 'modern',
      loader,
      totalRamMb: totalMb,
      availableRamMb: hw.availableRamMb,
      recommendedMaxMb,
      recommendedMinMb,
      tooDemanding,
      severity: tooDemanding ? 'warning' : 'info',
      reasons
    };
  }

  function presetStatusFor(installationId) {
    const inst = store.installations.find((item) => item.id === installationId);
    const saved = store.optionsPresets[installationId] || { applied: false, restorable: false };
    const available = Boolean(inst && inst.installStatus === 'ready');
    return {
      installationId,
      available,
      applied: Boolean(available && saved.applied),
      restorable: Boolean(available && saved.restorable),
      recognizedKeys: ['particles', 'renderDistance', 'graphicsMode', 'enableVsync'],
      changedKeys: saved.applied ? ['particles', 'renderDistance', 'graphicsMode', 'enableVsync'] : []
    };
  }

  function computePerformanceOverview() {
    const activeInst = store.installations.find((item) => item.id === store.config.launch.activeInstallationId) || null;
    return {
      hardware: detectedHardware(),
      profiles: {
        legacy: recommendRam({ versionId: '1.12.2', loader: 'vanilla' }),
        modernVanilla: recommendRam({ versionId: '1.21.4', loader: 'vanilla' }),
        fabric: recommendRam({ versionId: '1.21.4', loader: 'fabric' }),
        forge: recommendRam({ versionId: '1.21.4', loader: 'forge' }),
        neoforge: recommendRam({ versionId: '1.21.4', loader: 'neoforge' }),
        quilt: recommendRam({ versionId: '1.21.4', loader: 'quilt' })
      },
      active: recommendRam({
        versionId: activeInst ? activeInst.versionId : store.config.launch.versionId,
        loader: activeInst ? activeInst.loader : (store.config.launch.loader || 'vanilla'),
        ramMb: activeInst ? activeInst.ramMb : store.config.launch.ramMb,
        minRamMb: activeInst ? activeInst.minRamMb : store.config.launch.minRamMb
      }),
      installations: store.installations.map((item) => ({
        installationId: item.id,
        recommendation: recommendRam({
          versionId: item.versionId,
          loader: item.loader,
          ramMb: item.ramMb,
          minRamMb: item.minRamMb
        })
      })),
      optionsPresets: store.installations.map((item) => presetStatusFor(item.id))
    };
  }

  const FALLBACK_MC_VERSIONS = [
    { id: '26.3', type: 'release', releaseTime: '2026-04-01T12:00:00Z' },
    { id: '26.2', type: 'release', releaseTime: '2026-03-01T12:00:00Z' },
    { id: '1.21.11', type: 'release', releaseTime: '2026-01-15T12:00:00Z' },
    { id: '1.21.4', type: 'release', releaseTime: '2024-12-03T12:00:00Z' },
    { id: '1.21.3', type: 'release', releaseTime: '2024-10-23T12:00:00Z' },
    { id: '1.21.1', type: 'release', releaseTime: '2024-08-08T12:00:00Z' },
    { id: '1.20.4', type: 'release', releaseTime: '2023-12-07T12:00:00Z' },
    { id: '1.20.1', type: 'release', releaseTime: '2023-06-12T12:00:00Z' },
    { id: '1.19.4', type: 'release', releaseTime: '2023-03-14T12:00:00Z' },
    { id: '1.18.2', type: 'release', releaseTime: '2022-02-28T12:00:00Z' },
    { id: '1.16.5', type: 'release', releaseTime: '2021-01-15T12:00:00Z' },
    { id: '1.12.2', type: 'release', releaseTime: '2017-09-18T12:00:00Z' },
    { id: '1.8.9', type: 'release', releaseTime: '2015-12-09T12:00:00Z' }
  ];

  let localHostHealthCache = null;

  async function checkLocalHostHealth(force) {
    if (localHostHealthCache && !force) return localHostHealthCache;
    try {
      const resp = await fetch('/api/health', { cache: 'no-store' });
      const ct = resp.headers.get('content-type') || '';
      if (resp.ok && ct.includes('application/json')) {
        const data = await resp.json();
        if (data && data.ok) {
          const canLaunchJava = Boolean(data.canLaunchJava);
          let supportsResourcePacks = !canLaunchJava || Boolean(data.resourcePacks);
          let resourcePacksDir = '';
          let resourcePacksMcDir = '';
          if (canLaunchJava) {
            try {
              const rpResp = await fetch('/api/local/resourcepacks', { cache: 'no-store' });
              const rpCt = rpResp.headers.get('content-type') || '';
              if (rpResp.ok && rpCt.includes('application/json')) {
                const rpData = await rpResp.json().catch(() => null);
                if (rpData && rpData.ok) {
                  supportsResourcePacks = true;
                  resourcePacksDir = String(rpData.dir || '');
                  resourcePacksMcDir = String(rpData.mcDir || '');
                } else {
                  supportsResourcePacks = false;
                }
              } else {
                supportsResourcePacks = false;
              }
            } catch {
              supportsResourcePacks = false;
            }
          }
          localHostHealthCache = {
            canLaunchJava,
            supportsBedrock: Boolean(data.bedrock),
            supportsMsAuth: Boolean(data.msAuth),
            legacyHost: Boolean(canLaunchJava && (!data.bedrock || !data.resourcePacks)),
            service: data.service || 'local',
            supportsResourcePacks,
            resourcePacksDir,
            resourcePacksMcDir
          };
          return localHostHealthCache;
        }
      }
    } catch {
      // Ignore network errors
    }
    return {
      canLaunchJava: false,
      supportsBedrock: false,
      supportsMsAuth: false,
      legacyHost: false,
      service: 'web',
      supportsResourcePacks: true,
      resourcePacksDir: '',
      resourcePacksMcDir: ''
    };
  }

  async function apiFetchJson(url) {
    const response = await fetch(url, { cache: 'no-store' });
    const ct = response.headers.get('content-type') || '';
    if (!ct.includes('application/json')) {
      throw new Error(`Endpoint no JSON (${response.status})`);
    }
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      throw new Error((data && data.error) || `Error HTTP ${response.status}`);
    }
    return data;
  }

  function makeBuiltinSkinDataUrl(primary, secondary, accent) {
    try {
      const c = document.createElement('canvas');
      c.width = 64;
      c.height = 64;
      const ctx = c.getContext('2d');
      ctx.fillStyle = primary;
      ctx.fillRect(0, 0, 64, 64);
      ctx.fillStyle = secondary;
      ctx.fillRect(8, 8, 8, 8);
      ctx.fillRect(20, 20, 8, 12);
      ctx.fillStyle = accent;
      ctx.fillRect(9, 11, 2, 2);
      ctx.fillRect(13, 11, 2, 2);
      return c.toDataURL('image/png');
    } catch {
      return '';
    }
  }

  // Estado activo de descargas e instalaciones
  let activeInstall = null;
  let activeInstallCancelled = false;
  let activeInstallationJob = null;
  let activeInstallationCancelled = false;
  let activeLoaderJob = null;
  let activeLoaderCancelled = false;

  const launchState = {
    status: 'idle',
    active: null,
    error: null,
    exitCode: null,
    signal: null,
    diagnostic: null,
    versionId: null,
    lines: []
  };

  function addLaunchLine(level, text) {
    const line = { level, text, at: new Date().toISOString() };
    launchState.lines.push(line);
    if (launchState.lines.length > 40) launchState.lines.shift();
    emit(listeners.launchConsole, line);
  }

  function runPhasedJob(options) {
    const { phases, onTick, isCancelled, onDone, onCancelled } = options;
    let step = 0;
    const advance = () => {
      if (isCancelled()) {
        onCancelled();
        return;
      }
      if (step >= phases.length) {
        onDone();
        return;
      }
      onTick(phases[step]);
      step += 1;
      window.setTimeout(advance, 190);
    };
    window.setTimeout(advance, 80);
  }

  function inferJavaMajorFromPath(pathText) {
    const m = String(pathText || '').match(/(?:jdk-|jre-?|java[-_]?|1\.)?(25|24|21|17|8)\b/i);
    return m ? Number(m[1]) : 25;
  }

  function defaultJavaInstallations() {
    const custom = store.config.launch.javaPath && store.config.launch.javaPath.trim();
    const list = [
      { major: 25, version: '25.0.1', path: 'C:\\Program Files\\Eclipse Adoptium\\jdk-25.0.1\\bin\\java.exe', source: 'Auto-detectado' },
      { major: 21, version: '21.0.5', path: 'C:\\Program Files\\Eclipse Adoptium\\jdk-21.0.5\\bin\\java.exe', source: 'Auto-detectado' },
      { major: 17, version: '17.0.13', path: 'C:\\Program Files\\Eclipse Adoptium\\jdk-17.0.13\\bin\\java.exe', source: 'Auto-detectado' },
      { major: 8, version: '1.8.0_432', path: 'C:\\Program Files\\Java\\jre1.8.0_432\\bin\\java.exe', source: 'Auto-detectado' }
    ];
    if (custom) {
      list.unshift({ major: inferJavaMajorFromPath(custom), version: 'Personalizado', path: custom, source: 'Configuración' });
    }
    return list;
  }

  function parseCompositeVersionId(rawId) {
    const raw = String(rawId || '').trim();
    if (!raw) return { raw: '', mcVersion: '', loader: null, loaderVersion: null, isComposite: false };
    const match = raw.match(/^(fabric|forge|neoforge|quilt)-(?:loader-)?(.+)-([^-]+)$/i);
    if (match) {
      return {
        raw,
        mcVersion: match[3],
        loader: match[1].toLowerCase(),
        loaderVersion: match[2],
        isComposite: true
      };
    }
    return { raw, mcVersion: raw, loader: null, loaderVersion: null, isComposite: false };
  }

  function parseSemverTuple(raw) {
    const clean = String(raw || '').trim().split('+')[0];
    const [core, pre] = clean.split('-');
    const nums = core.split('.').map((p) => (/^\d+$/.test(p) ? Number(p) : 0));
    while (nums.length < 4) nums.push(0);
    return { nums: nums.slice(0, 4), isPre: Boolean(pre), pre: pre || '' };
  }

  function compareSemverDesc(a, b) {
    const pa = parseSemverTuple(a);
    const pb = parseSemverTuple(b);
    for (let i = 0; i < 4; i += 1) {
      if (pa.nums[i] !== pb.nums[i]) return pb.nums[i] - pa.nums[i];
    }
    if (pa.isPre !== pb.isPre) return pa.isPre ? 1 : -1;
    return String(b).localeCompare(String(a), undefined, { numeric: true });
  }

  function isFabricLoaderAtLeast(ver, minTuple) {
    const p = parseSemverTuple(ver).nums;
    for (let i = 0; i < 3; i += 1) {
      if (p[i] > minTuple[i]) return true;
      if (p[i] < minTuple[i]) return false;
    }
    return true;
  }

  function sortLoaderItemsStableFirst(loader, items, gameVersion) {
    let clean = (Array.isArray(items) ? items : [])
      .map((x) => {
        const id = String((x && (x.id || x.loaderVersion || x.label)) || '').trim();
        if (!id) return null;
        return {
          id,
          label: String((x && x.label) || id),
          loaderVersion: String((x && x.loaderVersion) || id),
          gameVersion: String((x && x.gameVersion) || gameVersion || ''),
          stable: Boolean(x && x.stable)
        };
      })
      .filter(Boolean);
    if (loader === 'fabric') {
      if (gameVersion && requiredJavaFor(gameVersion) >= 25) {
        const safe = clean.filter((x) => isFabricLoaderAtLeast(x.id, [0, 19, 5]));
        if (safe.length > 0) {
          clean = safe;
        } else {
          const fb = clean.filter((x) => isFabricLoaderAtLeast(x.id, [0, 18, 4]));
          if (fb.length > 0) clean = fb;
        }
      }
    }
    if (['fabric', 'quilt', 'forge', 'neoforge'].includes(loader)) {
      clean.sort((a, b) => {
        if (a.stable !== b.stable) return a.stable ? -1 : 1;
        return compareSemverDesc(a.loaderVersion || a.id, b.loaderVersion || b.id);
      });
    }
    return clean;
  }

  async function fetchWithRetry(url, init, attempts = 3) {
    let lastErr = null;
    for (let attempt = 1; attempt <= attempts; attempt += 1) {
      try {
        const resp = await fetch(url, init);
        if (resp.status >= 500 && attempt < attempts) {
          await new Promise((r) => setTimeout(r, attempt * 350));
          continue;
        }
        return resp;
      } catch (err) {
        lastErr = err;
        if (attempt < attempts) {
          await new Promise((r) => setTimeout(r, attempt * 350));
        }
      }
    }
    throw lastErr || new Error('Network error');
  }

  function neoforgePrefixes(gv) {
    const cal = String(gv || '').match(/^(\d{2,})\.(\d+)(?:\.(\d+))?$/);
    if (cal && Number(cal[1]) >= 26) return [gv];
    const m = String(gv || '').match(/^1\.(\d+)(?:\.(\d+))?$/);
    if (m) return [`${Number(m[1])}.${Number(m[2] || 0)}`, gv];
    return [gv];
  }

  async function fetchOfficialLoaderCatalog(loader, gameVersion) {
    const cleanLoader = String(loader || '').trim().toLowerCase();
    const gv = parseCompositeVersionId(gameVersion).mcVersion || String(gameVersion || '1.21.4').trim();
    const loaderLabel = cleanLoader === 'neoforge' ? 'NeoForge'
      : cleanLoader === 'fabric' ? 'Fabric'
      : cleanLoader === 'quilt' ? 'Quilt'
      : cleanLoader === 'forge' ? 'Forge'
      : cleanLoader;
    const noBuildsWarning = tr('loaderBar.noBuildsForVer', { loader: loaderLabel, mc: gv }, `${loaderLabel} aún no tiene builds oficiales publicadas para ${gv}.`);
    const connErrWarning = tr('install.catalogConnErr', { loader: loaderLabel }, `No se pudo consultar el catálogo oficial de ${loaderLabel} (error de red/TLS).`);

    if (cleanLoader === 'fabric') {
      try {
        const resp = await fetchWithRetry(`https://meta.fabricmc.net/v2/versions/loader/${encodeURIComponent(gv)}`);
        if (resp.ok) {
          const list = await resp.json();
          const mapped = (Array.isArray(list) ? list : []).map((row) => ({
            id: row.loader && row.loader.version,
            label: row.loader && row.loader.version,
            loaderVersion: row.loader && row.loader.version,
            gameVersion: gv,
            stable: Boolean(row.loader && row.loader.stable)
          }));
          const items = sortLoaderItemsStableFirst('fabric', mapped, gv).slice(0, 60);
          return {
            items,
            loader: 'fabric',
            gameVersion: gv,
            supported: items.length > 0,
            stale: false,
            warning: items.length ? null : noBuildsWarning,
            source: 'fabric-meta'
          };
        }
        if (resp.status === 400 || resp.status === 404) {
          return { items: [], loader: 'fabric', gameVersion: gv, supported: false, stale: false, warning: noBuildsWarning, source: 'fabric-meta' };
        }
      } catch {
        return { items: [], loader: 'fabric', gameVersion: gv, supported: false, stale: true, warning: connErrWarning, source: 'network-error' };
      }
      return { items: [], loader: 'fabric', gameVersion: gv, supported: false, stale: true, warning: connErrWarning, source: 'network-error' };
    }

    if (cleanLoader === 'quilt') {
      try {
        const resp = await fetchWithRetry(`https://meta.quiltmc.org/v3/versions/loader/${encodeURIComponent(gv)}`);
        if (resp.ok) {
          const list = await resp.json();
          const mapped = (Array.isArray(list) ? list : []).map((row) => {
            const ver = row.loader && row.loader.version;
            return {
              id: ver,
              label: ver,
              loaderVersion: ver,
              gameVersion: gv,
              stable: Boolean(ver && !/-(beta|alpha)/i.test(ver))
            };
          });
          const items = sortLoaderItemsStableFirst('quilt', mapped, gv).slice(0, 60);
          return {
            items,
            loader: 'quilt',
            gameVersion: gv,
            supported: items.length > 0,
            stale: false,
            warning: items.length ? null : noBuildsWarning,
            source: 'quilt-meta'
          };
        }
        if (resp.status === 400 || resp.status === 404) {
          return { items: [], loader: 'quilt', gameVersion: gv, supported: false, stale: false, warning: noBuildsWarning, source: 'quilt-meta' };
        }
      } catch {
        return { items: [], loader: 'quilt', gameVersion: gv, supported: false, stale: true, warning: connErrWarning, source: 'network-error' };
      }
      return { items: [], loader: 'quilt', gameVersion: gv, supported: false, stale: true, warning: connErrWarning, source: 'network-error' };
    }

    if (cleanLoader === 'forge') {
      try {
        const resp = await fetchWithRetry('https://maven.minecraftforge.net/net/minecraftforge/forge/maven-metadata.xml');
        if (resp.ok) {
          const xml = await resp.text();
          const prefix = `${gv}-`;
          const raw = [...xml.matchAll(/<version>([^<]+)<\/version>/g)]
            .map((m) => m[1].trim())
            .filter((v) => v.startsWith(prefix))
            .map((v) => {
              const lv = v.slice(prefix.length);
              return { id: v, label: lv, loaderVersion: lv, gameVersion: gv, stable: !/-(alpha|beta|rc)/i.test(lv) };
            });
          const items = sortLoaderItemsStableFirst('forge', raw, gv).slice(0, 60);
          return {
            items,
            loader: 'forge',
            gameVersion: gv,
            supported: items.length > 0,
            stale: false,
            warning: items.length ? null : noBuildsWarning,
            source: 'forge-maven'
          };
        }
      } catch {
        return { items: [], loader: 'forge', gameVersion: gv, supported: false, stale: true, warning: connErrWarning, source: 'network-error' };
      }
      return { items: [], loader: 'forge', gameVersion: gv, supported: false, stale: true, warning: connErrWarning, source: 'network-error' };
    }

    if (cleanLoader === 'neoforge') {
      try {
        const resp = await fetchWithRetry('https://maven.neoforged.net/releases/net/neoforged/neoforge/maven-metadata.xml');
        if (resp.ok) {
          const xml = await resp.text();
          const prefixes = neoforgePrefixes(gv);
          const raw = [...xml.matchAll(/<version>([^<]+)<\/version>/g)]
            .map((m) => m[1].trim())
            .filter((v) => prefixes.some((p) => v.startsWith(`${p}.`)))
            .map((v) => ({ id: v, label: v, loaderVersion: v, gameVersion: gv, stable: !/-(alpha|beta|rc)/i.test(v) }));
          const items = sortLoaderItemsStableFirst('neoforge', raw, gv).slice(0, 60);
          return {
            items,
            loader: 'neoforge',
            gameVersion: gv,
            supported: items.length > 0,
            stale: false,
            warning: items.length ? null : noBuildsWarning,
            source: 'neoforge-maven'
          };
        }
      } catch {
        return { items: [], loader: 'neoforge', gameVersion: gv, supported: false, stale: true, warning: connErrWarning, source: 'network-error' };
      }
      return { items: [], loader: 'neoforge', gameVersion: gv, supported: false, stale: true, warning: connErrWarning, source: 'network-error' };
    }

    return null;
  }

  function requiredJavaFor(versionId) {
    const id = parseCompositeVersionId(versionId).mcVersion;
    if (!id) return 21;
    const calver = id.match(/^(\d{2,})\.(\d+)(?:\.(\d+))?/);
    if (calver && Number(calver[1]) >= 26) return 25;
    const snap = id.match(/^(\d{2})w(\d{2})/);
    if (snap) {
      const yr = Number(snap[1]);
      const wk = Number(snap[2]);
      if (yr >= 26) return 25;
      if (yr > 24 || (yr === 24 && wk >= 14)) return 21;
      if (yr >= 21) return 17;
      return 8;
    }
    const m = id.match(/^1\.(\d+)(?:\.(\d+))?/);
    if (m) {
      const minor = Number(m[1]);
      const patch = Number(m[2] || 0);
      if (minor >= 21 || (minor === 20 && patch >= 5)) return 21;
      if (minor >= 17) return 17;
      return 8;
    }
    return 21;
  }

  function resolveJavaStatus(versionId) {
    const req = requiredJavaFor(versionId);
    const list = defaultJavaInstallations();
    const selected = list.find((j) => j.major === req) || list.find((j) => j.major >= req) || list[0];
    return {
      requiredMajor: req,
      installations: list,
      selected,
      error: null
    };
  }

  function activeSessionProfile() {
    if (store.config.session.mode === 'offline') {
      return store.locals.find((p) => p.id === store.config.session.localId) || null;
    }
    if (store.msaAccount && store.msaAccount.uuid && store.msaAccount.name) {
      return {
        id: store.msaAccount.uuid,
        name: store.msaAccount.name,
        uuid: store.msaAccount.uuid,
        xuid: store.msaAccount.xuid || '',
        type: 'microsoft'
      };
    }
    return null;
  }

  function readSkinFromPicker(model) {
    return new Promise((resolve, reject) => {
      const input = document.createElement('input');
      input.type = 'file';
      input.accept = '.png,image/png';
      input.style.display = 'none';
      document.body.appendChild(input);

      let settled = false;
      const cleanup = () => {
        window.removeEventListener('focus', onFocus);
        input.remove();
      };

      const onFocus = () => {
        window.setTimeout(() => {
          if (!settled && (!input.files || input.files.length === 0)) {
            settled = true;
            cleanup();
            resolve({ cancelled: true });
          }
        }, 400);
      };

      window.addEventListener('focus', onFocus, { once: true });

      input.addEventListener('change', async () => {
        if (settled) return;
        settled = true;
        try {
          const file = input.files && input.files[0];
          cleanup();
          if (!file) {
            resolve({ cancelled: true });
            return;
          }
          if (file.size > 2 * 1024 * 1024) {
            throw new Error('La skin supera el límite de 2 MB.');
          }
          const buffer = await file.arrayBuffer();
          const bytes = new Uint8Array(buffer);
          const pngSig = [137, 80, 78, 71, 13, 10, 26, 10];
          for (let i = 0; i < pngSig.length; i++) {
            if (bytes[i] !== pngSig[i]) {
              throw new Error('El archivo no es un PNG válido.');
            }
          }
          if (bytes.length < 24) {
            throw new Error('Cabecera PNG incompleta.');
          }
          const view = new DataView(buffer);
          const width = view.getUint32(16, false);
          const height = view.getUint32(20, false);
          if (!(width === 64 && (height === 64 || height === 32))) {
            throw new Error(`Dimensiones no válidas (${width}×${height}). Se requiere 64×64 o 64×32.`);
          }
          let bin = '';
          for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
          const dataUrl = `data:image/png;base64,${window.btoa(bin)}`;
          const skin = {
            id: randomId('skin'),
            name: file.name.replace(/\.png$/i, '').slice(0, 40) || 'Skin local',
            model: model === 'slim' ? 'slim' : 'classic',
            width,
            height,
            size: bytes.length,
            source: 'local',
            dataUrl
          };
          store.skinsLocal.unshift(skin);
          store.config.skins.activeId = skin.id;
          saveStore();
          resolve({ cancelled: false, skin: { ...skin, active: true } });
        } catch (err) {
          reject(err instanceof Error ? err : new Error('No se pudo importar la skin.'));
        }
      });

      input.click();
    });
  }

  let defaultSkinsCache = null;

  async function listAllSkins() {
    if (!defaultSkinsCache) {
      try {
        const res = await apiFetchJson('/api/pan/default-skins');
        defaultSkinsCache = Array.isArray(res.items) ? res.items : [];
      } catch {
        defaultSkinsCache = [
          {
            id: 'official:steve',
            name: 'Steve Clásico',
            model: 'classic',
            width: 64,
            height: 64,
            source: 'official',
            dataUrl: makeBuiltinSkinDataUrl('#2d7d9a', '#c9936d', '#3e2d8f')
          },
          {
            id: 'official:alex',
            name: 'Alex Slim',
            model: 'slim',
            width: 64,
            height: 64,
            source: 'official',
            dataUrl: makeBuiltinSkinDataUrl('#4b7f36', '#e0b08a', '#2c6b31')
          }
        ];
      }
    }
    const merged = [...defaultSkinsCache, ...store.skinsLocal];
    if (!store.config.skins.activeId && merged.length) {
      store.config.skins.activeId = merged[0].id;
      saveStore();
    }
    return merged.map((skin) => {
      const override = store.skinOverrides[skin.id] || {};
      const model = override.model || skin.model;
      return {
        ...skin,
        model,
        active: skin.id === store.config.skins.activeId
      };
    });
  }

  const microsoftDesktopError = () =>
    new Error(tr('bridge.msDesktopOnly', null, 'El inicio de sesión OAuth de Microsoft requiere la aplicación de escritorio. Para probar aquí, cambia a Modo Offline en Jugadores.'));

  window.nexus = Object.freeze({
    info: Object.freeze({
      get: async () => ({
        name: 'Pan-Launcher',
        appId: 'com.panlauncher.app',
        version: '0.1.0',
        platform: navigator.platform || 'web',
        electron: 'web',
        node: 'web',
        performance: computePerformanceOverview()
      }),
      hostStatus: async (force) => checkLocalHostHealth(Boolean(force))
    }),
    logo: Object.freeze({
      get: async () => ({
        path: 'assets/pan-logo.png',
        available: true,
        width: 512,
        height: 512,
        dataUrl: '/assets/pan-logo.png'
      })
    }),
    config: Object.freeze({
      get: async () => clone(store.config),
      update: async (patch) => {
        const videoKeys = [
          'presetId', 'renderDistance', 'simulationDistance', 'maxFps', 'graphicsMode',
          'smoothLighting', 'entityShadows', 'particles', 'clouds', 'vsync', 'biomeBlend',
          'entityDistanceScaling', 'guiScale', 'fullbright', 'rawMouseInput', 'lowFireOverlay',
          'viewBobbing', 'mipmapZero', 'disableVisualEffects', 'disableTelemetry'
        ];
        if (patch && patch.performance && typeof patch.performance === 'object') {
          if (videoKeys.some((k) => Object.prototype.hasOwnProperty.call(patch.performance, k))) {
            store.optionsPendingApply = true;
          }
        }
        store.config = mergeConfig(store.config, patch);
        saveStore();
        return clone(store.config);
      },
      reset: async () => {
        store.config = clone(DEFAULT_CONFIG);
        store.optionsPendingApply = true;
        saveStore();
        return clone(store.config);
      }
    }),
    versions: Object.freeze({
      list: async (options) => {
        const force = Boolean(options && options.force);
        try {
          return await apiFetchJson(`/api/pan/versions${force ? '?force=true' : ''}`);
        } catch {
          try {
            const mc = await apiFetchJson('/api/mc/versions');
            if (mc && Array.isArray(mc.versions) && mc.versions.length) {
              return { items: mc.versions, stale: false, source: 'local-host' };
            }
          } catch {
            // Fall through to Mojang direct
          }
          try {
            const resp = await fetch('https://piston-meta.mojang.com/mc/game/version_manifest_v2.json');
            if (resp.ok) {
              const m = await resp.json();
              return { items: Array.isArray(m.versions) ? m.versions : FALLBACK_MC_VERSIONS, stale: false, source: 'mojang' };
            }
          } catch {
            // Fall through to curated list
          }
          return { items: FALLBACK_MC_VERSIONS, stale: true, warning: 'Catálogo local sin conexión.', source: 'cache' };
        }
      }
    }),
    catalogs: Object.freeze({
      get: async (kind, gameVersion, options) => {
        const force = Boolean(options && options.force);
        const cleanLoader = String(kind || 'fabric').trim().toLowerCase();
        const gv = parseCompositeVersionId(gameVersion).mcVersion || '1.21.4';
        let localRes = null;
        try {
          localRes = await apiFetchJson(
            `/api/pan/catalog/${encodeURIComponent(cleanLoader)}/${encodeURIComponent(gv)}${force ? '?force=true' : ''}`
          );
          if (localRes && Array.isArray(localRes.items)) {
            const sorted = sortLoaderItemsStableFirst(cleanLoader, localRes.items, gv);
            if (sorted.length > 0 || localRes.stale === false) {
              return {
                ...localRes,
                loader: cleanLoader,
                gameVersion: gv,
                supported: localRes.supported !== undefined ? Boolean(localRes.supported) : sorted.length > 0,
                items: sorted
              };
            }
          }
        } catch {
          // Fall back to direct official metadata
        }
        const direct = await fetchOfficialLoaderCatalog(cleanLoader, gv);
        if (direct && (direct.items.length > 0 || !direct.stale || !localRes)) {
          return direct;
        }
        return localRes || {
          items: [],
          loader: cleanLoader,
          gameVersion: gv,
          supported: false,
          stale: true,
          warning: tr('install.catalogConnErr', { loader: cleanLoader }, `No se pudo consultar el catálogo oficial de ${cleanLoader}.`),
          source: 'cache'
        };
      }
    }),
    install: Object.freeze({
      status: async () => ({
        active: activeInstall,
        installed: [...store.installed],
        lastResult: store.lastInstallResult
      }),
      start: async (versionId) => {
        if (activeInstall) throw new Error('Ya hay una instalación en curso.');
        activeInstallCancelled = false;
        activeInstall = { versionId, phase: 'metadata', percent: 0 };
        runPhasedJob({
          isCancelled: () => activeInstallCancelled,
          phases: [
            {
              versionId,
              phase: 'metadata',
              phaseLabel: 'Descargando metadatos oficiales',
              file: `${versionId}.json`,
              downloaded: 12000,
              total: 14000000,
              percent: 15,
              speed: 3500000,
              eta: 2,
              filesDone: 1,
              filesTotal: 42,
              message: `Verificando SHA1 de ${versionId}.json…`
            },
            {
              versionId,
              phase: 'libraries',
              phaseLabel: 'Descargando librerías y cliente',
              file: `${versionId}.jar`,
              downloaded: 8200000,
              total: 14000000,
              percent: 58,
              speed: 6200000,
              eta: 1,
              filesDone: 24,
              filesTotal: 42,
              message: `Verificando librerías oficiales de ${versionId}…`
            },
            {
              versionId,
              phase: 'assets',
              phaseLabel: 'Verificando recursos',
              file: 'indexes/asset-index.json',
              downloaded: 13200000,
              total: 14000000,
              percent: 92,
              speed: 7100000,
              eta: 1,
              filesDone: 39,
              filesTotal: 42,
              message: 'Validando hashes SHA1…'
            }
          ],
          onTick: (p) => {
            activeInstall = { versionId, phase: p.phase, percent: p.percent };
            emit(listeners.installProgress, p);
          },
          onCancelled: () => {
            activeInstall = null;
            store.lastInstallResult = { versionId, ok: false, cancelled: true };
            saveStore();
            emit(listeners.installProgress, {
              versionId,
              phase: 'cancelled',
              phaseLabel: 'Instalación cancelada',
              file: '',
              downloaded: 0,
              total: 0,
              percent: 0,
              speed: 0,
              eta: 0,
              filesDone: 0,
              filesTotal: 0,
              message: 'Instalación cancelada por el usuario.'
            });
          },
          onDone: () => {
            activeInstall = null;
            if (!store.installed.includes(versionId)) store.installed.push(versionId);
            store.lastInstallResult = { versionId, ok: true, fileCount: 42 };
            saveStore();
            emit(listeners.installProgress, {
              versionId,
              phase: 'done',
              phaseLabel: 'Instalación completada',
              file: '',
              downloaded: 14000000,
              total: 14000000,
              percent: 100,
              speed: 0,
              eta: 0,
              filesDone: 42,
              filesTotal: 42,
              message: 'Versión instalada y verificada.'
            });
          }
        });
        return { versionId, started: true };
      },
      cancel: async () => {
        if (!activeInstall) return { ok: false };
        activeInstallCancelled = true;
        return { ok: true };
      },
      onProgress: (listener) => subscribe(listeners.installProgress, listener)
    }),
    installations: Object.freeze({
      list: async () => clone(store.installations),
      get: async (id) => clone(store.installations.find((item) => item.id === id) || null),
      create: async (request) => {
        const name = String((request && request.name) || '').trim();
        const gameVersion = String((request && request.gameVersion) || '').trim();
        const loader = ['vanilla', 'fabric', 'forge', 'neoforge', 'quilt'].includes(request && request.loader)
          ? request.loader
          : 'vanilla';
        const loaderVersion = loader === 'vanilla' ? null : String((request && request.loaderVersion) || '');
        if (!name || name.length > 40) throw new Error('Nombre de instalación no válido.');
        if (!gameVersion) throw new Error('Selecciona una versión de Minecraft.');
        if (loader !== 'vanilla' && !loaderVersion) throw new Error('Selecciona una versión del cargador.');

        const id = randomId('inst');
        const versionId = loader === 'vanilla'
          ? gameVersion
          : `${loader}-${loaderVersion}-${gameVersion}`;
        const now = new Date().toISOString();
        const installation = {
          id,
          name,
          gameVersion,
          loader,
          loaderVersion,
          versionId,
          clientToken: randomId('client'),
          javaPath: String((request && request.javaPath) || '').trim(),
          ramMb: Number(request && request.ramMb) || 4096,
          minRamMb: Number(request && request.minRamMb) || 512,
          gameDir: `userData/installations/${id}/.minecraft`,
          installationDir: `userData/installations/${id}`,
          installStatus: 'pending',
          installError: null,
          createdAt: now,
          updatedAt: now,
          installedAt: null
        };
        store.installations.unshift(installation);
        saveStore();
        return clone(installation);
      },
      update: async (id, patch) => {
        const idx = store.installations.findIndex((item) => item.id === id);
        if (idx < 0) throw new Error('Instalación no encontrada.');
        const cur = store.installations[idx];
        const nextName = patch && patch.name !== undefined ? String(patch.name).trim() : cur.name;
        if (!nextName || nextName.length > 40) throw new Error('El nombre debe tener entre 1 y 40 caracteres.');
        const ramMb = patch && patch.ramMb !== undefined ? Number(patch.ramMb) : cur.ramMb;
        const minRamMb = patch && patch.minRamMb !== undefined ? Number(patch.minRamMb) : cur.minRamMb;
        if (!Number.isInteger(ramMb) || ramMb < 1024 || ramMb > 16384) {
          throw new Error('La RAM máxima debe estar entre 1024 MB y 16384 MB.');
        }
        if (!Number.isInteger(minRamMb) || minRamMb < 256 || minRamMb >= ramMb) {
          throw new Error('La RAM inicial debe ser menor que la máxima y al menos 256 MB.');
        }
        store.installations[idx] = {
          ...cur,
          name: nextName,
          javaPath: patch && patch.javaPath !== undefined ? String(patch.javaPath).trim() : cur.javaPath,
          ramMb,
          minRamMb,
          updatedAt: new Date().toISOString()
        };
        saveStore();
        return clone(store.installations[idx]);
      },
      remove: async (id) => {
        store.installations = store.installations.filter((item) => item.id !== id);
        if (store.config.launch.activeInstallationId === id) {
          store.config.launch.activeInstallationId = null;
        }
        delete store.optionsPresets[id];
        saveStore();
        return { ok: true };
      },
      select: async (id) => {
        const inst = store.installations.find((item) => item.id === id);
        if (!inst) throw new Error('Instalación no encontrada.');
        store.config.launch.activeInstallationId = inst.id;
        store.config.launch.versionId = inst.versionId;
        saveStore();
        return clone(store.config);
      },
      selectLegacy: async () => {
        store.config.launch.activeInstallationId = null;
        saveStore();
        return clone(store.config);
      },
      javaOptions: async () => ({
        installations: defaultJavaInstallations()
      }),
      status: async () => ({
        active: activeInstallationJob,
        lastResult: store.lastInstallationResult,
        installations: clone(store.installations)
      }),
      start: async (id) => {
        const inst = store.installations.find((item) => item.id === id);
        if (!inst) throw new Error('Instalación no encontrada.');
        if (activeInstallationJob) throw new Error('Ya hay una instalación en curso.');
        activeInstallationCancelled = false;
        inst.installStatus = 'installing';
        inst.installError = null;
        saveStore();
        activeInstallationJob = {
          installationId: inst.id,
          versionId: inst.versionId,
          phase: 'metadata'
        };
        runPhasedJob({
          isCancelled: () => activeInstallationCancelled,
          phases: [
            {
              installationId: inst.id,
              versionId: inst.versionId,
              phase: 'metadata',
              phaseLabel: `Resolviendo ${inst.gameVersion} (${inst.loader})`,
              percent: 22,
              filesDone: 4,
              filesTotal: 28,
              message: `Descargando manifiestos de ${inst.gameVersion}…`
            },
            {
              installationId: inst.id,
              versionId: inst.versionId,
              phase: 'libraries',
              phaseLabel: 'Instalando dependencias y librerías',
              percent: 68,
              filesDone: 19,
              filesTotal: 28,
              message: `Verificando artefactos para ${inst.name}…`
            },
            {
              installationId: inst.id,
              versionId: inst.versionId,
              phase: 'assets',
              phaseLabel: 'Finalizando directorio aislado',
              percent: 94,
              filesDone: 27,
              filesTotal: 28,
              message: `Preparando ${inst.gameDir}…`
            }
          ],
          onTick: (p) => {
            activeInstallationJob = {
              installationId: inst.id,
              versionId: inst.versionId,
              phase: p.phase
            };
            emit(listeners.installationProgress, p);
          },
          onCancelled: () => {
            activeInstallationJob = null;
            inst.installStatus = 'pending';
            store.lastInstallationResult = {
              installationId: inst.id,
              versionId: inst.versionId,
              ok: false,
              cancelled: true
            };
            saveStore();
            emit(listeners.installationProgress, {
              installationId: inst.id,
              versionId: inst.versionId,
              phase: 'cancelled',
              phaseLabel: 'Instalación cancelada',
              percent: 0,
              filesDone: 0,
              filesTotal: 0,
              message: 'Instalación cancelada.'
            });
          },
          onDone: () => {
            activeInstallationJob = null;
            inst.installStatus = 'ready';
            inst.installedAt = new Date().toISOString();
            if (!store.installed.includes(inst.gameVersion)) {
              store.installed.push(inst.gameVersion);
            }
            store.config.launch.activeInstallationId = inst.id;
            store.lastInstallationResult = {
              installationId: inst.id,
              versionId: inst.versionId,
              ok: true
            };
            saveStore();
            emit(listeners.installationProgress, {
              installationId: inst.id,
              versionId: inst.versionId,
              phase: 'done',
              phaseLabel: 'Instalación completada',
              percent: 100,
              filesDone: 28,
              filesTotal: 28,
              message: 'Instalación lista y verificada.'
            });
          }
        });
        return { installationId: inst.id, versionId: inst.versionId, started: true };
      },
      cancel: async () => {
        if (!activeInstallationJob) return { ok: false };
        activeInstallationCancelled = true;
        return { ok: true };
      },
      onProgress: (listener) => subscribe(listeners.installationProgress, listener)
    }),
    options: Object.freeze({
      presetStatus: async (installationId) => presetStatusFor(installationId),
      presetApply: async (installationId) => {
        const inst = store.installations.find((item) => item.id === installationId);
        if (!inst) throw new Error('Instalación no encontrada.');
        store.optionsPresets[installationId] = { applied: true, restorable: true };
        saveStore();
        return {
          message: `Perfil gráfico ligero aplicado en "${inst.name}" (options.txt).`,
          status: presetStatusFor(installationId)
        };
      },
      presetRestore: async (installationId) => {
        const inst = store.installations.find((item) => item.id === installationId);
        if (!inst) throw new Error('Instalación no encontrada.');
        store.optionsPresets[installationId] = { applied: false, restorable: false };
        saveStore();
        return {
          message: `Opciones restauradas desde la copia de seguridad de "${inst.name}".`,
          status: presetStatusFor(installationId)
        };
      }
    }),
    folders: Object.freeze({
      list: async (installationId) => {
        const inst = store.installations.find((item) => item.id === installationId);
        if (!inst) return [];
        const base = inst.gameDir || `userData/installations/${inst.id}/.minecraft`;
        const isReady = inst.installStatus === 'ready';
        return [
          { key: 'root', label: 'Directorio raíz (.minecraft)', path: base, exists: true, isDirectory: true, description: 'Carpeta aislada del perfil.' },
          { key: 'mods', label: 'Mods', path: `${base}/mods`, exists: isReady, isDirectory: isReady, description: 'Mods (.jar) del perfil.' },
          { key: 'resourcepacks', label: 'Paquetes de recursos', path: `${base}/resourcepacks`, exists: isReady, isDirectory: isReady, description: 'Texturas y audio.' },
          { key: 'shaderpacks', label: 'Shaders', path: `${base}/shaderpacks`, exists: false, isDirectory: false, reason: 'Todavía no creada por el juego.' },
          { key: 'saves', label: 'Mundos (saves)', path: `${base}/saves`, exists: false, isDirectory: false, reason: 'Se crea al abrir un mundo.' },
          { key: 'config', label: 'Configuración (config)', path: `${base}/config`, exists: isReady, isDirectory: isReady, description: 'Ajustes de mods.' },
          { key: 'logs', label: 'Registros (logs)', path: `${base}/logs`, exists: isReady, isDirectory: isReady, description: 'latest.log del último inicio.' },
          { key: 'screenshots', label: 'Capturas', path: `${base}/screenshots`, exists: false, isDirectory: false, reason: 'Se crea con la primera captura (F2).' }
        ];
      },
      open: async (_installationId, key) => {
        const health = await checkLocalHostHealth();
        if (health.canLaunchJava) {
          if (key === 'resourcepacks' && health.supportsResourcePacks) {
            const resp = await fetch('/api/local/resourcepacks/open-folder', { method: 'POST' });
            return resp.json().catch(() => ({ ok: true }));
          }
          if (key === 'mods') {
            const resp = await fetch('/api/local/mods/open-folder', { method: 'POST' });
            return resp.json().catch(() => ({ ok: true }));
          }
        }
        return {
          ok: false,
          error: tr('bridge.folderOpenWebErr', null, 'Desde la vista previa web no es posible abrir el explorador local de carpetas; usa «Copiar ruta».')
        };
      },
      copy: async (installationId, key) => {
        const list = await window.nexus.folders.list(installationId);
        const found = list.find((item) => item.key === key);
        if (!found) throw new Error('Carpeta no encontrada.');
        if (navigator.clipboard && navigator.clipboard.writeText) {
          await navigator.clipboard.writeText(found.path).catch(() => {});
        }
        return { ok: true, path: found.path };
      }
    }),
    skins: Object.freeze({
      list: listAllSkins,
      pickImport: (model) => readSkinFromPicker(model),
      setModel: async (id, model) => {
        const nextModel = model === 'slim' ? 'slim' : 'classic';
        const localIdx = store.skinsLocal.findIndex((s) => s.id === id);
        if (localIdx >= 0) {
          store.skinsLocal[localIdx].model = nextModel;
        } else {
          store.skinOverrides[id] = { ...(store.skinOverrides[id] || {}), model: nextModel };
        }
        saveStore();
        return { ok: true };
      },
      select: async (id) => {
        store.config.skins.activeId = id;
        saveStore();
        return { ok: true };
      },
      remove: async (id) => {
        if (String(id).startsWith('official:')) {
          throw new Error('Las skins oficiales integradas no se pueden eliminar.');
        }
        store.skinsLocal = store.skinsLocal.filter((s) => s.id !== id);
        if (store.config.skins.activeId === id) {
          store.config.skins.activeId = 'official:steve';
        }
        saveStore();
        return { ok: true };
      }
    }),
    auth: Object.freeze({
      status: async () => ({
        profile: (store.msaAccount && store.msaAccount.uuid && store.msaAccount.name)
          ? {
              id: store.msaAccount.uuid,
              name: store.msaAccount.name,
              uuid: store.msaAccount.uuid,
              xuid: store.msaAccount.xuid || ''
            }
          : null,
        canRestore: Boolean(store.msaAccount && store.msaAccount.refreshToken),
        encryptionAvailable: true,
        storageBackend: 'microsoft-device-code',
        redirectUri: 'https://login.live.com/oauth20_desktop.srf'
      }),
      startDeviceCode: async () => {
        const clientId = (store.config.microsoft && store.config.microsoft.clientId) || '';
        const resp = await fetch('/api/local/auth/microsoft/device-code', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ clientId })
        });
        const ct = resp.headers.get('content-type') || '';
        if (!ct.includes('application/json')) {
          throw new Error(tr('auth.errLegacyHost', null, 'Este host local no incluye autenticación Microsoft; ejecuta la versión más reciente de Pan-Launcher.'));
        }
        const data = await resp.json().catch(() => ({}));
        if (!resp.ok || data.ok === false) {
          throw new Error((data && data.error) || tr('auth.errStartFail', null, 'No se pudo iniciar el inicio de sesión con Microsoft.'));
        }
        return data;
      },
      pollDeviceCode: async (deviceCode) => {
        const clientId = (store.config.microsoft && store.config.microsoft.clientId) || '';
        const resp = await fetch('/api/local/auth/microsoft/poll', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ deviceCode: String(deviceCode || ''), clientId })
        });
        const data = await resp.json().catch(() => ({}));
        if (!resp.ok && data.status !== 'pending' && data.status !== 'slow_down') {
          throw new Error((data && data.error) || tr('auth.errPollFail', null, 'Error comprobando el estado de Microsoft.'));
        }
        const accUuid = data && data.account ? String(data.account.uuid || data.account.id || '').trim() : '';
        if (
          data
          && (data.status === 'authenticated' || data.status === 'complete')
          && data.account
          && accUuid
          && data.account.name
        ) {
          store.msaAccount = {
            uuid: accUuid,
            name: String(data.account.name),
            xuid: String(data.account.xuid || ''),
            accessToken: String(data.account.accessToken || ''),
            refreshToken: String(data.account.refreshToken || ''),
            expiresAt: data.account.expiresAt || null
          };
          store.config.session.mode = 'online';
          saveStore();
        }
        return data;
      },
      signIn: async () => {
        throw new Error(tr('auth.useDeviceModal', null, 'Pulsa Iniciar con Microsoft para obtener el código de verificación.'));
      },
      restore: async () => {
        const refreshToken = store.msaAccount && store.msaAccount.refreshToken ? String(store.msaAccount.refreshToken) : '';
        if (!refreshToken) {
          throw new Error(tr('auth.errNoRefresh', null, 'No hay una sesión de Microsoft guardada para renovar.'));
        }
        const clientId = (store.config.microsoft && store.config.microsoft.clientId) || '';
        const resp = await fetch('/api/local/auth/microsoft/refresh', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ refreshToken, clientId })
        });
        const data = await resp.json().catch(() => ({}));
        const accUuid = data && data.account ? String(data.account.uuid || data.account.id || '').trim() : '';
        if (!resp.ok || !data || data.ok === false || !data.account || !accUuid || !data.account.name) {
          throw new Error((data && data.error) || tr('auth.errRefreshFail', null, 'No se pudo renovar la sesión de Microsoft.'));
        }
        store.msaAccount = {
          uuid: accUuid,
          name: String(data.account.name),
          xuid: String(data.account.xuid || ''),
          accessToken: String(data.account.accessToken || ''),
          refreshToken: String(data.account.refreshToken || refreshToken),
          expiresAt: data.account.expiresAt || null
        };
        store.config.session.mode = 'online';
        saveStore();
        return {
          id: store.msaAccount.uuid,
          name: store.msaAccount.name,
          uuid: store.msaAccount.uuid,
          xuid: store.msaAccount.xuid
        };
      },
      signOut: async () => {
        store.msaAccount = null;
        saveStore();
        return { ok: true };
      }
    }),
    session: Object.freeze({
      status: async () => ({
        mode: store.config.session.mode,
        profile: activeSessionProfile(),
        locals: clone(store.locals),
        activeLocalId: store.config.session.localId,
        onlineAvailable: Boolean(store.msaAccount && store.msaAccount.accessToken)
      }),
      setMode: async (mode) => {
        if (mode !== 'online' && mode !== 'offline') throw new Error('Modo no válido.');
        store.config.session.mode = mode;
        if (mode === 'offline' && !store.config.session.localId && store.locals.length) {
          store.config.session.localId = store.locals[0].id;
        }
        saveStore();
        return { ok: true, mode };
      }
    }),
    players: Object.freeze({
      create: async (name) => {
        const clean = String(name || '').trim();
        if (!/^[A-Za-z0-9_]{1,16}$/.test(clean)) {
          throw new Error('El nombre debe tener entre 1 y 16 letras, números o guion bajo.');
        }
        if (store.locals.some((p) => p.name.toLowerCase() === clean.toLowerCase())) {
          throw new Error(`Ya existe un perfil llamado "${clean}".`);
        }
        const player = { id: deterministicUuid(clean), name: clean, createdAt: new Date().toISOString() };
        store.locals.push(player);
        store.config.session.localId = player.id;
        saveStore();
        return clone(player);
      },
      update: async (id, name) => {
        const clean = String(name || '').trim();
        if (!/^[A-Za-z0-9_]{1,16}$/.test(clean)) {
          throw new Error('Nombre no válido.');
        }
        const target = store.locals.find((p) => p.id === id);
        if (!target) throw new Error('Perfil no encontrado.');
        target.name = clean;
        saveStore();
        return clone(target);
      },
      remove: async (id) => {
        store.locals = store.locals.filter((p) => p.id !== id);
        if (store.config.session.localId === id) {
          store.config.session.localId = store.locals[0] ? store.locals[0].id : null;
        }
        saveStore();
        return { ok: true };
      },
      select: async (id) => {
        if (!store.locals.some((p) => p.id === id)) throw new Error('Perfil no encontrado.');
        store.config.session.localId = id;
        saveStore();
        return { ok: true };
      }
    }),
    loaders: Object.freeze({
      status: async () => ({
        active: activeLoaderJob,
        installed: clone(store.loadersInstalled),
        lastResult: store.lastLoaderResult
      }),
      versions: async (loader, gameVersion, options) => {
        const force = Boolean(options && options.force);
        const cleanLoader = String(loader || 'fabric').trim().toLowerCase();
        const gv = parseCompositeVersionId(gameVersion).mcVersion || '1.21.4';
        let localRes = null;
        try {
          localRes = await apiFetchJson(
            `/api/pan/loaders/${encodeURIComponent(cleanLoader)}/${encodeURIComponent(gv)}${force ? '?force=true' : ''}`
          );
          if (localRes && Array.isArray(localRes.items)) {
            const sorted = sortLoaderItemsStableFirst(cleanLoader, localRes.items, gv);
            if (sorted.length > 0 || localRes.stale === false) {
              return {
                ...localRes,
                loader: cleanLoader,
                gameVersion: gv,
                supported: localRes.supported !== undefined ? Boolean(localRes.supported) : sorted.length > 0,
                items: sorted
              };
            }
          }
        } catch {
          // Fall back to direct official metadata
        }
        const direct = await fetchOfficialLoaderCatalog(cleanLoader, gv);
        if (direct && (direct.items.length > 0 || !direct.stale || !localRes)) {
          return direct;
        }
        return localRes || {
          items: [],
          loader: cleanLoader,
          gameVersion: gv,
          supported: false,
          stale: true,
          warning: tr('install.catalogConnErr', { loader: cleanLoader }, `No se pudo consultar el catálogo oficial de ${cleanLoader}.`),
          source: 'cache'
        };
      },
      install: async (request) => {
        const loader = String((request && request.loader) || '');
        const gameVersion = String((request && request.gameVersion) || '');
        const loaderVersion = String((request && request.loaderVersion) || '');
        if (!loader || !gameVersion || !loaderVersion) {
          throw new Error('Faltan parámetros del cargador.');
        }
        if (activeLoaderJob) throw new Error('Ya hay una instalación de loader en curso.');
        const profileId = `${loader}-${loaderVersion}-${gameVersion}`;
        activeLoaderCancelled = false;
        activeLoaderJob = { versionId: profileId, phase: 'metadata' };
        runPhasedJob({
          isCancelled: () => activeLoaderCancelled,
          phases: [
            {
              versionId: profileId,
              phase: 'metadata',
              phaseLabel: `Consultando ${loader}`,
              file: `${profileId}.json`,
              downloaded: 250000,
              total: 4200000,
              percent: 25,
              filesDone: 2,
              filesTotal: 14,
              message: `Verificando metadatos de ${loader} ${loaderVersion}…`
            },
            {
              versionId: profileId,
              phase: 'libraries',
              phaseLabel: 'Descargando librerías del cargador',
              file: `${loader}-loader-${loaderVersion}.jar`,
              downloaded: 3100000,
              total: 4200000,
              percent: 76,
              filesDone: 10,
              filesTotal: 14,
              message: `Comprobando SHA1 de dependencias…`
            }
          ],
          onTick: (p) => {
            activeLoaderJob = { versionId: profileId, phase: p.phase };
            emit(listeners.loaderProgress, p);
          },
          onCancelled: () => {
            activeLoaderJob = null;
            store.lastLoaderResult = { versionId: profileId, ok: false, cancelled: true };
            saveStore();
            emit(listeners.loaderProgress, {
              versionId: profileId,
              phase: 'cancelled',
              phaseLabel: 'Instalación cancelada',
              file: '',
              downloaded: 0,
              total: 0,
              percent: 0,
              filesDone: 0,
              filesTotal: 0,
              message: 'Instalación cancelada.'
            });
          },
          onDone: () => {
            activeLoaderJob = null;
            if (!store.loadersInstalled.some((x) => x.id === profileId)) {
              store.loadersInstalled.unshift({ id: profileId, loader, gameVersion, loaderVersion });
            }
            if (!store.installed.includes(profileId)) store.installed.push(profileId);
            store.lastLoaderResult = { versionId: profileId, ok: true };
            saveStore();
            emit(listeners.loaderProgress, {
              versionId: profileId,
              phase: 'done',
              phaseLabel: 'Perfil instalado y verificado',
              file: '',
              downloaded: 4200000,
              total: 4200000,
              percent: 100,
              filesDone: 14,
              filesTotal: 14,
              message: 'Perfil listo para lanzar.'
            });
          }
        });
        return { versionId: profileId, started: true };
      },
      cancel: async () => {
        if (!activeLoaderJob) return { ok: false };
        activeLoaderCancelled = true;
        return { ok: true };
      },
      onProgress: (listener) => subscribe(listeners.loaderProgress, listener)
    }),
      launch: Object.freeze({
      preflight: async () => {
        const activeInst = store.installations.find((item) => item.id === store.config.launch.activeInstallationId) || null;
        const versionId = activeInst ? activeInst.versionId : store.config.launch.versionId;
        const parsedVer = parseCompositeVersionId(versionId);
        const installed = activeInst
          ? activeInst.installStatus === 'ready'
          : (store.installed.includes(versionId) || (parsedVer.isComposite && store.installed.includes(parsedVer.mcVersion)));
        const profile = activeSessionProfile();
        const mode = store.config.session.mode;
        const authenticated = Boolean(profile);
        const reasons = [];

        if (!installed) {
          reasons.push({
            code: 'not-installed',
            message: activeInst
              ? tr('bridge.reqNotInstalledInst', { name: activeInst.name, status: activeInst.installStatus }, `La instalación "${activeInst.name}" aún no está instalada (estado: ${activeInst.installStatus}).`)
              : tr('bridge.reqNotInstalledVer', { ver: parsedVer.mcVersion || versionId }, `Instala la versión ${parsedVer.mcVersion || versionId} desde Versiones antes de jugar.`)
          });
        }
        if (!authenticated) {
          reasons.push({
            code: 'auth',
            message: mode === 'offline'
              ? tr('bridge.reqAuthOffline', null, 'Crea o selecciona un perfil local en Jugadores para poder iniciar.')
              : tr('bridge.reqAuthOnline', null, 'Inicia sesión con Microsoft en Cuentas o activa el Modo Offline en Jugadores.')
          });
        }
        const ramMb = activeInst ? activeInst.ramMb : store.config.launch.ramMb;
        const minRamMb = activeInst ? activeInst.minRamMb : store.config.launch.minRamMb;
        if (!(minRamMb > 0 && ramMb >= 1024 && minRamMb < ramMb)) {
          reasons.push({ code: 'ram', message: tr('bridge.reqRamInvalid', null, 'La memoria inicial debe ser menor que la RAM máxima configurada.') });
        }

        return {
          ready: reasons.length === 0,
          versionId,
          installationId: activeInst ? activeInst.id : null,
          installationName: activeInst ? activeInst.name : null,
          gameDir: activeInst ? activeInst.gameDir : '.minecraft',
          reasons,
          warnings: [],
          installed,
          authenticated,
          mode,
          profile
        };
      },
      java: async (versionId) => {
        const targetVer = versionId || store.config.launch.versionId;
        const health = await checkLocalHostHealth();
        if (health && health.canLaunchJava) {
          try {
            const remote = await apiFetchJson(`/api/local/java?mcVersion=${encodeURIComponent(String(targetVer || '1.21.4'))}`);
            if (remote && remote.ok !== false) {
              return {
                requiredMajor: Number(remote.requiredMajor) || requiredJavaFor(targetVer),
                installations: Array.isArray(remote.installations) ? remote.installations : [],
                selected: remote.selected || null,
                error: remote.error || null
              };
            }
          } catch {
            // Fall through to local status fallback
          }
        }
        return resolveJavaStatus(targetVer);
      },
      installJava: async (majorOrVer) => {
        const health = await checkLocalHostHealth(true);
        if (!health || !health.canLaunchJava) {
          throw new Error(tr('bridge.javaInstallDesktopOnly', null, 'La auto-instalación de Java requiere abrir Pan-Launcher en PC (Windows, Linux o macOS).'));
        }
        const opts = (majorOrVer && typeof majorOrVer === 'object') ? majorOrVer : {};
        const mcVersion = String(opts.mcVersion || (typeof majorOrVer === 'string' && majorOrVer.includes('.') ? majorOrVer : '') || store.config.launch.versionId || '1.21.4');
        const major = Number(opts.major || (typeof majorOrVer === 'number' ? majorOrVer : requiredJavaFor(mcVersion))) || 21;
        const resp = await fetch('/api/local/java/install', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ major, mcVersion })
        });
        const data = await resp.json().catch(() => ({}));
        if (!resp.ok || data.ok === false) {
          throw new Error((data && data.error) || tr('msg.javaInstallFail', { major }, `No se pudo auto-instalar Java ${major}.`));
        }
        return data;
      },
      start: async () => {
        const preflight = await window.nexus.launch.preflight();
        if (!preflight.ready) {
          throw new Error((preflight.reasons[0] && preflight.reasons[0].message) || tr('msg.reqsMissing', null, 'Faltan requisitos para iniciar.'));
        }

        const health = await checkLocalHostHealth();
        if (!health.canLaunchJava) {
          if (
            typeof window !== 'undefined' &&
            window.PanAndroidApp &&
            typeof window.PanAndroidApp.openEngineApp === 'function' &&
            window.PanAndroidApp.openEngineApp()
          ) {
            launchState.versionId = preflight.versionId;
            launchState.status = 'running';
            launchState.active = { versionId: preflight.versionId };
            launchState.error = null;
            addLaunchLine('info', `[Pan] Lanzando motor Android compatible para ${preflight.versionId}...`);
            emit(listeners.launchStatus, clone(launchState));
            return { ok: true, engineOpened: true, versionId: preflight.versionId };
          }
          const isMobile = typeof window !== 'undefined' && window.Nexus && window.Nexus.pwa
            && typeof window.Nexus.pwa.isMobileOrAndroid === 'function'
            && window.Nexus.pwa.isMobileOrAndroid();
          launchState.versionId = preflight.versionId;
          launchState.status = 'error';
          launchState.active = null;
          launchState.error = isMobile
            ? tr('bridge.androidLaunchNeedsPack', null, 'En Android Minecraft Java corre dentro de Zalith Launcher, PojavLauncher o MojoLauncher. Pulsa «Exportar Pack Android (.zip)» para llevar tus mods, resource packs y ajustes FPS al móvil.')
            : tr('bridge.webLaunchNeedsApp', null, 'Para abrir Minecraft Java real descarga e inicia Pan-Launcher (.exe/.zip en Windows o .sh en Linux) desde Ajustes.');
          addLaunchLine('info', `[Pan] Preflight OK: ${preflight.versionId} (${preflight.mode === 'offline' ? 'Offline' : 'Online'} · ${preflight.profile.name})`);
          addLaunchLine('stderr', isMobile
            ? '[Pan] Android mode: export your Android Pack (.zip) to Zalith Launcher, PojavLauncher or MojoLauncher.'
            : '[Pan] Web preview mode: download the desktop app in Settings to start local Java.');
          emit(listeners.launchStatus, clone(launchState));
          throw new Error(launchState.error);
        }

        const LOADER_CAPS = { vanilla: 'Vanilla', fabric: 'Fabric', forge: 'Forge', neoforge: 'NeoForge', quilt: 'Quilt' };
        const activeInst = store.installations.find((item) => item.id === store.config.launch.activeInstallationId) || null;
        let mcVersion = activeInst ? activeInst.gameVersion : (preflight.versionId || '1.21.4');
        let rawLoader = activeInst ? activeInst.loader : ((store.config.launch && store.config.launch.loader) || 'vanilla');
        let loaderVersion = activeInst ? (activeInst.loaderVersion || null) : ((store.config.launch && store.config.launch.loaderVersion) || null);
        if (!activeInst && typeof mcVersion === 'string') {
          const parsedLaunch = parseCompositeVersionId(mcVersion);
          if (parsedLaunch.isComposite) {
            rawLoader = parsedLaunch.loader;
            loaderVersion = parsedLaunch.loaderVersion;
            mcVersion = parsedLaunch.mcVersion;
          }
        }
        const loader = LOADER_CAPS[String(rawLoader || 'vanilla').toLowerCase()] || 'Vanilla';
        if (loader === 'Fabric' && loaderVersion && requiredJavaFor(mcVersion) >= 25 && !isFabricLoaderAtLeast(loaderVersion, [0, 19, 5])) {
          loaderVersion = null;
        }
        const ramMb = activeInst ? activeInst.ramMb : (store.config.launch.ramMb || 4096);
        const perfEval = window.Nexus && window.Nexus.perfEngine
          ? window.Nexus.perfEngine.evaluateFromConfig(store.config)
          : null;
        const perfCfg = store.config.performance || {};
        const enabledModIds = loader === 'Vanilla'
          ? []
          : (perfEval
              ? perfEval.mods.filter((m) => m.enabled && m.id !== 'optifine').map((m) => m.id)
              : (Array.isArray(perfCfg.modIds) ? perfCfg.modIds : []));

        const closeBehavior = (store.config.general && store.config.general.closeBehavior) || 'quit';
        const customModFiles = loader === 'Vanilla'
          ? []
          : (store.customMods || [])
              .filter((m) => m && m.enabled && m.filename)
              .map((m) => String(m.filename));
        const rpackInspector = window.Nexus && window.Nexus.resourcePackInspector;
        const enabledPacksTop = (store.resourcePacks || []).filter((p) => p && p.enabled && p.filename);
        // Minecraft applies resourcePacks bottom-to-top (last entry overrides earlier entries)
        const enabledResourcePacks = [...enabledPacksTop].reverse().map((p) => String(p.filename));
        const isLegacyPacks = rpackInspector && typeof rpackInspector.isLegacyResourcePackMcVersion === 'function'
          ? rpackInspector.isLegacyResourcePackMcVersion(mcVersion)
          : false;
        const incompatibleResourcePacks = isLegacyPacks
          ? []
          : enabledPacksTop
              .filter((p) => {
                if (!rpackInspector || typeof rpackInspector.evaluateResourcePackCompatibility !== 'function') return true;
                const compat = rpackInspector.evaluateResourcePackCompatibility(p, mcVersion);
                return compat.status !== 'compatible';
              })
              .reverse()
              .map((p) => String(p.filename));
        const baseOptionsTxt = perfEval ? perfEval.optionsTxt : '';
        const mergedOptionsTxt = rpackInspector && typeof rpackInspector.applyResourcePacksToOptionsTxt === 'function'
          ? rpackInspector.applyResourcePacksToOptionsTxt(baseOptionsTxt, enabledResourcePacks, mcVersion, incompatibleResourcePacks)
          : baseOptionsTxt;
        const resolvedJavaPath = (activeInst && activeInst.javaPath) || store.config.launch.javaPath || '';
        const optionsApplyMode = store.optionsPendingApply ? 'apply' : 'init';

        const payload = {
          profileId: (activeInst && activeInst.id) || (perfEval && perfEval.presetId) || 'default',
          profileName: (activeInst && activeInst.name) || (perfEval && perfEval.presetName) || 'Pan-Launcher',
          mcVersion,
          loader,
          loaderVersion,
          closeBehavior,
          ramGb: Math.max(1, Number((ramMb / 1024).toFixed(2))),
          gc: (perfEval && perfEval.jvm && perfEval.jvm.gc) || perfCfg.gc || 'ZGC',
          alwaysPreTouch: perfCfg.alwaysPreTouch !== undefined ? Boolean(perfCfg.alwaysPreTouch) : false,
          stringDeduplication: Boolean(perfCfg.stringDeduplication),
          parallelThreads: Number(perfCfg.parallelThreads) || 4,
          customJavaPath: resolvedJavaPath,
          javaPath: resolvedJavaPath,
          username: preflight.profile.name,
          uuid: preflight.profile.id,
          accessToken: (preflight.mode === 'online' && store.msaAccount && store.msaAccount.accessToken) ? String(store.msaAccount.accessToken) : '',
          xuid: (preflight.mode === 'online' && store.msaAccount && store.msaAccount.xuid) ? String(store.msaAccount.xuid) : '',
          accountType: preflight.mode === 'offline' ? 'offline' : 'msa',
          enabledModIds,
          customModFiles,
          enabledResourcePacks,
          incompatibleResourcePacks,
          optionsTxt: mergedOptionsTxt,
          optionsApplyMode,
          panClientConfig: perfEval && perfEval.panClient ? perfEval.panClient : null,
          panClientJson: perfEval && perfEval.panClientJson ? perfEval.panClientJson : ''
        };

        const launchResp = await fetch('/api/local/launch', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload)
        });
        const launchResData = await launchResp.json().catch(() => ({}));
        if (!launchResp.ok || !launchResData.ok) {
          throw new Error(launchResData.error || 'El motor local rechazó el inicio de Minecraft.');
        }

        if (store.optionsPendingApply) {
          store.optionsPendingApply = false;
          saveStore();
        }

        const reqJavaMajor = requiredJavaFor(mcVersion);
        launchState.versionId = preflight.versionId;
        launchState.status = 'preparing';
        launchState.error = null;
        launchState.active = {
          versionId: preflight.versionId,
          mode: preflight.mode,
          ramMb,
          javaMajor: reqJavaMajor,
          pid: null
        };
        emit(listeners.launchStatus, clone(launchState));

        let hideTriggered = false;
        let minimizeTriggered = false;
        let pollActive = true;
        const scheduleNextPoll = (delayMs) => {
          if (!pollActive) return;
          window.setTimeout(pollOnce, delayMs);
        };
        const pollOnce = async () => {
          if (!pollActive) return;
          let nextDelay = 750;
          try {
            const stResp = await fetch('/api/local/status', { cache: 'no-store' });
            if (stResp.ok) {
              const st = await stResp.json();
              if (Array.isArray(st.logs)) {
                launchState.lines = st.logs.slice(-40).map((text) => ({ level: 'info', text, at: new Date().toISOString() }));
              }
              if (st.state === 'error') {
                pollActive = false;
                launchState.status = 'error';
                launchState.active = null;
                launchState.error = st.error || st.step || 'Error al iniciar Minecraft Java.';
                emit(listeners.launchStatus, clone(launchState));
                return;
              }
              if (st.state === 'finished') {
                pollActive = false;
                launchState.status = 'idle';
                launchState.active = null;
                launchState.error = null;
                emit(listeners.launchStatus, clone(launchState));
                return;
              }
              if (st.state === 'running') {
                launchState.status = 'playing';
                launchState.active = {
                  versionId: preflight.versionId,
                  mode: preflight.mode,
                  ramMb,
                  javaMajor: reqJavaMajor,
                  pid: st.pid || null
                };
                emit(listeners.launchStatus, clone(launchState));
                if (!hideTriggered && closeBehavior === 'quit') {
                  hideTriggered = true;
                  pollActive = false;
                  window.setTimeout(async () => {
                    try {
                      await fetch('/api/local/hide-ui', { method: 'POST' });
                    } catch {
                      /* ignore */
                    }
                    try { window.close(); } catch { /* ignore */ }
                  }, 900);
                  return;
                }
                if (!minimizeTriggered && closeBehavior === 'minimize') {
                  minimizeTriggered = true;
                  fetch('/api/local/minimize-ui', { method: 'POST' }).catch(() => {});
                }
                nextDelay = 2500;
              } else {
                launchState.status = st.state === 'launching' ? 'starting' : 'preparing';
                emit(listeners.launchStatus, clone(launchState));
              }
            }
          } catch {
            nextDelay = 1500;
          }
          scheduleNextPoll(nextDelay);
        };
        scheduleNextPoll(750);

        return clone(launchState);
      },
      stop: async () => {
        try {
          await fetch('/api/local/stop', { method: 'POST' });
        } catch {
          // Ignore network stop errors in web preview
        }
        launchState.active = null;
        launchState.status = 'idle';
        emit(listeners.launchStatus, clone(launchState));
        return clone(launchState);
      },
      status: async () => clone(launchState),
      onStatus: (listener) => subscribe(listeners.launchStatus, listener),
      onConsole: (listener) => subscribe(listeners.launchConsole, listener),
      clearConsole: async () => {
        launchState.lines = [];
        emit(listeners.launchConsole, { cleared: true });
        return { ok: true };
      }
    }),
    performance: Object.freeze({
      evaluate: async (payload) => {
        try {
          const resp = await fetch('/api/pan/performance-eval', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload || {})
          });
          const ct = resp.headers.get('content-type') || '';
          if (resp.ok && ct.includes('application/json')) {
            return resp.json();
          }
        } catch {
          // Local host fallback
        }
        if (window.Nexus && window.Nexus.perfEngine) {
          return window.Nexus.perfEngine.evaluateFromConfig(store.config);
        }
        throw new Error('Motor de rendimiento no disponible.');
      },
      markOptionsPendingApply: (pending) => {
        store.optionsPendingApply = pending !== false;
        saveStore();
        return { pending: store.optionsPendingApply };
      },
      isOptionsPendingApply: () => Boolean(store.optionsPendingApply),
      exportMrpack: async (payload) => {
        const resp = await fetch('/api/mc/export-mrpack', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload || {})
        });
        if (!resp.ok) {
          throw new Error(`No se pudo generar el modpack .mrpack (HTTP ${resp.status}).`);
        }
        return resp.blob();
      }
    }),
    mods: Object.freeze({
      list: async () => {
        const health = await checkLocalHostHealth();
        if (health.canLaunchJava) {
          try {
            const resp = await apiFetchJson('/api/local/mods');
            const diskFiles = Array.isArray(resp.files) ? resp.files : [];
            const diskMap = new Map(diskFiles.map((f) => [String(f.filename), Number(f.size) || 0]));
            let changed = false;

            const filtered = store.customMods.filter((m) => {
              const keep = diskMap.has(String(m.filename));
              if (!keep) changed = true;
              return keep;
            });
            store.customMods = filtered;

            const knownNames = new Set(store.customMods.map((m) => String(m.filename)));
            const inspector = window.Nexus && window.Nexus.modInspector;
            for (const f of diskFiles) {
              const fname = String(f.filename || '');
              if (!fname || knownNames.has(fname)) continue;
              let meta = {
                modId: fname.replace(/\.jar$/i, '').toLowerCase(),
                name: fname.replace(/\.jar$/i, ''),
                version: '—',
                description: '',
                loaders: [],
                mcVersionSpec: null,
                source: 'filename'
              };
              try {
                const fileResp = await fetch(`/api/local/mods/file?filename=${encodeURIComponent(fname)}`, { cache: 'no-store' });
                if (fileResp.ok && inspector) {
                  const buf = await fileResp.arrayBuffer();
                  meta = await inspector.inspectJarBuffer(buf, fname);
                }
              } catch {
                if (inspector) meta = inspector.extractModMetadataFromEntries({ filename: fname });
              }
              store.customMods.unshift({
                id: randomId('mod'),
                filename: fname,
                modId: meta.modId,
                name: meta.name,
                version: meta.version,
                description: meta.description,
                loaders: meta.loaders,
                mcVersionSpec: meta.mcVersionSpec,
                source: meta.source,
                size: Number(f.size) || 0,
                enabled: true,
                addedAt: new Date().toISOString()
              });
              changed = true;
            }
            if (changed) saveStore();
          } catch {
            // Keep locally known metadata if host query failed transiently
          }
        }
        return clone(store.customMods);
      },
      addFiles: async (fileList) => {
        const files = Array.from(fileList || []);
        const inspector = window.Nexus && window.Nexus.modInspector;
        const health = await checkLocalHostHealth();
        let added = 0;
        let skipped = 0;
        const errors = [];

        for (const file of files) {
          const rawName = String((file && file.name) || '');
          if (!rawName.toLowerCase().endsWith('.jar')) {
            skipped += 1;
            errors.push(`"${rawName || 'archivo'}" no es un archivo .jar válido.`);
            continue;
          }
          if (file.size > 64 * 1024 * 1024) {
            skipped += 1;
            errors.push(`"${rawName}" supera el límite de 64 MB.`);
            continue;
          }
          const filename = inspector ? inspector.sanitizeJarFilename(rawName) : rawName.replace(/[^A-Za-z0-9._+-]/g, '_');
          const buf = await file.arrayBuffer();
          const meta = inspector
            ? await inspector.inspectJarBuffer(buf, filename)
            : {
                modId: filename.replace(/\.jar$/i, '').toLowerCase(),
                name: filename.replace(/\.jar$/i, ''),
                version: '—',
                description: '',
                loaders: [],
                mcVersionSpec: null,
                source: 'filename'
              };

          let savedFilename = filename;
          if (health.canLaunchJava) {
            const upResp = await fetch(`/api/local/mods/upload?filename=${encodeURIComponent(filename)}`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/octet-stream' },
              body: buf
            });
            const upJson = await upResp.json().catch(() => ({}));
            if (!upResp.ok || !upJson.ok) {
              throw new Error(upJson.error || `No se pudo guardar ${filename} en la carpeta local.`);
            }
            if (upJson.filename) savedFilename = String(upJson.filename);
          }

          const existingIdx = store.customMods.findIndex((m) => m.filename === savedFilename);
          const id = existingIdx >= 0 ? store.customMods[existingIdx].id : randomId('mod');
          await modStorePut(id, buf);
          const entry = {
            id,
            filename: savedFilename,
            modId: meta.modId,
            name: meta.name,
            version: meta.version,
            description: meta.description,
            loaders: meta.loaders,
            mcVersionSpec: meta.mcVersionSpec,
            source: meta.source,
            size: file.size || buf.byteLength,
            enabled: true,
            addedAt: new Date().toISOString()
          };
          if (existingIdx >= 0) {
            store.customMods.splice(existingIdx, 1);
          }
          store.customMods.unshift(entry);
          added += 1;
        }
        saveStore();
        return { added, skipped, errors, items: clone(store.customMods) };
      },
      toggle: async (id, enabled) => {
        const target = store.customMods.find((m) => m.id === id);
        if (!target) throw new Error('Mod no encontrado.');
        target.enabled = Boolean(enabled);
        saveStore();
        return clone(store.customMods);
      },
      remove: async (id) => {
        const idx = store.customMods.findIndex((m) => m.id === id);
        if (idx < 0) return clone(store.customMods);
        const [removed] = store.customMods.splice(idx, 1);
        saveStore();
        await modStoreDelete(id);
        const health = await checkLocalHostHealth();
        if (health.canLaunchJava && removed && removed.filename) {
          try {
            await fetch('/api/local/mods/delete', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ filename: removed.filename })
            });
          } catch {
            // Ignore unlink error
          }
        }
        return clone(store.customMods);
      },
      disableIncompatible: async (mcVersion, loader) => {
        const inspector = window.Nexus && window.Nexus.modInspector;
        let disabledCount = 0;
        if (inspector) {
          for (const mod of store.customMods) {
            if (!mod || !mod.enabled) continue;
            const res = inspector.evaluateCustomModCompatibility(mod, mcVersion, loader);
            if (!res.compatible) {
              mod.enabled = false;
              disabledCount += 1;
            }
          }
          if (disabledCount > 0) saveStore();
        }
        return { disabledCount, items: clone(store.customMods) };
      },
      openFolder: async () => {
        const health = await checkLocalHostHealth();
        if (!health.canLaunchJava) {
          return {
            ok: false,
            error: tr('bridge.modsOpenWebErr', null, 'En la vista previa web no existe carpeta local; arrastra tus .jar directamente a esta pantalla.')
          };
        }
        const resp = await fetch('/api/local/mods/open-folder', { method: 'POST' });
        return resp.json().catch(() => ({ ok: true }));
      }
    }),
    resourcePacks: Object.freeze({
      folderStatus: async () => {
        const handle = await rpackDirHandleGet();
        const supported = typeof window !== 'undefined' && typeof window.showDirectoryPicker === 'function';
        let granted = false;
        if (handle) {
          granted = await ensureDirHandlePermission(handle, false);
        }
        return {
          supported,
          linked: Boolean(handle),
          granted,
          folderName: handle && handle.name ? String(handle.name) : ''
        };
      },
      linkFolder: async () => {
        if (typeof window === 'undefined' || typeof window.showDirectoryPicker !== 'function') {
          return {
            ok: false,
            unsupported: true,
            error: tr('rpack.err.pickerUnsupported', null, 'Tu navegador no permite vincular carpetas locales directamente. Usa Pan-Launcher-Windows.zip (Instalar-Guiado.cmd) para sincronizarlo en Windows.')
          };
        }
        let handle = null;
        try {
          handle = await window.showDirectoryPicker({ id: 'pan-resourcepacks', mode: 'readwrite' });
        } catch (err) {
          if (err && err.name === 'AbortError') {
            return { ok: false, cancelled: true };
          }
          if (err && err.name === 'SecurityError') {
            return {
              ok: false,
              blocked: true,
              error: tr('rpack.err.pickerIframeBlocked', null, 'Por seguridad del iframe no se puede abrir el selector de carpetas aquí. Abre la web en una pestaña directa o usa Pan-Launcher-Windows.zip (Instalar-Guiado.cmd).')
            };
          }
          return { ok: false, error: (err && err.message) || tr('msg.folderOpenFail', null, 'No se pudo vincular la carpeta.') };
        }
        const okPerm = await ensureDirHandlePermission(handle, true);
        if (!okPerm) {
          return {
            ok: false,
            error: tr('rpack.err.pickerDenied', null, 'Permiso de escritura denegado sobre la carpeta seleccionada.')
          };
        }
        await rpackDirHandlePut(handle);
        let syncedCount = 0;
        for (const pack of store.resourcePacks) {
          if (!pack || !pack.id || !pack.filename) continue;
          const buf = await rpackStoreGet(pack.id);
          if (buf && buf.byteLength >= 4) {
            try {
              await writeRpackToDirHandle(handle, pack.filename, buf);
              syncedCount += 1;
            } catch {
              // Skip unreadable handle entry
            }
          }
        }
        return {
          ok: true,
          folderName: handle && handle.name ? String(handle.name) : 'resourcepacks',
          syncedCount
        };
      },
      unlinkFolder: async () => {
        await rpackDirHandleDelete();
        return { ok: true };
      },
      list: async () => {
        const health = await checkLocalHostHealth();
        if (health.canLaunchJava && health.supportsResourcePacks) {
          try {
            const resp = await apiFetchJson('/api/local/resourcepacks');
            if (localHostHealthCache) {
              localHostHealthCache.resourcePacksDir = String(resp.dir || '');
              localHostHealthCache.resourcePacksMcDir = String(resp.mcDir || '');
            }
            const diskFiles = Array.isArray(resp.files) ? resp.files : [];
            const diskMap = new Map(diskFiles.map((f) => [String(f.filename), Number(f.size) || 0]));
            const inspector = window.Nexus && window.Nexus.resourcePackInspector;
            let changed = false;

            const kept = [];
            for (const p of store.resourcePacks) {
              if (!p || !p.filename) {
                changed = true;
                continue;
              }
              if (diskMap.has(String(p.filename))) {
                kept.push(p);
                continue;
              }
              // Try restoring from IndexedDB if missing on disk
              const cachedBuf = p.id ? await rpackStoreGet(p.id) : null;
              if (cachedBuf && cachedBuf.byteLength >= 4) {
                try {
                  const norm = inspector && typeof inspector.normalizeResourcePackBuffer === 'function'
                    ? inspector.normalizeResourcePackBuffer(cachedBuf)
                    : { buffer: cachedBuf, normalized: false };
                  const upResp = await fetch(`/api/local/resourcepacks/upload?filename=${encodeURIComponent(p.filename)}`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/octet-stream' },
                    body: norm.buffer
                  });
                  const upJson = await upResp.json().catch(() => ({}));
                  if (upResp.ok && upJson.ok) {
                    if (upJson.filename && upJson.filename !== p.filename) {
                      p.filename = String(upJson.filename);
                    }
                    p.size = norm.buffer.byteLength;
                    diskMap.set(p.filename, p.size);
                    kept.push(p);
                    changed = true;
                    continue;
                  }
                } catch {
                  // Ignore upload retry error
                }
              }
              changed = true;
            }
            store.resourcePacks = kept;

            const knownNames = new Set(store.resourcePacks.map((p) => String(p.filename)));
            for (const f of diskFiles) {
              const fname = String(f.filename || '');
              if (!fname || knownNames.has(fname)) continue;
              let meta = {
                name: fname.replace(/\.zip$/i, ''),
                description: '',
                packFormat: null,
                minFormat: null,
                maxFormat: null,
                mcVersionRangeLabel: '—',
                hasMcmeta: false,
                iconDataUrl: '',
                normalized: false,
                isShaderPack: false
              };
              let finalSize = Number(f.size) || 0;
              try {
                const fileResp = await fetch(`/api/local/resourcepacks/file?filename=${encodeURIComponent(fname)}`, { cache: 'no-store' });
                if (fileResp.ok && inspector) {
                  let buf = await fileResp.arrayBuffer();
                  let didNormalize = false;
                  if (typeof inspector.normalizeResourcePackBuffer === 'function') {
                    const norm = inspector.normalizeResourcePackBuffer(buf);
                    if (norm && norm.normalized) {
                      buf = norm.buffer;
                      didNormalize = true;
                      const upResp = await fetch(`/api/local/resourcepacks/upload?filename=${encodeURIComponent(fname)}`, {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/octet-stream' },
                        body: buf
                      }).catch(() => null);
                      if (upResp && upResp.ok) {
                        finalSize = buf.byteLength;
                      }
                    }
                  }
                  meta = await inspector.inspectResourcePackBuffer(buf, fname, { normalized: didNormalize });
                  const newId = randomId('rpack');
                  await rpackStorePut(newId, buf);
                  store.resourcePacks.unshift({
                    id: newId,
                    filename: fname,
                    name: meta.name || fname.replace(/\.zip$/i, ''),
                    description: meta.description || '',
                    packFormat: meta.packFormat !== undefined ? meta.packFormat : null,
                    minFormat: meta.minFormat !== undefined ? meta.minFormat : (meta.packFormat !== undefined ? meta.packFormat : null),
                    maxFormat: meta.maxFormat !== undefined ? meta.maxFormat : (meta.packFormat !== undefined ? meta.packFormat : null),
                    mcVersionRangeLabel: meta.mcVersionRangeLabel || '—',
                    hasMcmeta: Boolean(meta.hasMcmeta),
                    iconDataUrl: meta.iconDataUrl || '',
                    normalized: Boolean(meta.normalized),
                    isShaderPack: Boolean(meta.isShaderPack),
                    size: finalSize,
                    enabled: true,
                    addedAt: new Date().toISOString()
                  });
                  changed = true;
                  continue;
                }
              } catch {
                // fallback to filename metadata
              }
              store.resourcePacks.unshift({
                id: randomId('rpack'),
                filename: fname,
                name: meta.name || fname.replace(/\.zip$/i, ''),
                description: meta.description || '',
                packFormat: null,
                minFormat: null,
                maxFormat: null,
                mcVersionRangeLabel: '—',
                hasMcmeta: false,
                iconDataUrl: '',
                normalized: false,
                isShaderPack: false,
                size: finalSize,
                enabled: true,
                addedAt: new Date().toISOString()
              });
              changed = true;
            }
            if (changed) saveStore();
          } catch {
            // Keep cached metadata if local host query failed transiently
          }
        }
        return clone(store.resourcePacks);
      },
      addFiles: async (fileList) => {
        const files = Array.from(fileList || []);
        const inspector = window.Nexus && window.Nexus.resourcePackInspector;
        const health = await checkLocalHostHealth();
        let added = 0;
        let skipped = 0;
        let normalizedCount = 0;
        let diskSavedCount = 0;
        let savedDir = health.resourcePacksDir || '';
        let savedMcDir = health.resourcePacksMcDir || '';
        let legacyHostSyncRequired = Boolean(health.canLaunchJava && !health.supportsResourcePacks);
        let linkedHandle = null;
        let linkedFolderName = '';
        if (!health.canLaunchJava || legacyHostSyncRequired) {
          const candidateHandle = await rpackDirHandleGet();
          if (candidateHandle && await ensureDirHandlePermission(candidateHandle, true)) {
            linkedHandle = candidateHandle;
            linkedFolderName = candidateHandle.name ? String(candidateHandle.name) : 'resourcepacks';
          }
        }
        const errors = [];

        for (const file of files) {
          const rawName = String((file && file.name) || '');
          if (!rawName.toLowerCase().endsWith('.zip')) {
            skipped += 1;
            errors.push(tr('rpack.err.notZip', { name: rawName || 'file' }, `"${rawName || 'archivo'}" no es un archivo .zip válido.`));
            continue;
          }
          if (file.size > 64 * 1024 * 1024) {
            skipped += 1;
            errors.push(tr('rpack.err.tooLarge', { name: rawName }, `"${rawName}" supera el límite de 64 MB.`));
            continue;
          }
          const rawBuf = await file.arrayBuffer();
          const bytes = new Uint8Array(rawBuf);
          if (bytes.length < 4 || bytes[0] !== 0x50 || bytes[1] !== 0x4b) {
            skipped += 1;
            errors.push(tr('rpack.err.invalidZip', { name: rawName }, `"${rawName}" no tiene una cabecera ZIP válida.`));
            continue;
          }

          let finalBuf = rawBuf;
          let wasNormalized = false;
          if (inspector && typeof inspector.normalizeResourcePackBuffer === 'function') {
            try {
              const norm = inspector.normalizeResourcePackBuffer(rawBuf);
              if (norm && norm.normalized && norm.buffer) {
                finalBuf = norm.buffer;
                wasNormalized = true;
                normalizedCount += 1;
              }
            } catch {
              // Keep original buffer if normalization wasn't applicable
            }
          }

          const filename = inspector ? inspector.sanitizeResourcePackFilename(rawName) : rawName.replace(/[^A-Za-z0-9._+\-() ]/g, '_');
          const meta = inspector
            ? await inspector.inspectResourcePackBuffer(finalBuf, filename, { normalized: wasNormalized })
            : { name: filename.replace(/\.zip$/i, ''), description: '', packFormat: null, minFormat: null, maxFormat: null, mcVersionRangeLabel: '—', hasMcmeta: false, iconDataUrl: '', normalized: wasNormalized, isShaderPack: false };

          let savedFilename = filename;
          let savedThisToDisk = false;
          if (health.canLaunchJava && health.supportsResourcePacks) {
            const upResp = await fetch(`/api/local/resourcepacks/upload?filename=${encodeURIComponent(filename)}`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/octet-stream' },
              body: finalBuf
            });
            const upCt = upResp.headers.get('content-type') || '';
            if (upResp.status === 404 || !upCt.includes('application/json')) {
              legacyHostSyncRequired = true;
              if (localHostHealthCache) localHostHealthCache.supportsResourcePacks = false;
            } else {
              const upJson = await upResp.json().catch(() => ({}));
              if (!upResp.ok || !upJson.ok) {
                throw new Error(upJson.error || tr('rpack.err.saveFailed', { name: filename }, `No se pudo guardar ${filename} en la carpeta local.`));
              }
              if (upJson.filename) savedFilename = String(upJson.filename);
              if (upJson.dir) savedDir = String(upJson.dir);
              if (upJson.mcDir) savedMcDir = String(upJson.mcDir);
              if (localHostHealthCache) {
                if (savedDir) localHostHealthCache.resourcePacksDir = savedDir;
                if (savedMcDir) localHostHealthCache.resourcePacksMcDir = savedMcDir;
              }
              savedThisToDisk = true;
            }
          }

          if (!savedThisToDisk && linkedHandle) {
            try {
              await writeRpackToDirHandle(linkedHandle, savedFilename, finalBuf);
              savedThisToDisk = true;
            } catch {
              // Fall back to IndexedDB if write fails
            }
          }
          if (savedThisToDisk) diskSavedCount += 1;

          const existingIdx = store.resourcePacks.findIndex((p) => p.filename === savedFilename);
          const id = existingIdx >= 0 ? store.resourcePacks[existingIdx].id : randomId('rpack');
          await rpackStorePut(id, finalBuf);

          const entry = {
            id,
            filename: savedFilename,
            name: meta.name || savedFilename.replace(/\.zip$/i, ''),
            description: meta.description || '',
            packFormat: meta.packFormat !== undefined ? meta.packFormat : null,
            minFormat: meta.minFormat !== undefined ? meta.minFormat : (meta.packFormat !== undefined ? meta.packFormat : null),
            maxFormat: meta.maxFormat !== undefined ? meta.maxFormat : (meta.packFormat !== undefined ? meta.packFormat : null),
            mcVersionRangeLabel: meta.mcVersionRangeLabel || '—',
            hasMcmeta: Boolean(meta.hasMcmeta),
            iconDataUrl: meta.iconDataUrl || '',
            normalized: Boolean(meta.normalized || wasNormalized),
            isShaderPack: Boolean(meta.isShaderPack),
            size: finalBuf.byteLength || file.size,
            enabled: true,
            addedAt: new Date().toISOString()
          };
          if (existingIdx >= 0) {
            store.resourcePacks.splice(existingIdx, 1);
          }
          store.resourcePacks.unshift(entry);
          added += 1;
        }
        saveStore();
        return {
          added,
          skipped,
          normalizedCount,
          legacyHostSyncRequired,
          savedToDisk: diskSavedCount > 0,
          browserOnly: added > 0 && diskSavedCount === 0,
          diskSavedCount,
          savedDir,
          savedMcDir,
          linkedFolderName,
          errors,
          items: clone(store.resourcePacks)
        };
      },
      toggle: async (id, enabled) => {
        const target = store.resourcePacks.find((p) => p.id === id);
        if (!target) throw new Error(tr('rpack.err.notFound', null, 'Resource pack no encontrado.'));
        target.enabled = Boolean(enabled);
        saveStore();
        return clone(store.resourcePacks);
      },
      reorder: async (id, direction) => {
        const idx = store.resourcePacks.findIndex((p) => p.id === id);
        if (idx < 0) return clone(store.resourcePacks);
        const delta = direction === 'up' ? -1 : direction === 'down' ? 1 : 0;
        const targetIdx = idx + delta;
        if (targetIdx < 0 || targetIdx >= store.resourcePacks.length || delta === 0) {
          return clone(store.resourcePacks);
        }
        const [item] = store.resourcePacks.splice(idx, 1);
        store.resourcePacks.splice(targetIdx, 0, item);
        saveStore();
        return clone(store.resourcePacks);
      },
      remove: async (id) => {
        const idx = store.resourcePacks.findIndex((p) => p.id === id);
        if (idx < 0) return clone(store.resourcePacks);
        const [removed] = store.resourcePacks.splice(idx, 1);
        saveStore();
        await rpackStoreDelete(id);
        const health = await checkLocalHostHealth();
        if (health.canLaunchJava && health.supportsResourcePacks && removed && removed.filename) {
          try {
            await fetch('/api/local/resourcepacks/delete', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ filename: removed.filename })
            });
          } catch {
            // Ignore unlink error
          }
        } else if (removed && removed.filename) {
          const handle = await rpackDirHandleGet();
          if (handle && await ensureDirHandlePermission(handle, false)) {
            await removeRpackFromDirHandle(handle, removed.filename);
          }
        }
        return clone(store.resourcePacks);
      },
      disableIncompatible: async (mcVersion) => {
        const inspector = window.Nexus && window.Nexus.resourcePackInspector;
        let disabledCount = 0;
        if (inspector) {
          for (const pack of store.resourcePacks) {
            if (!pack || !pack.enabled) continue;
            const res = inspector.evaluateResourcePackCompatibility(pack, mcVersion);
            if (!res.compatible) {
              pack.enabled = false;
              disabledCount += 1;
            }
          }
          if (disabledCount > 0) saveStore();
        }
        return { disabledCount, items: clone(store.resourcePacks) };
      },
      openFolder: async (target) => {
        const health = await checkLocalHostHealth();
        if (!health.canLaunchJava) {
          return {
            ok: false,
            error: tr('rpack.err.openFolderWeb', null, 'En la vista previa web no se puede abrir el Explorador solo; pulsa «Elegir carpeta resourcepacks» para vincular tu carpeta de Windows.')
          };
        }
        if (!health.supportsResourcePacks) {
          return {
            ok: false,
            error: tr('rpack.err.legacyHostUpdate', null, 'Tu versión .exe anterior no sincroniza Resource Packs locales. Descarga Pan-Launcher-Windows.zip (Instalar-Guiado.cmd) o pulsa «Elegir carpeta resourcepacks».')
          };
        }
        const suffix = target === 'minecraft' ? '?target=minecraft' : '';
        const resp = await fetch(`/api/local/resourcepacks/open-folder${suffix}`, { method: 'POST' });
        const ct = resp.headers.get('content-type') || '';
        if (!ct.includes('application/json')) {
          if (localHostHealthCache) localHostHealthCache.supportsResourcePacks = false;
          return {
            ok: false,
            error: tr('rpack.err.legacyHostUpdate', null, 'Tu versión .exe anterior no sincroniza Resource Packs locales. Descarga Pan-Launcher-Windows.zip (Instalar-Guiado.cmd) o pulsa «Elegir carpeta resourcepacks».')
          };
        }
        return resp.json().catch(() => ({ ok: true }));
      }
    }),
    android: Object.freeze({
      exportPack: async (payload) => {
        const opts = payload || {};
        const mcVersion = String(opts.mcVersion || '1.21.4');
        const loader = String(opts.loader || 'Fabric');
        const MAX_SINGLE_BYTES = 20 * 1024 * 1024;
        const MAX_TOTAL_BYTES = 28 * 1024 * 1024;
        let usedBytes = 0;

        const customModsPayload = [];
        if (loader.toLowerCase() !== 'vanilla') {
          for (const mod of store.customMods || []) {
            if (!mod || !mod.enabled || !mod.id || !mod.filename) continue;
            const buf = await modStoreGet(mod.id);
            if (!buf || buf.byteLength < 4 || buf.byteLength > MAX_SINGLE_BYTES) continue;
            if (usedBytes + buf.byteLength > MAX_TOTAL_BYTES) continue;
            usedBytes += buf.byteLength;
            customModsPayload.push({
              filename: String(mod.filename),
              dataBase64: arrayBufferToBase64(buf)
            });
          }
        }

        const rpackInspector = window.Nexus && window.Nexus.resourcePackInspector;
        const enabledPacksTop = (store.resourcePacks || []).filter((p) => p && p.enabled && p.filename);
        const enabledResourcePacks = [...enabledPacksTop].reverse().map((p) => String(p.filename));
        const isLegacyPacks = rpackInspector && typeof rpackInspector.isLegacyResourcePackMcVersion === 'function'
          ? rpackInspector.isLegacyResourcePackMcVersion(mcVersion)
          : false;
        const incompatibleResourcePacks = isLegacyPacks
          ? []
          : enabledPacksTop
              .filter((p) => {
                if (!rpackInspector || typeof rpackInspector.evaluateResourcePackCompatibility !== 'function') return false;
                return rpackInspector.evaluateResourcePackCompatibility(p, mcVersion).status !== 'compatible';
              })
              .reverse()
              .map((p) => String(p.filename));

        const baseOptionsTxt = String(opts.optionsTxt || '');
        const mergedOptionsTxt = rpackInspector && typeof rpackInspector.applyResourcePacksToOptionsTxt === 'function'
          ? rpackInspector.applyResourcePacksToOptionsTxt(baseOptionsTxt, enabledResourcePacks, mcVersion, incompatibleResourcePacks)
          : baseOptionsTxt;

        const resourcePacksPayload = [];
        for (const pack of enabledPacksTop) {
          if (!pack.id || !pack.filename) continue;
          const buf = await rpackStoreGet(pack.id);
          if (!buf || buf.byteLength < 4 || buf.byteLength > MAX_SINGLE_BYTES) continue;
          if (usedBytes + buf.byteLength > MAX_TOTAL_BYTES) continue;
          usedBytes += buf.byteLength;
          resourcePacksPayload.push({
            filename: String(pack.filename),
            dataBase64: arrayBufferToBase64(buf)
          });
        }

        const reqBody = {
          mcVersion,
          loader,
          loaderVersion: opts.loaderVersion || null,
          profileName: opts.profileName || `Pan-Android-${mcVersion}`,
          ramMb: Number(opts.ramMb) || 2048,
          gc: String(opts.gc || 'G1GC'),
          lang: (window.Nexus && window.Nexus.i18n && window.Nexus.i18n.getLang && window.Nexus.i18n.getLang() === 'en') ? 'en' : 'es',
          modIds: Array.isArray(opts.modIds) ? opts.modIds : [],
          optionsTxt: mergedOptionsTxt,
          customMods: customModsPayload,
          resourcePacks: resourcePacksPayload
        };

        const resp = await fetch('/api/android/export-pack', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(reqBody)
        });
        if (!resp.ok) {
          const errJson = await resp.json().catch(() => null);
          throw new Error((errJson && errJson.error) || tr('msg.androidPackErr', { code: resp.status }, `No se pudo generar el Pack Android (HTTP ${resp.status}).`));
        }
        return resp.blob();
      }
    }),
    bedrock: Object.freeze({
      status: async () => {
        const health = await checkLocalHostHealth();
        if (health.canLaunchJava && health.supportsBedrock) {
          return apiFetchJson('/api/local/bedrock');
        }
        const isAndroid = Boolean(window.PanAndroidApp || /Android/i.test(navigator.userAgent || ''));
        if (isAndroid) {
          return {
            ok: true,
            platform: 'android',
            supportedPlatform: true,
            installed: true,
            previewInstalled: false,
            edition: 'release',
            version: '',
            previewVersion: '',
            canLaunchBedrock: true,
            canAutoInstall: false,
            wingetAvailable: false,
            comMojangExists: false,
            comMojangDir: '',
            storeProductId: '9NBLGGH2JHXJ',
            storeUrl: 'ms-windows-store://pdp/?ProductId=9NBLGGH2JHXJ',
            webStoreUrl: 'https://apps.microsoft.com/detail/9NBLGGH2JHXJ'
          };
        }
        return {
          ok: true,
          platform: 'web',
          supportedPlatform: false,
          installed: false,
          previewInstalled: false,
          edition: 'none',
          version: '',
          previewVersion: '',
          canLaunchBedrock: false,
          canAutoInstall: false,
          wingetAvailable: false,
          comMojangExists: false,
          comMojangDir: '',
          storeProductId: '9NBLGGH2JHXJ',
          storeUrl: 'ms-windows-store://pdp/?ProductId=9NBLGGH2JHXJ',
          webStoreUrl: 'https://apps.microsoft.com/detail/9NBLGGH2JHXJ'
        };
      },
      launch: async (opts) => {
        const options = opts || {};
        const health = await checkLocalHostHealth();
        if (health.canLaunchJava && health.supportsBedrock) {
          const resp = await fetch('/api/local/bedrock/launch', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              preview: Boolean(options.preview),
              server: options.server || null
            })
          });
          const data = await resp.json().catch(() => null);
          if (data && typeof data === 'object') return data;
          throw new Error(`Error HTTP ${resp.status}`);
        }
        const isAndroid = Boolean(window.PanAndroidApp || /Android/i.test(navigator.userAgent || ''));
        if (isAndroid) {
          const scheme = options.preview ? 'minecraft-preview://' : 'minecraft://';
          let uri = scheme;
          if (options.server && options.server.host) {
            const sName = String(options.server.name || 'Bedrock Server').replace(/\|/g, '-').trim();
            const sHost = String(options.server.host).trim();
            const sPort = Math.max(1, Math.min(65535, Number(options.server.port) || 19132));
            uri = `${scheme}?addExternalServer=${encodeURIComponent(sName)}|${encodeURIComponent(`${sHost}:${sPort}`)}`;
          }
          const link = document.createElement('a');
          link.href = uri;
          link.style.display = 'none';
          document.body.appendChild(link);
          link.click();
          link.remove();
          return { ok: true, installed: true, launched: true, uri, method: 'android_intent' };
        }
        return {
          ok: false,
          installed: false,
          webPreview: true,
          code: 'BEDROCK_NOT_INSTALLED',
          error: tr('bedrock.statusWebDesc', null, 'Minecraft for Windows no está instalado o no se detecta en el navegador.'),
          storeProductId: '9NBLGGH2JHXJ',
          storeUrl: 'ms-windows-store://pdp/?ProductId=9NBLGGH2JHXJ',
          webStoreUrl: 'https://apps.microsoft.com/detail/9NBLGGH2JHXJ'
        };
      },
      install: async () => {
        const health = await checkLocalHostHealth();
        if (health.canLaunchJava && health.supportsBedrock) {
          const resp = await fetch('/api/local/bedrock/install', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: '{}'
          });
          const data = await resp.json().catch(() => null);
          if (data && typeof data === 'object') return data;
          throw new Error(`Error HTTP ${resp.status}`);
        }
        return {
          ok: false,
          started: false,
          webPreview: true,
          installing: false,
          state: 'store_required',
          message: tr('bedrock.installWebBanner', null, 'Ejecuta Pan-Launcher en Windows para instalar Minecraft for Windows automáticamente o ábrelo en Microsoft Store.'),
          storeProductId: '9NBLGGH2JHXJ',
          storeUrl: 'ms-windows-store://pdp/?ProductId=9NBLGGH2JHXJ',
          webStoreUrl: 'https://apps.microsoft.com/detail/9NBLGGH2JHXJ'
        };
      },
      installStatus: async () => {
        const health = await checkLocalHostHealth();
        if (health.canLaunchJava && health.supportsBedrock) {
          return apiFetchJson('/api/local/bedrock/install/status');
        }
        return {
          ok: true,
          installing: false,
          state: 'idle',
          progress: 0,
          message: '',
          storeUrl: 'ms-windows-store://pdp/?ProductId=9NBLGGH2JHXJ',
          webStoreUrl: 'https://apps.microsoft.com/detail/9NBLGGH2JHXJ'
        };
      },
      serversList: async () => clone(store.bedrockServers || []),
      serversAdd: async (input) => {
        const raw = input || {};
        const name = String(raw.name || '').trim().replace(/[|\r\n]+/g, ' ').slice(0, 40);
        const host = String(raw.host || '').trim().replace(/[\s/\\|]+/g, '').slice(0, 120);
        const port = Number(raw.port || 19132);
        if (!name || !host || !Number.isInteger(port) || port < 1 || port > 65535) {
          throw new Error(tr('bedrock.errInvalidServer', null, 'Introduce un nombre, IP o dominio válido y un puerto entre 1 y 65535.'));
        }
        const entry = {
          id: randomId('srv'),
          name,
          host,
          port,
          featured: false
        };
        store.bedrockServers = [entry, ...(store.bedrockServers || [])];
        saveStore();
        return clone(store.bedrockServers);
      },
      serversRemove: async (id) => {
        const target = String(id || '');
        store.bedrockServers = (store.bedrockServers || []).filter((item) => item && item.id !== target);
        saveStore();
        return clone(store.bedrockServers);
      },
      importPackFiles: async (fileList) => {
        const files = Array.from(fileList || []);
        const health = await checkLocalHostHealth();
        const allowedExt = /\.(mcpack|mcaddon|mcworld|mctemplate)$/i;
        if (!health.canLaunchJava || !health.supportsBedrock) {
          return {
            ok: false,
            imported: 0,
            errors: [tr('bedrock.errWebDesktopOnly', null, 'Esta acción requiere ejecutar Pan-Launcher en Windows, macOS o Linux.')]
          };
        }
        let imported = 0;
        const errors = [];
        for (const file of files) {
          const rawName = String((file && file.name) || '');
          if (!allowedExt.test(rawName)) {
            errors.push(tr('bedrock.errBadPackExt', { name: rawName || 'file' }, `"${rawName}" debe tener extensión .mcpack, .mcaddon, .mcworld o .mctemplate.`));
            continue;
          }
          if (file.size > 64 * 1024 * 1024) {
            errors.push(tr('bedrock.errTooLarge', { name: rawName }, `"${rawName}" supera el límite de 64 MB.`));
            continue;
          }
          const buf = await file.arrayBuffer();
          const bytes = new Uint8Array(buf);
          if (bytes.length < 4 || bytes[0] !== 0x50 || bytes[1] !== 0x4b) {
            errors.push(tr('bedrock.errBadPackHeader', { name: rawName }, `"${rawName}" no es un paquete comprimido válido.`));
            continue;
          }
          const upResp = await fetch(`/api/local/bedrock/import-pack?filename=${encodeURIComponent(rawName)}`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/octet-stream' },
            body: buf
          });
          const upData = await upResp.json().catch(() => null);
          if (!upResp.ok || !upData || !upData.ok) {
            errors.push((upData && upData.error) || `HTTP ${upResp.status}`);
            continue;
          }
          imported += 1;
        }
        return { ok: imported > 0 || errors.length === 0, imported, errors };
      },
      openFolder: async () => {
        const health = await checkLocalHostHealth();
        if (!health.canLaunchJava || !health.supportsBedrock) {
          return {
            ok: false,
            error: tr('bedrock.errWebDesktopOnly', null, 'Esta acción requiere ejecutar Pan-Launcher en Windows, macOS o Linux.')
          };
        }
        const resp = await fetch('/api/local/bedrock/open-folder', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: '{}'
        });
        const data = await resp.json().catch(() => null);
        if (data && typeof data === 'object') return data;
        return { ok: false, error: `Error HTTP ${resp.status}` };
      }
    }),
    modrinth: Object.freeze({
      search: async (opts) => {
        const o = opts || {};
        const q = String(o.query || '').trim();
        const projectType = o.projectType === 'resourcepack' ? 'resourcepack' : 'mod';
        const mcVersion = String(o.mcVersion || '').trim();
        const loader = String(o.loader || '').trim().toLowerCase();
        const limit = Math.max(1, Math.min(24, Number(o.limit) || 12));
        const index = String(o.index || (q ? 'relevance' : 'downloads'));

        const qs = new URLSearchParams({
          q,
          projectType,
          mcVersion,
          loader,
          limit: String(limit),
          index
        });
        try {
          const resp = await fetch(`/api/pan/modrinth/search?${qs.toString()}`, { cache: 'no-store' });
          const ct = resp.headers.get('content-type') || '';
          if (resp.ok && ct.includes('application/json')) {
            return await resp.json();
          }
        } catch {
          // Fall back to direct Modrinth HTTPS API when running on static/local desktop host
        }

        const facets = [[`project_type:${projectType}`]];
        if (mcVersion) facets.push([`versions:${mcVersion}`]);
        if (projectType === 'mod' && ['fabric', 'forge', 'neoforge', 'quilt'].includes(loader)) {
          facets.push([`categories:${loader}`]);
        }
        const directQs = new URLSearchParams({
          limit: String(limit),
          index,
          facets: JSON.stringify(facets)
        });
        if (q) directQs.set('query', q);
        const directResp = await fetch(`https://api.modrinth.com/v2/search?${directQs.toString()}`, { cache: 'no-store' });
        if (!directResp.ok) {
          throw new Error(tr('modrinth.errSearch', null, `No se pudo conectar con Modrinth (HTTP ${directResp.status}).`));
        }
        const raw = await directResp.json();
        const hits = Array.isArray(raw && raw.hits)
          ? raw.hits.map((h) => ({
              projectId: String(h.project_id || h.slug || ''),
              slug: String(h.slug || ''),
              title: String(h.title || h.slug || 'Modrinth'),
              description: String(h.description || ''),
              author: String(h.author || 'Modrinth'),
              iconUrl: (typeof h.icon_url === 'string' && /^https:\/\//i.test(h.icon_url)) ? h.icon_url : '',
              downloads: Number(h.downloads || 0),
              categories: Array.isArray(h.categories) ? h.categories.slice(0, 6) : [],
              versions: Array.isArray(h.versions) ? h.versions : [],
              latestVersion: String(h.latest_version || ''),
              projectType
            }))
          : [];
        return {
          ok: true,
          source: 'modrinth-direct',
          totalHits: Number((raw && raw.total_hits) || hits.length),
          hits
        };
      },
      resolveVersion: async (projectId, opts) => {
        const cleanId = String(projectId || '').trim();
        if (!/^[A-Za-z0-9_-]{2,64}$/.test(cleanId)) {
          throw new Error(tr('modrinth.errBadProject', null, 'Proyecto de Modrinth no válido.'));
        }
        const o = opts || {};
        const projectType = o.projectType === 'resourcepack' ? 'resourcepack' : 'mod';
        const mcVersion = String(o.mcVersion || '').trim();
        const loader = String(o.loader || '').trim().toLowerCase();

        const qs = new URLSearchParams({ projectType, mcVersion, loader });
        try {
          const resp = await fetch(`/api/pan/modrinth/versions/${encodeURIComponent(cleanId)}?${qs.toString()}`, { cache: 'no-store' });
          const ct = resp.headers.get('content-type') || '';
          if (ct.includes('application/json')) {
            const parsed = await resp.json();
            if (resp.ok && parsed && parsed.ok) return parsed;
            if (resp.status >= 400 && resp.status < 500) {
              throw new Error((parsed && parsed.error) || tr('modrinth.errNoFiles', null, 'Sin archivos compatibles en Modrinth.'));
            }
          }
        } catch (err) {
          if (err && err.message && /Sin archivos|no tiene archivos/i.test(err.message)) throw err;
        }

        const directFetchVersions = async (useVer, useLoader) => {
          const params = new URLSearchParams();
          if (useVer && mcVersion) params.set('game_versions', JSON.stringify([mcVersion]));
          if (projectType === 'mod' && useLoader && ['fabric', 'forge', 'neoforge', 'quilt'].includes(loader)) {
            params.set('loaders', JSON.stringify([loader]));
          }
          const qStr = params.toString();
          const r = await fetch(`https://api.modrinth.com/v2/project/${encodeURIComponent(cleanId)}/version${qStr ? `?${qStr}` : ''}`);
          if (!r.ok) return [];
          const arr = await r.json();
          return Array.isArray(arr) ? arr : [];
        };

        let list = await directFetchVersions(Boolean(mcVersion), Boolean(loader));
        if (!list.length && mcVersion && loader && projectType === 'mod') {
          list = await directFetchVersions(false, true);
        }
        if (!list.length && mcVersion) {
          list = await directFetchVersions(false, false);
        }
        if (!list.length) {
          throw new Error(tr('modrinth.errNoFiles', null, 'Este proyecto no tiene archivos descargables en Modrinth.'));
        }
        const preferredExt = projectType === 'resourcepack' ? '.zip' : '.jar';
        const ordered = [
          ...list.filter((v) => v && v.version_type === 'release'),
          ...list.filter((v) => v && v.version_type !== 'release')
        ];
        for (const ver of ordered) {
          const files = Array.isArray(ver && ver.files) ? ver.files : [];
          const match = files.find((f) => f && f.primary && String(f.filename || '').toLowerCase().endsWith(preferredExt))
            || files.find((f) => f && String(f.filename || '').toLowerCase().endsWith(preferredExt))
            || files.find((f) => f && f.primary)
            || files[0];
          if (match && match.url && match.filename) {
            return {
              ok: true,
              projectId: cleanId,
              versionId: String(ver.id || ''),
              versionNumber: String(ver.version_number || ''),
              gameVersions: Array.isArray(ver.game_versions) ? ver.game_versions : [],
              loaders: Array.isArray(ver.loaders) ? ver.loaders : [],
              filename: String(match.filename).replace(/[\\/]/g, ''),
              url: String(match.url),
              size: Number(match.size || 0)
            };
          }
        }
        throw new Error(tr('modrinth.errNoFiles', null, 'No se encontró archivo descargable en Modrinth.'));
      },
      downloadBytes: async (url) => {
        const parsed = new URL(String(url || ''));
        if (parsed.protocol !== 'https:' || (parsed.hostname !== 'cdn.modrinth.com' && !parsed.hostname.endsWith('.modrinth.com'))) {
          throw new Error(tr('modrinth.errBadUrl', null, 'URL de descarga fuera de Modrinth CDN.'));
        }
        try {
          const proxyResp = await fetch('/api/pan/modrinth/download', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ url: parsed.toString() })
          });
          if (proxyResp.ok && !(proxyResp.headers.get('content-type') || '').includes('application/json')) {
            return await proxyResp.arrayBuffer();
          }
        } catch {
          // Fall back to direct CDN fetch
        }
        const directResp = await fetch(parsed.toString());
        if (!directResp.ok) {
          throw new Error(tr('modrinth.errDownload', null, `No se pudo descargar desde Modrinth (HTTP ${directResp.status}).`));
        }
        return await directResp.arrayBuffer();
      }
    })
  });

  document.addEventListener('DOMContentLoaded', () => {
    const sidebar = document.querySelector('.sidebar');
    if (sidebar && window.Nexus && window.Nexus.utils && typeof window.Nexus.utils.hydrateIcons === 'function') {
      window.Nexus.utils.hydrateIcons(sidebar);
    }
  });
})();
