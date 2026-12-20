export const BEDROCK_STORE_PRODUCT_ID = '9NBLGGH2JHXJ';
export const BEDROCK_UWP_PACKAGE_NAME = 'Microsoft.MinecraftUWP';
export const BEDROCK_UWP_FAMILY_NAME = 'Microsoft.MinecraftUWP_8wekyb3d8bbwe';
export const BEDROCK_PREVIEW_PACKAGE_NAME = 'Microsoft.MinecraftWindowsBeta';
export const BEDROCK_PREVIEW_FAMILY_NAME = 'Microsoft.MinecraftWindowsBeta_8wekyb3d8bbwe';
export const BEDROCK_DEFAULT_PORT = 19132;
export const BEDROCK_VALID_PACK_EXTENSIONS = ['.mcpack', '.mcaddon', '.mcworld', '.mctemplate'] as const;

export interface BedrockServerEntry {
  id?: string;
  name: string;
  host: string;
  port: number;
}

export interface BedrockPlatformStatus {
  supportedPlatform: boolean;
  platform: 'windows' | 'linux' | 'macos' | 'android' | 'web';
  installed: boolean;
  previewInstalled: boolean;
  canLaunchBedrock: boolean;
  canAutoInstall: boolean;
  editionName: string;
  version: string;
  previewVersion: string;
  packageFamilyName: string;
  mcpelauncherInstalled: boolean;
  storeProductId: string;
  storeUrl: string;
  webStoreUrl: string;
}

export type BedrockInstallOutcomeKind =
  | 'installed'
  | 'already_installed'
  | 'store_required'
  | 'winget_missing'
  | 'cancelled'
  | 'error';

export interface BedrockInstallClassification {
  ok: boolean;
  installed: boolean;
  kind: BedrockInstallOutcomeKind;
  openStoreRecommended: boolean;
  message: string;
}

export function sanitizeBedrockServer(input: {
  id?: unknown;
  name?: unknown;
  host?: unknown;
  port?: unknown;
}): { ok: true; server: BedrockServerEntry } | { ok: false; error: string } {
  const rawName = String(input.name ?? '')
    .replace(/[|?&<>\\/\r\n\t]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 40);

  let rawHost = String(input.host ?? '').trim();
  rawHost = rawHost.replace(/^[a-z]+:\/\//i, '').split('/')[0].trim();

  let parsedPort: number | null = null;
  const colonIdx = rawHost.lastIndexOf(':');
  if (colonIdx > 0 && rawHost.indexOf(':') === colonIdx) {
    const maybePort = rawHost.slice(colonIdx + 1).trim();
    if (/^\d{1,5}$/.test(maybePort)) {
      parsedPort = Number(maybePort);
      rawHost = rawHost.slice(0, colonIdx).trim();
    }
  }

  if (!rawHost || rawHost.length > 253 || !/^[A-Za-z0-9._-]+$/.test(rawHost) || rawHost.includes('..')) {
    return { ok: false, error: 'Introduce una IP o dominio válido de servidor Bedrock.' };
  }

  const rawPortInput = input.port !== undefined && input.port !== null && String(input.port).trim() !== ''
    ? Number(input.port)
    : (parsedPort !== null ? parsedPort : BEDROCK_DEFAULT_PORT);

  if (!Number.isInteger(rawPortInput) || rawPortInput < 1 || rawPortInput > 65535) {
    return { ok: false, error: 'El puerto de Bedrock debe estar entre 1 y 65535 (por defecto 19132).' };
  }

  const safeName = rawName || rawHost;
  const out: BedrockServerEntry = {
    name: safeName,
    host: rawHost,
    port: rawPortInput
  };
  if (typeof input.id === 'string' && input.id.trim()) {
    out.id = input.id.trim().slice(0, 64);
  }
  return { ok: true, server: out };
}

export function buildBedrockLaunchUri(options?: {
  preview?: boolean;
  server?: { name?: string; host?: string; port?: number } | null;
}): string {
  const scheme = options && options.preview ? 'minecraft-preview://' : 'minecraft://';
  if (!options || !options.server || !options.server.host) {
    return scheme;
  }
  const checked = sanitizeBedrockServer(options.server);
  if (!checked.ok) {
    return scheme;
  }
  const { name, host, port } = checked.server;
  return `${scheme}?addExternalServer=${encodeURIComponent(name)}|${host}:${port}`;
}

export function buildMicrosoftStoreUri(productId = BEDROCK_STORE_PRODUCT_ID): string {
  const cleanId = String(productId || BEDROCK_STORE_PRODUCT_ID).replace(/[^A-Za-z0-9]/g, '') || BEDROCK_STORE_PRODUCT_ID;
  return `ms-windows-store://pdp/?ProductId=${cleanId}`;
}

export function buildMicrosoftStoreWebUrl(productId = BEDROCK_STORE_PRODUCT_ID): string {
  const cleanId = String(productId || BEDROCK_STORE_PRODUCT_ID).replace(/[^A-Za-z0-9]/g, '') || BEDROCK_STORE_PRODUCT_ID;
  return `https://apps.microsoft.com/detail/${cleanId}`;
}

export function validateBedrockPackFilename(filename: string): { ok: true; filename: string; ext: string } | { ok: false; error: string } {
  const base = String(filename || '')
    .replace(/\\/g, '/')
    .split('/')
    .pop() || '';
  const clean = base.replace(/[^A-Za-z0-9._ -]+/g, '_').trim();
  const dot = clean.lastIndexOf('.');
  const ext = dot >= 0 ? clean.slice(dot).toLowerCase() : '';
  if (!clean || !BEDROCK_VALID_PACK_EXTENSIONS.includes(ext as (typeof BEDROCK_VALID_PACK_EXTENSIONS)[number])) {
    return {
      ok: false,
      error: 'Archivo no compatible. Usa .mcpack, .mcaddon, .mcworld o .mctemplate.'
    };
  }
  return { ok: true, filename: clean, ext };
}

export function parseWindowsAppxStatusJson(rawText: string): {
  installed: boolean;
  version: string;
  packageFamilyName: string;
  previewInstalled: boolean;
  previewVersion: string;
} {
  const empty = {
    installed: false,
    version: '',
    packageFamilyName: BEDROCK_UWP_FAMILY_NAME,
    previewInstalled: false,
    previewVersion: ''
  };
  const trimmed = String(rawText || '').trim();
  if (!trimmed) return empty;
  try {
    const parsed = JSON.parse(trimmed) as Record<string, unknown>;
    const installed = Boolean(parsed.installed);
    const version = typeof parsed.version === 'string' ? parsed.version.trim() : '';
    const packageFamilyName =
      typeof parsed.packageFamilyName === 'string' && parsed.packageFamilyName.trim()
        ? parsed.packageFamilyName.trim()
        : BEDROCK_UWP_FAMILY_NAME;
    const previewInstalled = Boolean(parsed.previewInstalled);
    const previewVersion = typeof parsed.previewVersion === 'string' ? parsed.previewVersion.trim() : '';
    return {
      installed: installed || Boolean(version),
      version,
      packageFamilyName,
      previewInstalled: previewInstalled || Boolean(previewVersion),
      previewVersion
    };
  } catch {
    return empty;
  }
}

export function classifyBedrockInstallOutcome(params: {
  installedAfter: boolean;
  exitCode: number | null;
  output?: string;
  wingetAvailable?: boolean;
}): BedrockInstallClassification {
  const out = String(params.output || '');
  const low = out.toLowerCase();

  if (params.installedAfter) {
    const already =
      low.includes('already installed') ||
      low.includes('ya está instalado') ||
      low.includes('no available upgrade') ||
      params.exitCode === -1978335189; // APPINSTALLER_CLI_ERROR_UPDATE_NOT_APPLICABLE / already installed
    return {
      ok: true,
      installed: true,
      kind: already ? 'already_installed' : 'installed',
      openStoreRecommended: false,
      message: already
        ? 'Minecraft for Windows ya está instalado en su última versión.'
        : '¡Minecraft for Windows se ha instalado correctamente en su última versión!'
    };
  }

  if (params.wingetAvailable === false || low.includes('winget is not recognized') || low.includes('no se reconoce')) {
    return {
      ok: false,
      installed: false,
      kind: 'winget_missing',
      openStoreRecommended: true,
      message: 'Winget no está disponible en este Windows. Se abrirá Microsoft Store para instalar Minecraft for Windows.'
    };
  }

  if (
    low.includes('sign in') ||
    low.includes('inicia sesión') ||
    low.includes('account') ||
    low.includes('entitlement') ||
    low.includes('purchase') ||
    low.includes('license') ||
    low.includes('licencia') ||
    low.includes('0x803f') ||
    low.includes('msstore')
  ) {
    return {
      ok: false,
      installed: false,
      kind: 'store_required',
      openStoreRecommended: true,
      message: 'Microsoft Store requiere iniciar sesión con tu cuenta con licencia de Minecraft for Windows. Se abrió Microsoft Store para completar la instalación oficial.'
    };
  }

  if (low.includes('cancel')) {
    return {
      ok: false,
      installed: false,
      kind: 'cancelled',
      openStoreRecommended: false,
      message: 'Instalación cancelada.'
    };
  }

  return {
    ok: false,
    installed: false,
    kind: 'error',
    openStoreRecommended: true,
    message: 'No se pudo completar la instalación automática mediante winget. Se abrirá Microsoft Store para instalar la última versión oficial.'
  };
}
