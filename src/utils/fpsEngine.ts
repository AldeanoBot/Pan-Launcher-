import type {
  ClientProfile,
  HardwareTier,
  JvmConfig,
  NetworkConfig,
  PerfMod,
  PerformanceEstimate,
  VideoSettings,
  AccountProfile,
  PanClientSettings,
} from '../types/client';

const HARDWARE_BASELINE_FPS: Record<HardwareTier, number> = {
  low: 42,
  mid: 102,
  high: 195,
};

export function detectModConflicts(
  mods: PerfMod[]
): Array<{ modA: string; modB: string; label: string }> {
  const enabledMods = mods.filter((m) => m.enabled);
  const enabledMap = new Map(enabledMods.map((m) => [m.id, m]));
  const seen = new Set<string>();
  const conflicts: Array<{ modA: string; modB: string; label: string }> = [];

  for (const mod of enabledMods) {
    for (const targetId of mod.conflictsWith) {
      const other = enabledMap.get(targetId);
      if (other) {
        const pairKey = [mod.id, other.id].sort().join('::');
        if (!seen.has(pairKey)) {
          seen.add(pairKey);
          conflicts.push({
            modA: mod.id,
            modB: other.id,
            label: `${mod.name} es incompatible con ${other.name}`,
          });
        }
      }
    }
  }

  return conflicts;
}

export function estimatePerformance(
  mods: PerfMod[],
  video: VideoSettings,
  jvm: JvmConfig,
  hardwareTier: HardwareTier
): PerformanceEstimate {
  const baseHardwareFps = HARDWARE_BASELINE_FPS[hardwareTier];

  // Video load penalty/bonus relative to Minecraft default (12 chunks, fancy, smooth lighting on)
  const chunkFactor = Math.max(0.45, Math.min(2.1, 12 / Math.max(2, video.renderDistance)));
  const graphicsMultiplier =
    video.graphicsMode === 'fast' ? 1.14 : video.graphicsMode === 'fancy' ? 1.0 : 0.74;
  const smoothLightingMultiplier = video.smoothLighting ? 0.95 : 1.04;
  const shadowMultiplier = video.entityShadows ? 0.94 : 1.03;
  const particleMultiplier =
    video.particles === 'minimal' ? 1.06 : video.particles === 'decreased' ? 1.02 : 0.95;
  const cloudsMultiplier = video.clouds === 'off' ? 1.03 : video.clouds === 'fast' ? 1.0 : 0.94;
  const biomeMultiplier =
    video.biomeBlend <= 0 ? 1.05 : video.biomeBlend <= 1 ? 1.03 : Math.max(0.88, 1 - video.biomeBlend * 0.015);
  const entityDistMultiplier = Math.max(0.84, Math.min(1.16, 100 / Math.max(50, video.entityDistanceScaling)));
  const extraEffectsMultiplier =
    (video.mipmapZero ? 1.06 : 1.0) *
    (video.disableVisualEffects ? 1.05 : 1.0) *
    (video.viewBobbing === false ? 1.01 : 1.0);

  const rawVideoMultiplier =
    chunkFactor *
    graphicsMultiplier *
    smoothLightingMultiplier *
    shadowMultiplier *
    particleMultiplier *
    cloudsMultiplier *
    biomeMultiplier *
    entityDistMultiplier *
    extraEffectsMultiplier;
  const videoMultiplier = Math.pow(rawVideoMultiplier, 0.58);

  const vanillaFps = Math.max(
    18,
    Math.round(baseHardwareFps * Math.min(1.15, Math.max(0.55, chunkFactor * (video.graphicsMode === 'fab' ? 0.75 : 1))))
  );

  const enabledMods = mods.filter((m) => m.enabled);
  const conflicts = detectModConflicts(mods);

  // Calibrated saturation curve matching real multi-mod + Pan Client benchmarks (capable of 1000+ FPS on strong GPUs)
  let rawModBoostSum = 0;
  let ramSavedMb = 0;

  for (const mod of enabledMods) {
    rawModBoostSum += mod.fpsBoostPercent / 100;
    ramSavedMb += mod.ramSavedMb;
  }
  const modMultiplier = 1 + rawModBoostSum / (1 + rawModBoostSum * 0.14);

  // JVM GC & Memory optimization boost
  const gcBonus = jvm.gc === 'ZGC' ? 1.08 : jvm.gc === 'Shenandoah' ? 1.06 : 1.03;
  const ramBonus = jvm.ramGb >= 4 && jvm.ramGb <= 10 ? 1.03 : jvm.ramGb > 12 ? 0.98 : 0.95;
  const preTouchBonus = jvm.alwaysPreTouch ? 1.02 : 1.0;

  // Conflict penalty if incompatible mods are both enabled
  const conflictPenalty = conflicts.length > 0 ? Math.max(0.4, 1 - conflicts.length * 0.25) : 1.0;

  let rawFps = Math.round(
    baseHardwareFps * videoMultiplier * modMultiplier * gcBonus * ramBonus * preTouchBonus * conflictPenalty
  );

  if (video.vsync) {
    rawFps = Math.min(rawFps, 60);
  } else if (video.maxFps < 260) {
    rawFps = Math.min(rawFps, video.maxFps);
  }

  const estimatedFps = Math.max(15, rawFps);
  const fpsGainPercent = Math.round(((estimatedFps - vanillaFps) / Math.max(1, vanillaFps)) * 100);
  const vanillaFrameTimeMs = Number((1000 / Math.max(1, vanillaFps)).toFixed(1));
  const frameTimeMs = Number((1000 / Math.max(1, estimatedFps)).toFixed(1));

  return {
    vanillaFps,
    estimatedFps,
    fpsGainPercent,
    vanillaFrameTimeMs,
    frameTimeMs,
    ramSavedMb,
    activeModsCount: enabledMods.length,
    conflicts,
  };
}

export function resolveJavaMajorFromVersion(versionOrMajor?: string | number): number | null {
  if (typeof versionOrMajor === 'number' && Number.isFinite(versionOrMajor)) {
    return Math.round(versionOrMajor);
  }
  const id = String(versionOrMajor || '').trim();
  if (!id) return null;
  const calver = id.match(/^(\d{2,})\.(\d+)(?:\.(\d+))?/);
  if (calver && Number(calver[1]) >= 26) return 25;
  const snap = id.match(/^(\d{2})w(\d{2})/);
  if (snap) {
    const yr = Number(snap[1]);
    const wk = Number(snap[2]);
    if (yr >= 26) return 25;
    if (yr > 24 || (yr === 24 && wk >= 14)) return 21;
    return yr >= 21 ? 17 : 8;
  }
  const sem = id.match(/1\.(\d+)(?:\.(\d+))?/);
  if (sem) {
    const minor = Number(sem[1]);
    const patch = Number(sem[2] || 0);
    if (minor >= 21 || (minor === 20 && patch >= 5)) return 21;
    return minor >= 17 ? 17 : 8;
  }
  return 21;
}

export function generateJvmArgs(jvm: JvmConfig, mcVersionOrJavaMajor?: string | number): string[] {
  const ramMb = Math.max(1024, Math.round(jvm.ramGb * 1024));
  const args: string[] = [`-Xms${ramMb}M`, `-Xmx${ramMb}M`];
  const javaMajor = resolveJavaMajorFromVersion(mcVersionOrJavaMajor);
  const useSafeG1 = javaMajor !== null && javaMajor < 21 && jvm.gc === 'ZGC';

  const activeGc = jvm.gc === 'ZGC' && !useSafeG1 ? 'ZGC' : jvm.gc === 'Shenandoah' && (javaMajor === null || javaMajor >= 17) ? 'Shenandoah' : 'G1GC';

  if (activeGc === 'ZGC') {
    args.push('-XX:+UseZGC');
    if (javaMajor === null || javaMajor < 24) {
      args.push('-XX:+ZGenerational');
    }
  } else if (activeGc === 'Shenandoah') {
    args.push('-XX:+UseShenandoahGC', '-XX:ShenandoahGCHeuristics=compact');
  } else {
    args.push(
      '-XX:+UseG1GC',
      '-XX:+UnlockExperimentalVMOptions',
      '-XX:G1NewSizePercent=20',
      '-XX:G1ReservePercent=20',
      '-XX:MaxGCPauseMillis=35',
      '-XX:G1HeapRegionSize=32M'
    );
  }

  if (jvm.alwaysPreTouch && activeGc !== 'ZGC') {
    args.push('-XX:+AlwaysPreTouch');
  }
  if (jvm.stringDeduplication && activeGc !== 'ZGC') {
    args.push('-XX:+UseStringDeduplication');
  }

  args.push(
    `-XX:ConcGCThreads=${Math.max(1, Math.min(8, jvm.parallelThreads))}`,
    '-XX:+ExplicitGCInvokesConcurrent',
    '-XX:+PerfDisableSharedMem',
    '-Djdk.nio.maxCachedBufferSize=262144',
    '-Dfml.readTimeout=90'
  );

  if (jvm.customArgs.trim()) {
    const extra = jvm.customArgs
      .trim()
      .split(/\s+/)
      .filter(Boolean);
    args.push(...extra);
  }

  return args;
}

export function generateOptionsTxt(video: VideoSettings, network: NetworkConfig): string {
  const graphicsNum = video.graphicsMode === 'fast' ? 0 : video.graphicsMode === 'fancy' ? 1 : 2;
  const particlesNum = video.particles === 'all' ? 0 : video.particles === 'decreased' ? 1 : 2;
  const cloudsStr = video.clouds === 'off' ? 'false' : video.clouds === 'fast' ? '"fast"' : '"true"';

  return [
    '# Pan-Launcher - Configuracion Ultra FPS generada automaticamente',
    `renderDistance:${video.renderDistance}`,
    `simulationDistance:${Math.max(5, Number(video.simulationDistance) || 5)}`,
    `maxFps:${video.maxFps >= 260 ? 260 : video.maxFps}`,
    `graphicsMode:${graphicsNum}`,
    `ao:${video.smoothLighting ? 'true' : 'false'}`,
    `entityShadows:${video.entityShadows ? 'true' : 'false'}`,
    `particles:${particlesNum}`,
    `renderClouds:${cloudsStr}`,
    `enableVsync:${video.vsync ? 'true' : 'false'}`,
    `biomeBlendRadius:${video.biomeBlend}`,
    `entityDistanceScaling:${(video.entityDistanceScaling / 100).toFixed(2)}`,
    `gamma:${video.fullbright ? '10.0' : '1.0'}`,
    `bobView:${video.viewBobbing === false ? 'false' : 'true'}`,
    `mipmapLevels:${video.mipmapZero ? 0 : 4}`,
    ...(video.disableVisualEffects
      ? [
          'menuBackgroundBlurriness:0',
          'glintSpeed:0.0',
          'glintStrength:0.0',
          'screenEffectScale:0.0',
          'fovEffectScale:0.0',
          'darknessEffectScale:0.0',
          'damageTiltStrength:0.0',
        ]
      : [
          'menuBackgroundBlurriness:5',
          'glintSpeed:0.5',
          'glintStrength:0.75',
          'screenEffectScale:1.0',
          'fovEffectScale:1.0',
          'darknessEffectScale:1.0',
          'damageTiltStrength:1.0',
        ]),
    `rawMouseInput:true`,
    `skipMultiplayerWarning:true`,
    `snooperEnabled:${network.disableTelemetry ? 'false' : 'true'}`,
  ].join('\n');
}

export const MUSIC_SERVICES = [
  { id: 'auto', name: 'Auto (Reproductor activo)', webUrl: 'https://open.spotify.com/', nativeUri: '' },
  { id: 'spotify', name: 'Spotify', webUrl: 'https://open.spotify.com/', nativeUri: 'spotify:' },
  { id: 'ytmusic', name: 'YouTube Music', webUrl: 'https://music.youtube.com/', nativeUri: 'https://music.youtube.com/' },
  { id: 'applemusic', name: 'Apple Music', webUrl: 'https://music.apple.com/', nativeUri: 'music://' },
  { id: 'amazonmusic', name: 'Amazon Music', webUrl: 'https://music.amazon.com/', nativeUri: 'https://music.amazon.com/' },
] as const;

export function normalizeMusicService(raw: unknown): 'auto' | 'spotify' | 'ytmusic' | 'applemusic' | 'amazonmusic' {
  const val = String(raw || '').trim().toLowerCase();
  if (val === 'spotify' || val === 'ytmusic' || val === 'applemusic' || val === 'amazonmusic') {
    return val;
  }
  return 'auto';
}

export function sanitizeMusicUrl(raw: unknown, service: unknown = 'auto'): string {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return '';
  if (/[\r\n"'<>`\\|;&$]/.test(trimmed)) return '';
  if (/^spotify:[a-z0-9:_-]+$/i.test(trimmed)) return trimmed;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:') return '';
    const host = parsed.hostname.toLowerCase();
    const allowed = [
      'open.spotify.com',
      'play.spotify.com',
      'music.youtube.com',
      'www.youtube.com',
      'youtu.be',
      'music.apple.com',
      'music.amazon.com',
      'music.amazon.es',
      'music.amazon.co.uk',
      'music.amazon.de',
      'music.amazon.fr',
      'music.amazon.ca',
      'music.amazon.jp',
      'music.amazon.com.mx',
    ];
    const ok = allowed.some((h) => host === h || host.endsWith(`.${h}`));
    return ok ? parsed.toString() : '';
  } catch {
    void service;
    return '';
  }
}

export function generatePanClientJson(raw?: Partial<PanClientSettings> | null): string {
  const src = raw && typeof raw === 'object' ? raw : {};
  const clamp = (val: unknown, min: number, max: number, fallback: number): number => {
    const n = Number(val);
    return Number.isFinite(n) ? Math.max(min, Math.min(max, Math.round(n))) : fallback;
  };
  const service = normalizeMusicService(src.musicService);
  const cfg: PanClientSettings = {
    enabled: typeof src.enabled === 'boolean' ? src.enabled : true,
    menuKeyCode: Number.isFinite(Number(src.menuKeyCode)) ? Number(src.menuKeyCode) : 340,
    menuKeyName: String(src.menuKeyName || 'key.keyboard.left.shift'),
    musicKeyCode: Number.isFinite(Number(src.musicKeyCode)) ? Number(src.musicKeyCode) : 344,
    musicKeyName: String(src.musicKeyName || 'key.keyboard.right.shift'),
    musicService: service,
    musicPlaylistUrl: sanitizeMusicUrl(src.musicPlaylistUrl, service),
    showMusicHud: typeof src.showMusicHud === 'boolean' ? src.showMusicHud : true,
    particleCulling: typeof src.particleCulling === 'boolean' ? src.particleCulling : true,
    particleDensityPercent: clamp(src.particleDensityPercent, 10, 100, 35),
    entityCulling: typeof src.entityCulling === 'boolean' ? src.entityCulling : true,
    entityMaxDistance: clamp(src.entityMaxDistance, 24, 128, 64),
    blockEntityCulling: typeof src.blockEntityCulling === 'boolean' ? src.blockEntityCulling : true,
    blockEntityMaxDistance: clamp(src.blockEntityMaxDistance, 20, 96, 48),
    fastMath: typeof src.fastMath === 'boolean' ? src.fastMath : true,
    lightmapThrottle: typeof src.lightmapThrottle === 'boolean' ? src.lightmapThrottle : true,
    distantItemCulling: typeof src.distantItemCulling === 'boolean' ? src.distantItemCulling : true,
    entityShadowDisable: typeof src.entityShadowDisable === 'boolean' ? src.entityShadowDisable : true,
    fastHudBatching: typeof src.fastHudBatching === 'boolean' ? src.fastHudBatching : true,
    unfocusedFpsCap: clamp(src.unfocusedFpsCap, 0, 60, 15),
    showFpsHud: typeof src.showFpsHud === 'boolean' ? src.showFpsHud : true,
    showFrametimeHud: typeof src.showFrametimeHud === 'boolean' ? src.showFrametimeHud : true,
    showCoordsHud: typeof src.showCoordsHud === 'boolean' ? src.showCoordsHud : false,
    toggleSprint: typeof src.toggleSprint === 'boolean' ? src.toggleSprint : true,
  };
  return JSON.stringify(cfg, null, 2);
}

export interface ResolvedModFile {
  id: string;
  name: string;
  filename: string;
  url: string;
  sha512?: string;
  sha1?: string;
  size?: number;
}

export function generateWindowsInstallerPs1(
  profile: ClientProfile,
  resolvedMods: ResolvedModFile[],
  serverIp?: string
): string {
  const jvmFlags = generateJvmArgs(profile.jvm, profile.mcVersion).join(' ');
  const optionsTxt = generateOptionsTxt(profile.video, profile.network);
  const modLines =
    resolvedMods.length > 0
      ? resolvedMods
          .map(
            (m) =>
              `Write-Host "Descargando ${m.name}..." -ForegroundColor Cyan\nInvoke-WebRequest -Uri "${m.url}" -OutFile (Join-Path $modsDir "${m.filename}")`
          )
          .join('\r\n')
      : '# Usa el archivo .mrpack si no hay URLs directas';

  return [
    '# Instalador automatico Pan-Launcher para Windows',
    '$ErrorActionPreference = "Stop"',
    '$mcDir = Join-Path $env:APPDATA ".minecraft"',
    '$modsDir = Join-Path $mcDir "mods"',
    'if (!(Test-Path $mcDir)) { New-Item -ItemType Directory -Path $mcDir -Force | Out-Null }',
    'if (!(Test-Path $modsDir)) { New-Item -ItemType Directory -Path $modsDir -Force | Out-Null }',
    '',
    'Write-Host "=== Instalando Pan-Launcher (' + profile.mcVersion + ' / ' + profile.loader + ') ===" -ForegroundColor Green',
    '',
    '$optionsContent = @"',
    optionsTxt,
    '"@',
    'Set-Content -Path (Join-Path $mcDir "options.txt") -Value $optionsContent -Encoding UTF8',
    'Write-Host "options.txt optimizado guardado en $mcDir" -ForegroundColor Green',
    '',
    modLines,
    '',
    'Write-Host ""',
    'Write-Host "Listo! Perfil ' + profile.mcVersion + ' (' + profile.loader + ') configurado con Argumentos JVM de Pan-Launcher:" -ForegroundColor Yellow',
    `Write-Host '${jvmFlags}' -ForegroundColor White`,
    serverIp ? `Write-Host "IP de servidor seleccionada: ${serverIp}" -ForegroundColor Cyan` : '',
    'Read-Host "Pulsa Enter para salir"',
  ]
    .filter((line) => line !== undefined)
    .join('\r\n');
}

export function generateUnixInstallerSh(
  profile: ClientProfile,
  resolvedMods: ResolvedModFile[]
): string {
  const jvmFlags = generateJvmArgs(profile.jvm, profile.mcVersion).join(' ');
  const optionsTxt = generateOptionsTxt(profile.video, profile.network);
  const modLines =
    resolvedMods.length > 0
      ? resolvedMods
          .map(
            (m) =>
              `echo "Descargando ${m.name}..."\ncurl -fsSL "${m.url}" -o "$MODS_DIR/${m.filename}"`
          )
          .join('\n')
      : '# Usa el archivo .mrpack si no hay mods directos';

  return [
    '#!/usr/bin/env bash',
    `# Instalador automatico Pan-Launcher (${profile.mcVersion} / ${profile.loader})`,
    'set -euo pipefail',
    'if [[ "$OSTYPE" == "darwin"* ]]; then',
    '  MC_DIR="$HOME/Library/Application Support/minecraft"',
    'else',
    '  MC_DIR="$HOME/.minecraft"',
    'fi',
    'MODS_DIR="$MC_DIR/mods"',
    'mkdir -p "$MODS_DIR"',
    '',
    'cat << \'EOF\' > "$MC_DIR/options.txt"',
    optionsTxt,
    'EOF',
    'echo "options.txt optimizado guardado en $MC_DIR/options.txt"',
    '',
    modLines,
    '',
    'echo ""',
    `echo "Listo! Argumentos JVM de Pan-Launcher (${profile.mcVersion} / ${profile.loader}):"`,
    `echo "${jvmFlags}"`,
  ].join('\n');
}

export function generateWindowsBatLauncher(appUrl: string): string {
  const safeUrl = appUrl.replace(/[^a-zA-Z0-9:/._?=&%-]/g, '') || 'http://localhost:3000';
  return [
    '@echo off',
    'chcp 65001 >nul',
    'title Pan-Launcher - Cliente PC',
    `set "PAN_URL=${safeUrl}"`,
    'echo Iniciando Pan-Launcher en modo ventana de escritorio...',
    '',
    'if exist "%ProgramFiles(x86)%\\Microsoft\\Edge\\Application\\msedge.exe" (',
    '  start "" "%ProgramFiles(x86)%\\Microsoft\\Edge\\Application\\msedge.exe" --app="%PAN_URL%"',
    '  exit /b',
    ')',
    'if exist "%ProgramFiles%\\Microsoft\\Edge\\Application\\msedge.exe" (',
    '  start "" "%ProgramFiles%\\Microsoft\\Edge\\Application\\msedge.exe" --app="%PAN_URL%"',
    '  exit /b',
    ')',
    'if exist "%ProgramFiles%\\Google\\Chrome\\Application\\chrome.exe" (',
    '  start "" "%ProgramFiles%\\Google\\Chrome\\Application\\chrome.exe" --app="%PAN_URL%"',
    '  exit /b',
    ')',
    'if exist "%ProgramFiles(x86)%\\Google\\Chrome\\Application\\chrome.exe" (',
    '  start "" "%ProgramFiles(x86)%\\Google\\Chrome\\Application\\chrome.exe" --app="%PAN_URL%"',
    '  exit /b',
    ')',
    'if exist "%LocalAppData%\\Google\\Chrome\\Application\\chrome.exe" (',
    '  start "" "%LocalAppData%\\Google\\Chrome\\Application\\chrome.exe" --app="%PAN_URL%"',
    '  exit /b',
    ')',
    'if exist "%ProgramFiles%\\BraveSoftware\\Brave-Browser\\Application\\brave.exe" (',
    '  start "" "%ProgramFiles%\\BraveSoftware\\Brave-Browser\\Application\\brave.exe" --app="%PAN_URL%"',
    '  exit /b',
    ')',
    'start "" "%PAN_URL%"',
  ].join('\r\n');
}

export function generateMacLinuxDesktopLauncher(appUrl: string): string {
  const safeUrl = appUrl.replace(/[^a-zA-Z0-9:/._?=&%-]/g, '') || 'http://localhost:3000';
  return [
    '#!/usr/bin/env bash',
    '# Lanzador de escritorio Pan-Launcher para macOS y Linux',
    `PAN_URL="${safeUrl}"`,
    'if [[ "$OSTYPE" == "darwin"* ]]; then',
    '  if [ -d "/Applications/Google Chrome.app" ]; then',
    '    open -a "Google Chrome" --args --app="$PAN_URL"',
    '  elif [ -d "/Applications/Microsoft Edge.app" ]; then',
    '    open -a "Microsoft Edge" --args --app="$PAN_URL"',
    '  else',
    '    open "$PAN_URL"',
    '  fi',
    'elif command -v google-chrome >/dev/null 2>&1; then',
    '  google-chrome --app="$PAN_URL" >/dev/null 2>&1 &',
    'elif command -v chromium >/dev/null 2>&1; then',
    '  chromium --app="$PAN_URL" >/dev/null 2>&1 &',
    'else',
    '  xdg-open "$PAN_URL"',
    'fi',
  ].join('\n');
}

