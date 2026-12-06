export type RecommendedAndroidLauncher = 'zalith' | 'pojav' | 'mojo';

export interface DevicePlatformInfo {
  isAndroid: boolean;
  isIOS: boolean;
  isMobile: boolean;
  isTablet: boolean;
  recommendedAndroidLauncher: RecommendedAndroidLauncher;
}

export function detectDevicePlatform(
  userAgent: string,
  maxTouchPoints = 0,
  viewportWidth = 1280
): DevicePlatformInfo {
  const ua = String(userAgent || '').toLowerCase();
  const isAndroid = /android/.test(ua);
  const isIOS = /iphone|ipad|ipod/.test(ua) || (/macintosh/.test(ua) && maxTouchPoints > 1);
  const isMobileUa = isAndroid || isIOS || /mobile|windows phone|silk/.test(ua);
  const isTablet = (isAndroid && !/mobile/.test(ua)) || /ipad/.test(ua) || (viewportWidth >= 600 && viewportWidth <= 1024 && maxTouchPoints > 1);
  const isMobile = isMobileUa || (viewportWidth > 0 && viewportWidth <= 767 && maxTouchPoints > 0);
  return {
    isAndroid,
    isIOS,
    isMobile,
    isTablet,
    recommendedAndroidLauncher: 'zalith',
  };
}

export function sanitizeArchiveEntryName(rawName: unknown, requiredExt: '.jar' | '.zip'): string {
  const raw = String(rawName || '').split(/[\\/]/).pop() || '';
  const stripped = raw
    .replace(/[\x00-\x1f\x7f]/g, '')
    .replace(/[:*?"<>|]/g, '_')
    .replace(/[^A-Za-z0-9._+\-() ]/g, '_')
    .trim()
    .replace(/^\.+/, '');
  const baseStem = stripped.replace(/\.(jar|zip)$/i, '').replace(/\.\.+/g, '.') || 'pack-item';
  const clamped = baseStem.slice(0, 120);
  return `${clamped}${requiredExt}`;
}

export function buildAndroidJvmArgs(ramMb: number, gc: string, mcVersion: string): string {
  const numericRam = Number.isFinite(ramMb) ? Math.trunc(ramMb) : 2048;
  // On Android devices heap over 4096 MB is rarely safe unless high-RAM flagship
  const clampedRam = Math.min(8192, Math.max(1024, numericRam));
  const minRam = Math.min(1024, Math.max(512, Math.floor(clampedRam / 4)));
  const cleanMc = String(mcVersion || '1.21.4').trim();
  const calverMatch = cleanMc.match(/^(\d{2,})\.(\d+)/);
  const semMatch = cleanMc.match(/^1\.(\d+)/);
  const isLegacy = !calverMatch && Boolean(semMatch && Number(semMatch[1]) <= 16);
  const effectiveGc = isLegacy ? 'G1GC' : (gc === 'Shenandoah' ? 'Shenandoah' : 'G1GC');

  const args = [
    `-Xms${minRam}M`,
    `-Xmx${clampedRam}M`,
    effectiveGc === 'Shenandoah' ? '-XX:+UseShenandoahGC' : '-XX:+UseG1GC',
    '-XX:+UnlockExperimentalVMOptions',
    '-XX:G1NewSizePercent=20',
    '-XX:G1ReservePercent=20',
    '-XX:MaxGCPauseMillis=45',
    '-XX:G1HeapRegionSize=32M',
    '-Dminecraft.api.auth.host=https://authserver.mojang.com',
  ];
  return args.join(' ');
}

export interface AndroidPackReadmeOptions {
  lang?: 'es' | 'en';
  mcVersion: string;
  loader: string;
  loaderVersion?: string | null;
  profileName?: string;
  ramMb?: number;
  modFilenames?: string[];
  resourcePackFilenames?: string[];
  modrinthSlugs?: string[];
}

export function buildAndroidPackReadme(opts: AndroidPackReadmeOptions): string {
  const lang = opts.lang === 'en' ? 'en' : 'es';
  const mc = String(opts.mcVersion || '1.21.4').trim();
  const loader = String(opts.loader || 'Fabric').trim();
  const loaderVer = opts.loaderVersion ? ` (${opts.loaderVersion})` : '';
  const profile = String(opts.profileName || 'Pan-Launcher Mobile').trim();
  const ramMb = Number.isFinite(opts.ramMb) ? Math.trunc(Number(opts.ramMb)) : 2048;
  const mods = Array.isArray(opts.modFilenames) ? opts.modFilenames : [];
  const packs = Array.isArray(opts.resourcePackFilenames) ? opts.resourcePackFilenames : [];
  const unresolvedMods = Array.isArray(opts.modrinthSlugs) ? opts.modrinthSlugs : [];

  const isLegacy = /^1\.(?:[0-9]|1[0-2])(?:\.|$)/.test(mc);
  const calver = mc.match(/^(\d{2,})\./);
  const reqJava = calver && Number(calver[1]) >= 26
    ? 25
    : (/^1\.21/.test(mc) || /^1\.20\.[56]/.test(mc))
      ? 21
      : /^1\.(?:1[7-9]|20\.[0-4])/.test(mc)
        ? 17
        : 8;

  if (lang === 'en') {
    return [
      'PAN-LAUNCHER — LAUNCHER-MOBILE FOR ANDROID',
      '==========================================',
      `Profile: ${profile}`,
      `Target Version: Minecraft ${mc} · Loader: ${loader}${loaderVer}`,
      `Recommended Java Runtime in Android Launcher: Java ${reqJava}`,
      `Recommended Android RAM (-Xmx): ${Math.min(4096, Math.max(1024, ramMb))} MB (leave half of phone RAM free)`,
      '',
      'WHAT IS INCLUDED IN launcher-mobile.zip:',
      `- mods/ (${mods.length} .jar file(s))`,
      `- resourcepacks/ (${packs.length} .zip file(s))`,
      '- options.txt (PvP / FPS optimized settings + active resource packs)',
      '- pan-jvm-args.txt (Safe Android JVM memory & GC flags)',
      '- launcher-mobile/app.zip + launcher-mobile-termux.sh (Offline Mobile UI server for Termux)',
      '- INSTALAR_EN_ANDROID.html (Visual step-by-step guide you can open in Chrome)',
      '',
      'COMPATIBLE ANDROID LAUNCHERS (TO RUN MINECRAFT JAVA):',
      '- Zalith Launcher (Recommended, modern Android UI + easy folder access)',
      '- PojavLauncher (Classic open-source Minecraft Java on Android)',
      '- MojoLauncher (Updated Pojav fork supporting Java 21 / 25)',
      '',
      'STEP-BY-STEP INSTALLATION ON ANDROID:',
      '1. Install Zalith Launcher, PojavLauncher, or MojoLauncher on your Android phone.',
      `2. Create a profile for Minecraft ${mc} with ${loader}${loaderVer} and Java ${reqJava}.`,
      '   (If using Minecraft 26.x, make sure Java 25 runtime is selected in launcher settings.)',
      '3. Extract launcher-mobile.zip (with ZArchiver or launcher File Manager) and copy:',
      '   - Path in Zalith / Pojav: Android/data/<launcher>/files/.minecraft/',
      `   - Copy everything inside mods/ (${mods.length} file(s)) -> .minecraft/mods/`,
      `   - Copy everything inside resourcepacks/ (${packs.length} file(s)) -> .minecraft/resourcepacks/`,
      '   - Copy options.txt -> .minecraft/options.txt (applies PvP/FPS tweaks & resource pack priority)',
      '4. Optional: Set renderer to GL4ES (legacy) or MobileGlues / Angle / Zink for 1.21+ / Sodium.',
      isLegacy
        ? '5. Note for MC <= 1.12.2: use Java 8 runtime and G1GC flags from pan-jvm-args.txt.'
        : '5. Copy flags from pan-jvm-args.txt into JVM Arguments if your phone needs smoother frame pacing.',
      '',
      'OPTIONAL TERMUX MOBILE UI:',
      '- Extract launcher-mobile.zip in Termux storage and run: bash launcher-mobile-termux.sh',
      '',
      unresolvedMods.length
        ? `Included Modrinth index / slugs: ${unresolvedMods.join(', ')}`
        : 'All selected packs and configs are ready.',
      '',
    ].join('\n');
  }

  return [
    'PAN-LAUNCHER — LAUNCHER-MOBILE PARA ANDROID',
    '===========================================',
    `Perfil: ${profile}`,
    `Versión objetivo: Minecraft ${mc} · Cargador: ${loader}${loaderVer}`,
    `Java recomendado en tu app Android: Java ${reqJava}`,
    `RAM recomendada en móvil (-Xmx): ${Math.min(4096, Math.max(1024, ramMb))} MB (deja al menos la mitad de RAM libre para Android)`,
    '',
    'QUÉ INCLUYE launcher-mobile.zip:',
    `- mods/ (${mods.length} archivo(s) .jar)`,
    `- resourcepacks/ (${packs.length} archivo(s) .zip)`,
    '- options.txt (Ajustes PvP / FPS optimizados y resource packs activados)',
    '- pan-jvm-args.txt (Flags JVM seguros para memoria móvil)',
    '- launcher-mobile/app.zip + launcher-mobile-termux.sh (Interfaz local para Termux en Android)',
    '- INSTALAR_EN_ANDROID.html (Guía visual para abrir directo desde el móvil)',
    '',
    'LAUNCHERS COMPATIBLES EN ANDROID (PARA EJECUTAR MINECRAFT JAVA):',
    '- Zalith Launcher (Recomendado: interfaz moderna y fácil acceso a carpetas en Android 11–15)',
    '- PojavLauncher (Clásico para abrir Minecraft Java Edition en Android)',
    '- MojoLauncher (Fork actualizado de Pojav compatible con Java 21 / 25)',
    '',
    'CÓMO INSTALAR PASO A PASO EN TU MÓVIL ANDROID:',
    '1. Instala Zalith Launcher, PojavLauncher o MojoLauncher en tu Android.',
    `2. Crea un perfil de Minecraft ${mc} con ${loader}${loaderVer} y selecciona Java ${reqJava}.`,
    '   (Si juegas en Minecraft 26.x, asegúrate de instalar/elegir el runtime Java 25 en ajustes del launcher Android.)',
    '3. Descomprime launcher-mobile.zip (con ZArchiver o el gestor de archivos del launcher) y copia:',
    '   - Ruta habitual: Android/data/<package-del-launcher>/files/.minecraft/',
    `   - Carpeta mods/ (${mods.length} archivo(s) .jar) -> .minecraft/mods/`,
    `   - Carpeta resourcepacks/ (${packs.length} archivo(s) .zip) -> .minecraft/resourcepacks/`,
    '   - Archivo options.txt -> .minecraft/options.txt (activa tus Resource Packs y ajustes PvP / Ultra FPS)',
    '4. Renderer recomendado en Android:',
    '   - Para Sodium / 1.20.5–26.x: usa MobileGlues (recomendado) o Angle/Zink.',
    '   - Para versiones antiguas (1.8.9 / 1.12.2): usa Holy GL4ES + Java 8.',
    isLegacy
      ? '5. Nota para MC <= 1.12.2: usa Java 8 y los flags G1GC de pan-jvm-args.txt.'
      : '5. Si quieres más estabilidad de FPS, pega el contenido de pan-jvm-args.txt en Argumentos JVM.',
    '',
    'INTERFAZ LOCAL EN TERMUX (OPCIONAL):',
    '- Si usas Termux en Android, descomprime el ZIP y ejecuta: bash launcher-mobile-termux.sh',
    '',
    unresolvedMods.length
      ? `Mods incluidos / indexados desde Modrinth: ${unresolvedMods.join(', ')}`
      : 'Todos tus packs, mods y ajustes están listos para usar.',
    '',
  ].join('\n');
}

export function buildAndroidMobileTermuxSh(buildVersion = '1.0.0'): string {
  const safeVersion = String(buildVersion || '1.0.0').replace(/[^a-zA-Z0-9._-]/g, '') || '1.0.0';
  return [
    '#!/usr/bin/env bash',
    'set -euo pipefail',
    'SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"',
    'PORT="${PAN_PORT:-41735}"',
    'APP_HOME="${HOME}/.local/share/pan-launcher-mobile"',
    'APP_DIR="${APP_HOME}/app"',
    `PKG_VER="${safeVersion}"`,
    'URL="http://127.0.0.1:${PORT}/"',
    'mkdir -p "${APP_HOME}" "${APP_DIR}"',
    '',
    'if ! command -v python3 >/dev/null 2>&1; then',
    '  if command -v pkg >/dev/null 2>&1; then',
    '    echo "Instalando python en Termux..."',
    '    pkg install -y python || true',
    '  fi',
    'fi',
    'if ! command -v python3 >/dev/null 2>&1; then',
    '  echo "Python 3 es necesario para iniciar launcher-mobile en Termux (ejecuta: pkg install python)." >&2',
    '  exit 1',
    'fi',
    '',
    'APP_ZIP="${SCRIPT_DIR}/launcher-mobile/app.zip"',
    'VER_FILE="${APP_HOME}/version.txt"',
    'CUR_VER=""',
    '[ -f "${VER_FILE}" ] && CUR_VER="$(cat "${VER_FILE}")"',
    'if [ -f "${APP_ZIP}" ] && { [ ! -f "${APP_DIR}/index.html" ] || [ "${CUR_VER}" != "${PKG_VER}" ]; }; then',
    '  rm -rf "${APP_DIR}" && mkdir -p "${APP_DIR}"',
    '  python3 -m zipfile -e "${APP_ZIP}" "${APP_DIR}"',
    '  printf "%s" "${PKG_VER}" > "${VER_FILE}"',
    'fi',
    '',
    'echo "================================================"',
    'echo " Pan-Launcher Mobile (launcher-mobile)"',
    'echo " Web local: ${URL}"',
    'echo " Mods incluidos: ${SCRIPT_DIR}/mods"',
    'echo " Resource Packs: ${SCRIPT_DIR}/resourcepacks"',
    'echo "================================================"',
    '',
    'for mc_base in \\',
    '  "${HOME}/storage/shared/Android/data/movtery.zalithlauncher/files/.minecraft" \\',
    '  "${HOME}/storage/shared/Android/data/net.kdt.pojavlaunch/files/.minecraft" \\',
    '  "/sdcard/Android/data/movtery.zalithlauncher/files/.minecraft" \\',
    '  "/sdcard/Android/data/net.kdt.pojavlaunch/files/.minecraft"; do',
    '  if [ -d "${mc_base}" ] && [ -w "${mc_base}" ]; then',
    '    mkdir -p "${mc_base}/mods" "${mc_base}/resourcepacks" 2>/dev/null || true',
    '    cp -f "${SCRIPT_DIR}/mods/"*.jar "${mc_base}/mods/" 2>/dev/null || true',
    '    cp -f "${SCRIPT_DIR}/resourcepacks/"*.zip "${mc_base}/resourcepacks/" 2>/dev/null || true',
    '    echo "Packs sincronizados en: ${mc_base}"',
    '    break',
    '  fi',
    'done',
    '',
    'if [ -f "${APP_DIR}/index.html" ]; then',
    '  if command -v termux-open-url >/dev/null 2>&1; then',
    '    (sleep 1.2 && termux-open-url "${URL}") >/dev/null 2>&1 &',
    '  elif command -v am >/dev/null 2>&1; then',
    '    (sleep 1.2 && am start -a android.intent.action.VIEW -d "${URL}" >/dev/null 2>&1) &',
    '  fi',
    '  exec python3 -m http.server "${PORT}" --bind 127.0.0.1 --directory "${APP_DIR}"',
    'else',
    '  echo "Abre INSTALAR_EN_ANDROID.html o copia mods/, resourcepacks/ y options.txt a Zalith/PojavLauncher."',
    'fi',
    '',
  ].join('\n');
}

export function buildAndroidInstallGuideHtml(opts: AndroidPackReadmeOptions): string {
  const lang = opts.lang === 'en' ? 'en' : 'es';
  const esc = (s: string) =>
    String(s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  const mc = String(opts.mcVersion || '1.21.4').trim();
  const loader = String(opts.loader || 'Fabric').trim();
  const loaderVer = opts.loaderVersion ? ` ${opts.loaderVersion}` : '';
  const profile = String(opts.profileName || 'Pan-Launcher Mobile').trim();
  const ramMb = Number.isFinite(opts.ramMb) ? Math.min(4096, Math.max(1024, Math.trunc(Number(opts.ramMb)))) : 2048;
  const mods = Array.isArray(opts.modFilenames) ? opts.modFilenames : [];
  const packs = Array.isArray(opts.resourcePackFilenames) ? opts.resourcePackFilenames : [];
  const calver = mc.match(/^(\d{2,})\./);
  const reqJava = calver && Number(calver[1]) >= 26
    ? 25
    : (/^1\.21/.test(mc) || /^1\.20\.[56]/.test(mc))
      ? 21
      : /^1\.(?:1[7-9]|20\.[0-4])/.test(mc)
        ? 17
        : 8;
  const isEn = lang === 'en';
  const jvmArgs = buildAndroidJvmArgs(ramMb, 'G1GC', mc);

  return [
    '<!doctype html>',
    `<html lang="${lang}">`,
    '<head>',
    '  <meta charset="utf-8">',
    '  <meta name="viewport" content="width=device-width, initial-scale=1">',
    `  <title>${isEn ? 'Pan-Launcher Mobile — Android Setup' : 'Pan-Launcher Mobile — Guía Android'}</title>`,
    '  <style>',
    '    body{margin:0;padding:18px;background:#0c0907;color:#f7efe4;font-family:system-ui,-apple-system,sans-serif;line-height:1.55}',
    '    .wrap{max-width:680px;margin:0 auto;display:grid;gap:14px}',
    '    .card{padding:16px;border:1px solid rgba(240,178,58,.28);border-radius:14px;background:#16100a}',
    '    h1,h2{margin:0 0 8px;color:#fff8eb}',
    '    h1{font-size:22px}h2{font-size:16px;color:#f7c754}',
    '    .pill{display:inline-block;padding:4px 10px;border-radius:999px;background:rgba(240,178,58,.16);border:1px solid rgba(240,178,58,.4);color:#ffd166;font-size:12px;font-weight:700;margin-bottom:8px}',
    '    code{display:inline-block;padding:2px 6px;border-radius:6px;background:rgba(0,0,0,.45);color:#ffd166;font-family:ui-monospace,monospace;font-size:12px;word-break:break-all}',
    '    pre{margin:8px 0 0;padding:10px;border-radius:10px;background:#090604;border:1px solid rgba(255,255,255,.1);color:#f7efe4;overflow-x:auto;font-size:12px}',
    '    ul,ol{margin:8px 0 0;padding-left:20px;display:grid;gap:6px}',
    '    .meta{display:grid;grid-template-columns:repeat(auto-fit,minmax(145px,1fr));gap:8px;margin-top:8px}',
    '    .stat{padding:10px;border-radius:10px;background:rgba(255,255,255,.03);border:1px solid rgba(255,255,255,.08)}',
    '    .stat small{display:block;color:#b8a590;font-size:11px;text-transform:uppercase}',
    '    .stat strong{font-size:14px;color:#fff}',
    '  </style>',
    '</head>',
    '<body>',
    '  <main class="wrap">',
    '    <section class="card">',
    '      <span class="pill">PAN-LAUNCHER · LAUNCHER-MOBILE</span>',
    `      <h1>${esc(profile)}</h1>`,
    `      <p>${isEn ? 'Everything inside this launcher-mobile package is configured for Android Minecraft Java.' : 'Todo dentro de este paquete launcher-mobile está preparado para jugar Minecraft Java en Android.'}</p>`,
    '      <div class="meta">',
    `        <div class="stat"><small>${isEn ? 'Version' : 'Versión'}</small><strong>Minecraft ${esc(mc)}</strong></div>`,
    `        <div class="stat"><small>Loader</small><strong>${esc(loader + loaderVer)}</strong></div>`,
    `        <div class="stat"><small>Java Runtime</small><strong>Java ${reqJava}</strong></div>`,
    `        <div class="stat"><small>RAM (-Xmx)</small><strong>${ramMb} MB</strong></div>`,
    '      </div>',
    '    </section>',
    '    <section class="card">',
    `      <h2>${isEn ? '1. Install Android Minecraft Java Engine' : '1. App necesaria en Android para abrir el juego'}</h2>`,
    `      <p>${isEn ? 'Android web browsers cannot run desktop OpenGL/LWJGL natively. Use one of these free open-source Android launchers:' : 'El navegador de Android no puede ejecutar OpenGL de escritorio por sí solo. Usa uno de estos launchers gratuitos en tu móvil:'}</p>`,
    '      <ul>',
    `        <li><strong>Zalith Launcher</strong> (${isEn ? 'Recommended · Android 11–15 friendly' : 'Recomendado · muy fácil en Android 11–15'})</li>`,
    '        <li><strong>PojavLauncher</strong></li>',
    `        <li><strong>MojoLauncher</strong> (${isEn ? 'Supports Java 21 / 25 for 26.x' : 'Compatible con Java 21 / 25 para 26.x'})</li>`,
    '      </ul>',
    '    </section>',
    '    <section class="card">',
    `      <h2>${isEn ? '2. Copy your files into .minecraft' : '2. Copia tus carpetas dentro de .minecraft'}</h2>`,
    '      <ol>',
    `        <li>${isEn ? 'Create a profile in Zalith/Pojav/Mojo for' : 'Crea un perfil en Zalith/Pojav/Mojo para'} <code>Minecraft ${esc(mc)} · ${esc(loader)} · Java ${reqJava}</code>.</li>`,
    `        <li>${isEn ? 'Copy' : 'Copia'} <code>mods/</code> (${mods.length} ${isEn ? 'file(s)' : 'archivo(s)'}) → <code>.minecraft/mods/</code></li>`,
    `        <li>${isEn ? 'Copy' : 'Copia'} <code>resourcepacks/</code> (${packs.length} ${isEn ? 'file(s)' : 'archivo(s)'}) → <code>.minecraft/resourcepacks/</code></li>`,
    `        <li>${isEn ? 'Copy' : 'Copia'} <code>options.txt</code> → <code>.minecraft/options.txt</code></li>`,
    '      </ol>',
    `      <p>${isEn ? 'Typical path:' : 'Ruta habitual en Android:'} <code>Android/data/movtery.zalithlauncher/files/.minecraft/</code></p>`,
    '    </section>',
    '    <section class="card">',
    `      <h2>${isEn ? '3. JVM Arguments & Optional Termux UI' : '3. Flags JVM y Modo Termux (opcional)'}</h2>`,
    `      <p>${isEn ? 'Paste these safe mobile JVM flags into launcher settings:' : 'Pega estos flags móviles seguros en Ajustes JVM de tu launcher Android:'}</p>`,
    `      <pre>${esc(jvmArgs)}</pre>`,
    `      <p style="margin-top:10px">${isEn ? 'Or run the offline Pan-Launcher Mobile web UI inside Termux:' : 'O abre la interfaz offline de Pan-Launcher Mobile en Termux ejecutando:'}</p>`,
    '      <pre>bash launcher-mobile-termux.sh</pre>',
    '    </section>',
    '  </main>',
    '</body>',
    '</html>',
  ].join('\n');
}

export function validateApkExternalUrl(raw: string | undefined | null): string | null {
  const value = String(raw || '').trim();
  if (!value) return null;
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    return null;
  }
  if (parsed.username || parsed.password) return null;
  const isLocalHttp =
    parsed.protocol === 'http:' && (parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost');
  if (parsed.protocol !== 'https:' && !isLocalHttp) return null;
  if (!parsed.pathname.toLowerCase().endsWith('.apk')) return null;
  return parsed.toString();
}

export function isValidApkArchive(buf: Buffer | Uint8Array | null | undefined): boolean {
  if (!buf || buf.length < 22) return false;
  if (buf[0] !== 0x50 || buf[1] !== 0x4b || buf[2] !== 0x03 || buf[3] !== 0x04) {
    return false;
  }
  const view = Buffer.isBuffer(buf) ? buf : Buffer.from(buf.buffer, buf.byteOffset, buf.byteLength);
  return view.includes('AndroidManifest.xml');
}

