(function () {
  'use strict';

  const Nexus = (window.Nexus = window.Nexus || {});
  const { escapeHtml, formatBytes, note, pageHead } = Nexus.utils;

  Nexus.views = Nexus.views || {};

  function t(key, vars, fallback) {
    if (Nexus.i18n && typeof Nexus.i18n.t === 'function') {
      const val = Nexus.i18n.t(key, vars);
      if (val !== key || fallback === undefined) return val;
    }
    return fallback !== undefined ? fallback : key;
  }

  function resolveLaunchTarget(state) {
    const config = state.config || {};
    const launchCfg = config.launch || {};
    const list = (state.installations && state.installations.list) || [];
    const activeInst = list.find((item) => item.id === launchCfg.activeInstallationId) || null;
    if (activeInst) {
      return {
        gameVersion: activeInst.gameVersion || activeInst.versionId || '1.21.4',
        loader: String(activeInst.loader || 'vanilla').toLowerCase()
      };
    }
    const rawVer = String(launchCfg.versionId || '1.21.4');
    const profMatch = rawVer.match(/^(fabric|forge|neoforge|quilt)-(.+)-([^-]+)$/i);
    if (profMatch) {
      return {
        gameVersion: profMatch[3],
        loader: profMatch[1].toLowerCase()
      };
    }
    return {
      gameVersion: rawVer,
      loader: String(launchCfg.loader || 'vanilla').toLowerCase()
    };
  }

  function loaderName(id) {
    const map = { vanilla: 'Vanilla', fabric: 'Fabric', forge: 'Forge', neoforge: 'NeoForge', quilt: 'Quilt' };
    return map[String(id || 'vanilla').toLowerCase()] || 'Vanilla';
  }

  function renderModCard(mod, target, inspector) {
    const compat = inspector
      ? inspector.evaluateCustomModCompatibility(mod, target.gameVersion, target.loader)
      : { compatible: true, status: 'compatible', reason: t('status.idle') };
    const loaders = Array.isArray(mod.loaders) && mod.loaders.length
      ? mod.loaders.map(loaderName).join(' · ')
      : t('mods.openLoader');
    const mcSpec = mod.mcVersionSpec ? `MC ${mod.mcVersionSpec}` : t('mods.openMc');
    const badgeClass = !mod.enabled
      ? 'badge-neutral'
      : compat.compatible
        ? 'badge-ok'
        : 'badge-error';
    const badgeLabel = !mod.enabled
      ? t('mods.disabled')
      : compat.compatible
        ? t('mods.compatible')
        : t('mods.incompatible');
    const cardStateClass = !mod.enabled
      ? 'is-disabled'
      : compat.compatible
        ? 'is-compatible'
        : 'is-incompatible';
    const modName = mod.name || mod.filename;
    const toggleLabel = mod.enabled ? t('mods.toggleDisableTitle') : t('mods.toggleEnableTitle');

    return `
      <article class="custom-mod-card ${cardStateClass}" data-mod-id="${escapeHtml(mod.id)}">
        <div class="custom-mod-main">
          <div class="custom-mod-title-row">
            <strong>${escapeHtml(modName)}</strong>
            ${mod.version && mod.version !== '—' ? `<span class="custom-mod-ver">v${escapeHtml(mod.version)}</span>` : ''}
            <span class="badge ${badgeClass}">${escapeHtml(badgeLabel)}</span>
          </div>
          <div class="custom-mod-meta">
            <span><code>${escapeHtml(mod.filename)}</code></span>
            <span>${escapeHtml(formatBytes(mod.size || 0))}</span>
            <span>${escapeHtml(loaders)}</span>
            <span>${escapeHtml(mcSpec)}</span>
          </div>
          <p class="custom-mod-reason ${mod.enabled && !compat.compatible ? 'is-error' : ''}">
            ${escapeHtml(compat.reason)}
          </p>
        </div>
        <div class="custom-mod-actions">
          <label class="custom-mod-switch" title="${escapeHtml(toggleLabel)}">
            <input type="checkbox"
                   class="custom-mod-toggle"
                   data-id="${escapeHtml(mod.id)}"
                   ${mod.enabled ? 'checked' : ''}
                   aria-label="${escapeHtml(`${toggleLabel}: ${modName}`)}">
            <span>${escapeHtml(mod.enabled ? t('mods.stateOn') : t('mods.stateOff'))}</span>
          </label>
          <button type="button"
                  class="btn btn-xs btn-danger-ghost"
                  data-action="custom-mod-remove"
                  data-id="${escapeHtml(mod.id)}"
                  aria-label="${escapeHtml(`${t('mods.removeTitle')}: ${modName}`)}"
                  title="${escapeHtml(t('mods.removeTitle'))}">
            <span data-icon="trash"></span>
          </button>
        </div>
      </article>`;
  }

  function formatDownloads(num) {
    const n = Number(num) || 0;
    if (n >= 1000000) return `${(n / 1000000).toFixed(1)}M`;
    if (n >= 1000) return `${(n / 1000).toFixed(n >= 100000 ? 0 : 1)}K`;
    return String(n);
  }

  function renderModrinthExplorer(state, target) {
    const mr = (state.modrinth && state.modrinth.mod) || {
      query: '',
      matchTarget: true,
      loading: false,
      error: '',
      hits: [],
      loadedOnce: false,
      installingId: ''
    };
    const customMods = (state.customMods && Array.isArray(state.customMods.items)) ? state.customMods.items : [];
    const installedNames = new Set(customMods.map((m) => String((m && (m.name || m.filename)) || '').toLowerCase()));
    const targetBadge = mr.matchTarget
      ? `${target.gameVersion} · ${loaderName(target.loader)}`
      : t('modrinth.allVersions', null, 'Todas las versiones');
    const quickTags = ['sodium', 'lithium', 'iris', 'entityculling', 'ferritecore', 'immediatelyfast', 'modmenu'];

    return `
      <section class="panel modrinth-panel" id="mods-modrinth">
        <div class="panel-head">
          <div>
            <h3>${escapeHtml(t('modrinth.modsTitle', null, 'Explorar Modrinth (Internet en vivo)'))}</h3>
            <p>${escapeHtml(t('modrinth.modsSub', null, 'Busca mods reales directamente en Modrinth e instálalos en .jar con un clic.'))}</p>
          </div>
          <div class="header-actions">
            <button type="button"
                    class="btn btn-xs ${mr.matchTarget ? 'btn-primary' : ''}"
                    data-action="modrinth-toggle-filter"
                    data-kind="mod"
                    aria-pressed="${mr.matchTarget}">
              <span data-icon="cube"></span> ${escapeHtml(targetBadge)}
            </button>
            <button type="button"
                    class="btn btn-xs"
                    data-action="modrinth-search"
                    data-kind="mod"
                    ${mr.loading ? 'disabled' : ''}>
              <span data-icon="refresh"></span> ${escapeHtml(t('modrinth.refreshBtn', null, 'Actualizar'))}
            </button>
          </div>
        </div>

        <div class="modrinth-toolbar">
          <div class="search-box modrinth-search-box">
            <span data-icon="search"></span>
            <input type="text"
                   id="mods-modrinth-query"
                   value="${escapeHtml(mr.query || '')}"
                   placeholder="${escapeHtml(t('modrinth.modsPlaceholder', null, 'Buscar mods en Modrinth (ej. sodium, zoom, minimap, shaders)...'))}"
                   aria-label="${escapeHtml(t('modrinth.modsPlaceholder', null, 'Buscar mods en Modrinth'))}">
          </div>
          <button type="button"
                  class="btn btn-primary btn-sm"
                  data-action="modrinth-search"
                  data-kind="mod"
                  ${mr.loading ? 'disabled' : ''}>
            ${escapeHtml(mr.loading ? t('modrinth.searchingBtn', null, 'Buscando...') : t('modrinth.searchBtn', null, 'Buscar'))}
          </button>
        </div>

        <div class="modrinth-tags" role="group" aria-label="${escapeHtml(t('modrinth.quickTagsAria', null, 'Búsquedas rápidas'))}">
          ${quickTags.map((tag) => `
            <button type="button"
                    class="btn btn-xs modrinth-tag-btn${String(mr.query || '').toLowerCase() === tag ? ' btn-primary' : ''}"
                    data-action="modrinth-tag"
                    data-kind="mod"
                    data-tag="${escapeHtml(tag)}">
              ${escapeHtml(tag)}
            </button>`).join('')}
        </div>

        <div id="mods-modrinth-results">
          ${renderModrinthResults(mr, installedNames, 'mod')}
        </div>
      </section>`;
  }

  function renderModrinthResults(mr, installedNames, kind) {
    if (mr.loading) {
      return `<div class="modrinth-state"><p>${escapeHtml(t('modrinth.loading', null, 'Conectando con Modrinth en vivo...'))}</p></div>`;
    }
    if (mr.error) {
      return `
        <div class="catalog-warning modrinth-error" role="alert">
          <strong>${escapeHtml(t('modrinth.errorTitle', null, 'No se pudo consultar Modrinth'))}</strong>
          <span>${escapeHtml(mr.error)}</span>
        </div>`;
    }
    const hits = Array.isArray(mr.hits) ? mr.hits : [];
    if (!hits.length) {
      return `<div class="modrinth-state"><p class="muted">${escapeHtml(t('modrinth.empty', null, 'No hay resultados en Modrinth para esta búsqueda. Prueba otro término o desactiva el filtro de versión.'))}</p></div>`;
    }
    return `
      <div class="modrinth-grid">
        ${hits.map((item) => {
          const isInstalling = mr.installingId === item.projectId;
          const lowerTitle = String(item.title || '').toLowerCase();
          const lowerSlug = String(item.slug || '').toLowerCase();
          const isInstalled = Array.from(installedNames || []).some((n) => n && (n.includes(lowerSlug) || (lowerTitle && n.includes(lowerTitle))));
          const btnLabel = isInstalling
            ? t('modrinth.installingBtn', null, 'Instalando...')
            : isInstalled
              ? t('modrinth.reinstallBtn', null, 'Reinstalar')
              : t('modrinth.installJarBtn', null, 'Instalar .jar');
          return `
            <article class="modrinth-card" data-project-id="${escapeHtml(item.projectId)}">
              <div class="modrinth-card-head">
                ${item.iconUrl
                  ? `<img class="modrinth-icon" src="${escapeHtml(item.iconUrl)}" alt="" loading="lazy">`
                  : `<div class="modrinth-icon-fallback" aria-hidden="true"><span data-icon="${kind === 'resourcepack' ? 'pack' : 'puzzle'}"></span></div>`}
                <div class="modrinth-card-title-wrap">
                  <strong class="modrinth-card-title">${escapeHtml(item.title)}</strong>
                  <div class="modrinth-card-meta tabular">
                    <span>${escapeHtml(item.author || 'Modrinth')}</span>
                    <span>·</span>
                    <span>${escapeHtml(formatDownloads(item.downloads))} ↓</span>
                  </div>
                </div>
              </div>
              <p class="modrinth-card-desc">${escapeHtml(item.description || '')}</p>
              <div class="modrinth-card-foot">
                <div class="modrinth-cats">
                  ${(Array.isArray(item.categories) ? item.categories.slice(0, 3) : []).map((cat) => `<span class="badge badge-neutral">${escapeHtml(cat)}</span>`).join('')}
                </div>
                <button type="button"
                        class="btn btn-xs ${isInstalled ? '' : 'btn-primary'}"
                        data-action="modrinth-install"
                        data-kind="${escapeHtml(kind)}"
                        data-project-id="${escapeHtml(item.projectId)}"
                        data-title="${escapeHtml(item.title)}"
                        ${isInstalling || Boolean(mr.installingId) ? 'disabled' : ''}>
                  <span data-icon="${isInstalled ? 'check' : 'download'}"></span> ${escapeHtml(btnLabel)}
                </button>
              </div>
            </article>`;
        }).join('')}
      </div>`;
  }

  Nexus.views.modsModrinthResults = function (state) {
    const mr = (state && state.modrinth && state.modrinth.mod) || { hits: [], loading: false, error: '', installingId: '' };
    const customMods = (state && state.customMods && Array.isArray(state.customMods.items)) ? state.customMods.items : [];
    const installedNames = new Set(customMods.map((m) => String((m && (m.name || m.filename)) || '').toLowerCase()));
    return renderModrinthResults(mr, installedNames, 'mod');
  };

  function isSodiumSupportedVersion(mcVersion) {
    const raw = String(mcVersion || '').trim();
    const calver = raw.match(/^(\d{2,})\.(\d+)/);
    if (calver && Number(calver[1]) >= 26) return true;
    const sem = raw.match(/1\.(\d+)(?:\.(\d+))?/);
    if (!sem) return true;
    const minor = Number(sem[1]);
    const patch = Number(sem[2] || 0);
    return minor > 16 || (minor === 16 && patch >= 3);
  }

  function builtInLoaderHint(mod, target) {
    if (mod.id === 'pan-client') {
      return t('mods.panClientScope');
    }
    if (mod.id === 'sodium' || mod.id === 'sodium-extra' || mod.id === 'reeses-sodium-options') {
      if (!isSodiumSupportedVersion(target.gameVersion)) {
        return t('mods.sodiumSupport.legacy', { mc: target.gameVersion });
      }
      if (target.loader === 'forge') return t('mods.sodiumSupport.forge');
      if (target.loader === 'quilt') return t('mods.sodiumSupport.quilt');
      if (target.loader === 'neoforge') return t('mods.sodiumSupport.neoforge');
      return t('mods.sodiumSupport.fabric');
    }
    return Array.isArray(mod.loaders) ? mod.loaders.join(' · ') : '';
  }

  function renderBuiltInModCard(mod, target) {
    const isVanilla = target.loader === 'vanilla';
    const isSpotlight = mod.id === 'sodium' || mod.id === 'pan-client';
    const isDefault = mod.builtInDefault !== false;
    const statusClass = isVanilla
      ? 'badge-neutral'
      : mod.enabled
        ? 'badge-ok'
        : 'badge-neutral';
    const statusLabel = isVanilla
      ? t('mods.needsModdedLoader')
      : mod.enabled
        ? t('mods.stateActive')
        : t('mods.disabled');
    const toggleLabel = mod.enabled ? t('mods.toggleDisableTitle') : t('mods.toggleEnableTitle');
    const compatHint = builtInLoaderHint(mod, target);

    return `
      <article class="builtin-mod-card${mod.enabled ? ' is-enabled' : ' is-disabled'}${isSpotlight ? ' is-spotlight' : ''}" data-builtin-mod-id="${escapeHtml(mod.id)}">
        <div class="builtin-mod-head">
          <div class="builtin-mod-title-group">
            <strong>${escapeHtml(mod.name)}</strong>
            <div class="builtin-mod-badges">
              <span class="badge ${isDefault ? 'badge-default' : 'badge-neutral'}">${escapeHtml(isDefault ? t('mods.defaultIncludedBadge') : t('mods.optionalFpsBadge'))}</span>
              <span class="badge ${statusClass}">${escapeHtml(statusLabel)}</span>
            </div>
          </div>
          <label class="custom-mod-switch" title="${escapeHtml(toggleLabel)}">
            <input type="checkbox"
                   class="perf-mod-checkbox"
                   data-mod-id="${escapeHtml(mod.id)}"
                   ${mod.enabled ? 'checked' : ''}
                   aria-label="${escapeHtml(`${toggleLabel}: ${mod.name}`)}">
            <span>${escapeHtml(mod.enabled ? t('mods.stateOn') : t('mods.stateOff'))}</span>
          </label>
        </div>
        <p class="builtin-mod-desc">${escapeHtml(mod.description)}</p>
        <div class="builtin-mod-foot tabular">
          <span>+${escapeHtml(String(mod.fpsBoostPercent))}% FPS</span>
          ${compatHint ? `<span>${escapeHtml(compatHint)}</span>` : ''}
        </div>
      </article>`;
  }

  Nexus.views.mods = function (state) {
    const target = resolveLaunchTarget(state);
    const inspector = Nexus.modInspector || null;
    const customState = state.customMods || { items: [], uploading: false };
    const customMods = Array.isArray(customState.items) ? customState.items : [];
    const incompatibleEnabled = inspector
      ? inspector.findIncompatibleEnabledMods(customMods, target.gameVersion, target.loader)
      : [];
    const enabledCount = customMods.filter((m) => m && m.enabled).length;
    const evaluated = Nexus.perfEngine ? Nexus.perfEngine.evaluateFromConfig(state.config) : null;
    const builtInMods = evaluated
      ? evaluated.mods
          .filter((m) => m.id !== 'optifine')
          .sort((a, b) => {
            const rank = (id) => (id === 'sodium' ? 0 : id === 'pan-client' ? 1 : 2);
            return rank(a.id) - rank(b.id);
          })
      : [];
    const activeBuiltInCount = builtInMods.filter((m) => m.enabled).length;

    return `
      <div class="page">
        ${pageHead(
          t('mods.eyebrow'),
          t('mods.title'),
          t('mods.sub'),
          `<div class="header-actions">
             <button type="button" class="btn btn-primary btn-sm" data-action="custom-mods-pick">
               <span data-icon="upload"></span> ${escapeHtml(t('mods.addBtn'))}
             </button>
             <button type="button" class="btn btn-sm" data-action="custom-mods-open-folder">
               <span data-icon="folder"></span> ${escapeHtml(t('mods.openFolder'))}
             </button>
           </div>`
        )}

        ${Nexus.views.loaderSwitcherBar ? Nexus.views.loaderSwitcherBar(state, true) : ''}

        <section class="panel" id="mods-builtin-perf">
          <div class="panel-head">
            <div>
              <h3>${escapeHtml(t('mods.perfModsTitle', { count: activeBuiltInCount, total: builtInMods.length }))}</h3>
              <p>${escapeHtml(t('mods.perfModsSub'))}</p>
            </div>
            <div class="header-actions">
              <button type="button" class="btn btn-xs" data-action="mods-reset-builtin">
                <span data-icon="refresh"></span> ${escapeHtml(t('mods.perfModsResetBtn'))}
              </button>
              <button type="button" class="btn btn-xs" data-action="navigate" data-view="performance">
                <span data-icon="bolt"></span> ${escapeHtml(t('mods.perfModsConfigBtn'))}
              </button>
            </div>
          </div>
          ${target.loader === 'vanilla'
            ? `<div class="catalog-warning mods-builtin-vanilla" role="status">${escapeHtml(t('mods.perfModsVanilla'))}</div>`
            : activeBuiltInCount === 0
              ? `<p class="muted mods-builtin-empty">${escapeHtml(t('mods.perfModsNone'))}</p>`
              : ''}
          <div class="builtin-mods-grid">
            ${builtInMods.map((mod) => renderBuiltInModCard(mod, target)).join('')}
          </div>
        </section>

        ${renderModrinthExplorer(state, target)}

        <section id="mods-dropzone" class="panel mods-dropzone${customState.uploading ? ' is-uploading' : ''}" tabindex="0" aria-label="${escapeHtml(t('mods.dropAria'))}">
          <input id="mods-file-input" type="file" accept=".jar,application/java-archive,application/x-java-archive" multiple hidden>
          <div class="mods-dropzone-icon">
            <span data-icon="puzzle"></span>
          </div>
          <div class="mods-dropzone-copy">
            <strong>${escapeHtml(customState.uploading ? t('mods.uploading') : t('mods.dropTitle'))}</strong>
            <span>${escapeHtml(t('mods.dropSub'))}</span>
          </div>
          <button type="button" class="btn btn-outline-accent btn-sm" data-action="custom-mods-pick">
            <span data-icon="plus"></span> ${escapeHtml(t('mods.pickFiles'))}
          </button>
        </section>

        ${incompatibleEnabled.length ? `
          <div class="catalog-warning mods-compat-banner" role="alert">
            <div class="mods-compat-banner-text">
              <strong>${escapeHtml(t('mods.incompatBannerTitle', {
                count: incompatibleEnabled.length,
                label: incompatibleEnabled.length === 1 ? t('mods.incompatOne') : t('mods.incompatMany'),
                mc: target.gameVersion,
                loader: loaderName(target.loader)
              }))}</strong>
              <span>${escapeHtml(t('mods.incompatBannerSub'))}</span>
            </div>
            <button type="button" class="btn btn-sm btn-danger" data-action="custom-mods-disable-incompatible">
              ${escapeHtml(t('mods.disableIncompatBtn'))}
            </button>
          </div>` : ''}

        <section class="panel">
          <div class="panel-head">
            <div>
              <h3>${escapeHtml(t('mods.listTitle', { enabled: enabledCount, total: customMods.length }))}</h3>
              <p>${t('mods.targetLine', { mc: escapeHtml(target.gameVersion), loader: escapeHtml(loaderName(target.loader)) })}</p>
            </div>
            ${customMods.length ? `
              <button type="button" class="btn btn-xs" data-action="custom-mods-refresh">
                <span data-icon="refresh"></span> ${escapeHtml(t('mods.syncBtn'))}
              </button>` : ''}
          </div>
          ${customMods.length
            ? `<div class="custom-mods-list">
                ${customMods.map((mod) => renderModCard(mod, target, inspector)).join('')}
               </div>`
            : `<div class="mods-empty-state">
                <p>${escapeHtml(t('mods.emptyTitle'))}</p>
                <small class="muted">${t('mods.emptySub')}</small>
               </div>`}
        </section>

        ${note(t('mods.note'))}
      </div>`;
  };
})();
