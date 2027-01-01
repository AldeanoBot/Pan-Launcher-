(function () {
  'use strict';

  const Nexus = (window.Nexus = window.Nexus || {});
  const { escapeHtml, note, pageHead } = Nexus.utils;

  Nexus.views = Nexus.views || {};

  function t(key, vars, fallback) {
    if (Nexus.i18n && typeof Nexus.i18n.t === 'function') {
      const out = Nexus.i18n.t(key, vars);
      if (out && out !== key) return out;
    }
    return fallback || key;
  }

  function renderInstallBanner(installProgress, status) {
    if (!installProgress || installProgress.state === 'idle') return '';
    const isBusy = Boolean(installProgress.installing);
    const isStore = installProgress.state === 'store_required';
    const isErr = installProgress.state === 'error';
    const isDone = installProgress.state === 'done';
    const pct = Math.max(0, Math.min(100, Number(installProgress.progress) || (isDone ? 100 : isBusy ? 20 : 0)));
    const cls = isErr ? 'is-error' : isStore ? 'is-store' : isDone ? 'is-done' : '';
    const storeUrl = (installProgress.storeUrl || (status && status.storeUrl) || 'ms-windows-store://pdp/?ProductId=9NBLGGH2JHXJ');
    const webStoreUrl = (installProgress.webStoreUrl || (status && status.webStoreUrl) || 'https://apps.microsoft.com/detail/9NBLGGH2JHXJ');
    const isWebPreview = status && status.platform === 'web';

    return `
      <div class="bedrock-install-banner ${cls}" id="bedrock-install-banner" role="status">
        <div class="bedrock-install-head">
          <strong>${escapeHtml(installProgress.message || '')}</strong>
          ${isBusy ? `<span class="tabular">${pct}%</span>` : ''}
        </div>
        ${isBusy ? `
          <progress class="progress-track bedrock-progress" max="100" value="${pct}"></progress>` : ''}
        ${isStore ? `
          <div class="bedrock-install-actions">
            <a class="btn btn-xs btn-primary"
               href="${escapeHtml(storeUrl)}"
               aria-label="${escapeHtml(t('bedrock.openStoreBtn', null, 'Abrir Microsoft Store'))}">
              <span data-icon="download"></span> ${escapeHtml(t('bedrock.openStoreBtn', null, 'Abrir Microsoft Store'))}
            </a>
            <a class="btn btn-xs" href="${escapeHtml(webStoreUrl)}" target="_blank" rel="noopener noreferrer">
              ${escapeHtml(t('bedrock.openWebStoreBtn', null, 'Ver en Microsoft.com'))}
            </a>
            ${isWebPreview ? `
              <button type="button"
                      class="btn btn-xs btn-outline-accent"
                      data-action="navigate"
                      data-view="settings"
                      aria-label="${escapeHtml(t('bedrock.goDownloadPcBtn', null, 'Descargar Pan-Launcher PC'))}">
                ${escapeHtml(t('bedrock.goDownloadPcBtn', null, 'Descargar Pan-Launcher PC'))} <span data-icon="arrow"></span>
              </button>` : ''}
          </div>` : ''}
      </div>`;
  }

  function renderServerRow(server, isPreview) {
    return `
      <article class="bedrock-server-card" data-server-id="${escapeHtml(server.id)}">
        <div class="bedrock-server-main">
          <div class="bedrock-server-head">
            <strong>${escapeHtml(server.name)}</strong>
            ${server.featured ? `<span class="badge badge-ok">${escapeHtml(t('bedrock.badgeOfficial', null, 'Oficial'))}</span>` : ''}
          </div>
          <div class="bedrock-server-meta tabular">
            <code>${escapeHtml(server.host)}:${escapeHtml(String(server.port || 19132))}</code>
          </div>
        </div>
        <div class="bedrock-server-actions">
          <button type="button"
                  class="btn btn-xs btn-primary"
                  data-action="bedrock-connect-server"
                  data-id="${escapeHtml(server.id)}"
                  aria-label="${escapeHtml(t('bedrock.connectServerAria', { name: server.name }, `Conectar a ${server.name}`))}">
            <span data-icon="play"></span> ${escapeHtml(isPreview ? t('bedrock.connectPreviewBtn', null, 'Conectar (Preview)') : t('bedrock.connectBtn', null, 'Conectar'))}
          </button>
          <button type="button"
                  class="btn btn-xs btn-danger-ghost"
                  data-action="bedrock-remove-server"
                  data-id="${escapeHtml(server.id)}"
                  aria-label="${escapeHtml(t('bedrock.removeServerAria', { name: server.name }, `Eliminar servidor ${server.name}`))}"
                  title="${escapeHtml(t('bedrock.removeServerBtn', null, 'Eliminar'))}">
            <span data-icon="trash"></span>
          </button>
        </div>
      </article>`;
  }

  Nexus.views.bedrock = function (state) {
    const bedrock = (state && state.bedrock) || {};
    const status = bedrock.status || {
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
      storeProductId: '9NBLGGH2JHXJ',
      storeUrl: 'ms-windows-store://pdp/?ProductId=9NBLGGH2JHXJ',
      webStoreUrl: 'https://apps.microsoft.com/detail/9NBLGGH2JHXJ'
    };
    const servers = Array.isArray(bedrock.servers) ? bedrock.servers : [];
    const installProgress = bedrock.installProgress || null;
    const isInstalling = Boolean(installProgress && installProgress.installing);
    const usePreview = Boolean(bedrock.preview && status.previewInstalled);

    const isInstalled = Boolean(status.installed);
    const isPreviewOnly = !status.installed && Boolean(status.previewInstalled);
    const isWeb = status.platform === 'web';
    const isWindows = status.platform === 'win32';
    const isAndroid = status.platform === 'android';

    let badgeClass = 'badge-neutral';
    let badgeText = t('bedrock.badgeNotInstalled', null, 'No instalado');
    let statusSummary = t('bedrock.statusNotInstalledDesc', null, 'Minecraft for Windows no se detecta en este equipo. Pulsa «JUGAR BEDROCK» para instalar la última versión oficial.');

    if (isInstalled || isPreviewOnly) {
      badgeClass = 'badge-ok';
      const activeVer = usePreview ? (status.previewVersion || status.version) : (status.version || status.previewVersion);
      badgeText = activeVer
        ? t('bedrock.badgeInstalledVer', { ver: activeVer }, `Instalado v${activeVer}`)
        : t('bedrock.badgeInstalled', null, 'Instalado');
      statusSummary = isAndroid
        ? t('bedrock.statusAndroidDesc', null, 'Lanza Minecraft Bedrock en Android y abre tus servidores con un toque.')
        : (isWindows
          ? t('bedrock.statusWindowsDesc', null, 'Minecraft for Windows está listo para iniciarse desde Pan-Launcher.')
          : t('bedrock.statusUnixDesc', null, 'Runtime Linux/macOS detectado y listo para abrir Minecraft Bedrock.'));
    } else if (isWeb) {
      badgeClass = 'badge-snapshot';
      badgeText = t('bedrock.badgeWeb', null, 'Vista web');
      statusSummary = t('bedrock.statusWebDesc', null, 'En el navegador no se puede comprobar tu Microsoft Store local ni ejecutar Bedrock directamente. Abre Pan-Launcher en Windows o pulsa «JUGAR BEDROCK» para instalarlo.');
    } else if (!status.supportedPlatform) {
      badgeClass = 'badge-snapshot';
      badgeText = t('bedrock.badgePlatformFallback', null, 'Requiere mcpelauncher');
      statusSummary = t('bedrock.statusUnixMissingDesc', null, 'En Linux/macOS instala mcpelauncher (Flatpak io.mrarm.mcpelauncher) para ejecutar Minecraft Bedrock.');
    }

    const activePlayLabel = bedrock.launching
      ? t('bedrock.launchingBtn', null, 'ABRIENDO...')
      : t('bedrock.playBtn', null, 'JUGAR BEDROCK');
    const hostStatus = (state && state.hostStatus) || {};
    const isLegacyHost = Boolean(hostStatus.canLaunchJava && !hostStatus.supportsBedrock);

    return `
      <div class="page">
        ${pageHead(
          t('bedrock.title', null, 'Minecraft Bedrock'),
          t('bedrock.subtitle', null, 'Compatible con Minecraft for Windows oficial, detección automática, instalación desde Microsoft Store, servidores externos y packs .mcpack / .mcworld.')
        )}

        ${isLegacyHost ? `
          <div class="catalog-warning mods-compat-banner bedrock-legacy-banner" role="alert">
            <div class="mods-compat-banner-text">
              <strong>${escapeHtml(t('bedrock.legacyHostTitle', null, 'Tu .exe / host local de escritorio es de una versión anterior sin soporte Bedrock'))}</strong>
              <span>${escapeHtml(t('bedrock.legacyHostSub', null, 'Descarga e instala el paquete actualizado Pan-Launcher-Windows.zip (Instalar-Guiado.cmd) para detectar, instalar y abrir Minecraft for Windows desde el lanzador.'))}</span>
            </div>
            <a class="btn btn-sm btn-primary"
               href="/api/pc/download-app?os=windows&format=zip"
               download="Pan-Launcher-Windows.zip">
              <span data-icon="download"></span> ${escapeHtml(t('bedrock.legacyHostBtn', null, 'Actualizar Windows (.zip)'))}
            </a>
          </div>` : ''}

        <section class="panel bedrock-hero-panel">
          <div class="bedrock-hero-main">
            <div class="bedrock-hero-copy">
              <div class="bedrock-status-row">
                <span class="badge ${badgeClass}" id="bedrock-status-badge">${escapeHtml(badgeText)}</span>
                ${status.previewInstalled ? `
                  <span class="badge badge-neutral">${escapeHtml(t('bedrock.previewDetected', { ver: status.previewVersion || '' }, `Preview ${status.previewVersion || ''}`.trim()))}</span>` : ''}
                ${isWindows && status.wingetAvailable ? `
                  <span class="badge badge-neutral">winget</span>` : ''}
              </div>
              <h3>${escapeHtml(t('bedrock.heroHeading', null, 'Minecraft for Windows (Bedrock Edition)'))}</h3>
              <p class="muted">${escapeHtml(statusSummary)}</p>

              ${status.installed && status.previewInstalled ? `
                <div class="bedrock-edition-row" role="group" aria-label="${escapeHtml(t('bedrock.editionAria', null, 'Edición de Bedrock'))}">
                  <button type="button"
                          class="btn btn-xs ${!bedrock.preview ? 'btn-primary' : ''}"
                          data-action="bedrock-set-edition"
                          data-edition="release">
                    ${escapeHtml(t('bedrock.editionRelease', null, 'Oficial (Release)'))}
                  </button>
                  <button type="button"
                          class="btn btn-xs ${bedrock.preview ? 'btn-primary' : ''}"
                          data-action="bedrock-set-edition"
                          data-edition="preview">
                    ${escapeHtml(t('bedrock.editionPreview', null, 'Preview'))}
                  </button>
                </div>` : ''}

              <div class="bedrock-hero-actions">
                <button type="button"
                        class="btn btn-primary btn-lg"
                        id="btn-bedrock-play"
                        data-action="bedrock-play"
                        aria-label="${escapeHtml(activePlayLabel)}"
                        ${bedrock.launching || isInstalling ? 'disabled' : ''}>
                  <span data-icon="play"></span> ${escapeHtml(activePlayLabel)}
                </button>
                ${!isInstalled && !isPreviewOnly ? `
                  <button type="button"
                          class="btn btn-outline-accent btn-lg"
                          id="btn-bedrock-install"
                          data-action="bedrock-install"
                          aria-label="${escapeHtml(t('bedrock.installBtn', null, 'Instalar última versión'))}"
                          ${isInstalling ? 'disabled' : ''}>
                    <span data-icon="download"></span> ${escapeHtml(t('bedrock.installBtn', null, 'Instalar última versión'))}
                  </button>` : ''}
                <button type="button"
                        class="btn btn-sm"
                        id="btn-bedrock-refresh"
                        data-action="bedrock-refresh"
                        aria-label="${escapeHtml(t('bedrock.recheckBtn', null, 'Comprobar'))}"
                        ${bedrock.loading ? 'disabled' : ''}>
                  <span data-icon="refresh"></span> ${escapeHtml(t('bedrock.recheckBtn', null, 'Comprobar'))}
                </button>
              </div>
            </div>
          </div>

          ${renderInstallBanner(installProgress, status)}
        </section>

        <section class="two-columns">
          <div class="panel">
            <div class="panel-head">
              <div>
                <h3>${escapeHtml(t('bedrock.serversTitle', null, 'Servidores Bedrock'))}</h3>
                <p>${escapeHtml(t('bedrock.serversSub', null, 'Añade tu servidor externo o conéctate con un toque mediante el protocolo minecraft://.'))}</p>
              </div>
            </div>

            <form class="bedrock-server-form" id="bedrock-server-form">
              <label class="field bedrock-field-name">
                <span>${escapeHtml(t('bedrock.srvNameLabel', null, 'Nombre'))}</span>
                <input type="text"
                       id="bedrock-srv-name"
                       maxlength="40"
                       placeholder="${escapeHtml(t('bedrock.srvNamePlaceholder', null, 'Mi servidor Bedrock'))}"
                       required>
              </label>
              <label class="field bedrock-field-host">
                <span>${escapeHtml(t('bedrock.srvHostLabel', null, 'IP / Dominio'))}</span>
                <input type="text"
                       id="bedrock-srv-host"
                       maxlength="120"
                       placeholder="play.ejemplo.net"
                       required>
              </label>
              <label class="field bedrock-field-port">
                <span>${escapeHtml(t('bedrock.srvPortLabel', null, 'Puerto'))}</span>
                <input type="number"
                       id="bedrock-srv-port"
                       min="1"
                       max="65535"
                       value="19132"
                       required>
              </label>
              <button type="submit"
                      class="btn btn-primary btn-sm"
                      id="btn-bedrock-add-server"
                      aria-label="${escapeHtml(t('bedrock.addServerBtn', null, 'Añadir'))}">
                <span data-icon="plus"></span> ${escapeHtml(t('bedrock.addServerBtn', null, 'Añadir'))}
              </button>
            </form>

            <div class="bedrock-server-list" id="bedrock-server-list">
              ${servers.length
                ? servers.map((srv) => renderServerRow(srv, usePreview)).join('')
                : `<p class="muted">${escapeHtml(t('bedrock.noServers', null, 'Todavía no hay servidores guardados.'))}</p>`}
            </div>
          </div>

          <div class="panel">
            <div class="panel-head">
              <div>
                <h3>${escapeHtml(t('bedrock.packsTitle', null, 'Packs y mundos (.mcpack / .mcaddon / .mcworld)'))}</h3>
                <p>${escapeHtml(t('bedrock.packsSub', null, 'Impórtalos directamente a Minecraft for Windows o abre la carpeta com.mojang.'))}</p>
              </div>
              <div class="panel-head-actions">
                <button type="button"
                        class="btn btn-xs"
                        data-action="bedrock-open-folder"
                        aria-label="${escapeHtml(t('bedrock.openFolderBtn', null, 'Abrir com.mojang'))}">
                  <span data-icon="folder"></span> ${escapeHtml(t('bedrock.openFolderBtn', null, 'Abrir com.mojang'))}
                </button>
              </div>
            </div>

            <div class="mods-dropzone" id="bedrock-dropzone" tabindex="0" role="region" aria-label="${escapeHtml(t('bedrock.dropAria', null, 'Zona para importar archivos Bedrock'))}">
              <input type="file"
                     id="bedrock-pack-input"
                     accept=".mcpack,.mcaddon,.mcworld,.mctemplate"
                     multiple
                     hidden>
              <div class="mods-dropzone-icon"><span data-icon="upload"></span></div>
              <div class="mods-dropzone-copy">
                <strong>${escapeHtml(bedrock.uploadingPack
                  ? t('bedrock.importingPack', null, 'Importando archivo en Bedrock...')
                  : t('bedrock.dropTitle', null, 'Arrastra aquí tus .mcpack, .mcaddon, .mcworld o .mctemplate'))}</strong>
                <p>${escapeHtml(t('bedrock.dropSub', null, 'Pan-Launcher los guarda en bedrock-packs/ y los abre en Minecraft for Windows automáticamente.'))}</p>
              </div>
              <div class="mods-dropzone-actions">
                <button type="button"
                        class="btn btn-primary btn-sm"
                        data-action="bedrock-import-pick"
                        aria-label="${escapeHtml(t('bedrock.pickPackBtn', null, 'Seleccionar archivo Bedrock'))}"
                        ${bedrock.uploadingPack ? 'disabled' : ''}>
                  <span data-icon="plus"></span> ${escapeHtml(t('bedrock.pickPackBtn', null, 'Seleccionar archivo Bedrock'))}
                </button>
              </div>
            </div>

            ${status.comMojangDir ? `
              <p class="field-hint bedrock-path-hint">
                ${escapeHtml(t('bedrock.comMojangPathLabel', null, 'Ruta com.mojang:'))} <code>${escapeHtml(status.comMojangDir)}</code>
              </p>` : ''}
          </div>
        </section>

        ${note(t('bedrock.note', null, 'Bedrock Edition utiliza la copia oficial de Minecraft for Windows (Microsoft Store) y no es compatible con mods .jar de Java Edition. Los packs .mcpack / .mcaddon se importan de forma nativa.'))}
      </div>`;
  };
})();
