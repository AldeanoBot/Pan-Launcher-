export const DEFAULT_LIVE_CLIENT_ID = '00000000441cc96b';
export const LIVE_DEVICE_CODE_URL = 'https://login.live.com/oauth20_connect.srf';
export const LIVE_TOKEN_URL = 'https://login.live.com/oauth20_token.srf';
export const ENTRA_DEVICE_CODE_URL = 'https://login.microsoftonline.com/consumers/oauth2/v2.0/devicecode';
export const ENTRA_TOKEN_URL = 'https://login.microsoftonline.com/consumers/oauth2/v2.0/token';
export const XBL_AUTH_URL = 'https://user.auth.xboxlive.com/user/authenticate';
export const XSTS_AUTH_URL = 'https://xsts.auth.xboxlive.com/xsts/authorize';
export const MC_LOGIN_URL = 'https://api.minecraftservices.com/authentication/login_with_xbox';
export const MC_ENTITLEMENTS_URL = 'https://api.minecraftservices.com/entitlements/mcstore';
export const MC_PROFILE_URL = 'https://api.minecraftservices.com/minecraft/profile';

export const ALLOWED_MS_AUTH_HOSTS = new Set<string>([
  'login.live.com',
  'login.microsoftonline.com',
  'user.auth.xboxlive.com',
  'xsts.auth.xboxlive.com',
  'api.minecraftservices.com',
]);

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface MsAuthModeConfig {
  mode: 'live' | 'entra';
  clientId: string;
  deviceCodeUrl: string;
  tokenUrl: string;
  scope: string;
  rpsPrefix: 't=' | 'd=';
}

export interface MsDeviceCodeResult {
  ok: boolean;
  mode: 'live' | 'entra';
  clientId: string;
  deviceCode: string;
  userCode: string;
  verificationUri: string;
  interval: number;
  expiresIn: number;
  message: string;
}

export interface MsAccountSession {
  id: string;
  uuid: string;
  rawUuid: string;
  name: string;
  xuid: string;
  accessToken: string;
  refreshToken: string;
  expiresAt: number;
  clientId: string;
  mode: 'live' | 'entra';
  ownsMinecraft: boolean;
}

export interface MsPollResponse {
  ok: boolean;
  status: 'pending' | 'slow_down' | 'expired' | 'declined' | 'authenticated' | 'error';
  account?: MsAccountSession;
  code?: string;
  error?: string;
}

export function isValidEntraUuid(clientId?: string | null): boolean {
  return UUID_REGEX.test(String(clientId || '').trim());
}

export function resolveMsAuthMode(clientId?: string | null): MsAuthModeConfig {
  const clean = String(clientId || '').trim();
  if (isValidEntraUuid(clean)) {
    return {
      mode: 'entra',
      clientId: clean,
      deviceCodeUrl: ENTRA_DEVICE_CODE_URL,
      tokenUrl: ENTRA_TOKEN_URL,
      scope: 'XboxLive.signin offline_access',
      rpsPrefix: 'd=',
    };
  }
  return {
    mode: 'live',
    clientId: DEFAULT_LIVE_CLIENT_ID,
    deviceCodeUrl: LIVE_DEVICE_CODE_URL,
    tokenUrl: LIVE_TOKEN_URL,
    scope: 'service::user.auth.xboxlive.com::MBI_SSL',
    rpsPrefix: 't=',
  };
}

export function validateMsAuthUrl(rawUrl: string): URL {
  const parsed = new URL(rawUrl);
  if (parsed.protocol !== 'https:' || !ALLOWED_MS_AUTH_HOSTS.has(parsed.hostname.toLowerCase())) {
    throw new Error(`Host de autenticación Microsoft no permitido: ${parsed.hostname}`);
  }
  return parsed;
}

export function formatDashedUuid(rawUuid: string): string {
  const hex = String(rawUuid || '').replace(/[^0-9a-f]/gi, '').toLowerCase();
  if (hex.length !== 32) return String(rawUuid || '').trim();
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

export function mapXstsErrorCode(xerr?: number | string | null): string {
  const code = String(xerr || '').trim();
  switch (code) {
    case '2148916233':
      return 'Tu cuenta Microsoft no tiene perfil de Xbox Live todavía. Inicia sesión una vez en xbox.com o minecraft.net.';
    case '2148916235':
      return 'Xbox Live no está disponible en la región de esta cuenta Microsoft.';
    case '2148916236':
    case '2148916237':
      return 'Esta cuenta Microsoft requiere verificación de edad adulta en Xbox.';
    case '2148916238':
      return 'La cuenta es menor de edad y debe añadirse a un grupo familiar en account.microsoft.com/family.';
    default:
      return code
        ? `Error de autorización Xbox Live (XSTS ${code}).`
        : 'Xbox Live rechazó la autorización de la cuenta.';
  }
}

async function postFormJson(urlStr: string, params: Record<string, string>, timeoutMs = 12000): Promise<{ status: number; data: any }> {
  const url = validateMsAuthUrl(urlStr);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const body = new URLSearchParams(params).toString();
    const resp = await fetch(url.toString(), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        Accept: 'application/json',
      },
      body,
      signal: controller.signal,
    });
    const data = await resp.json().catch(() => ({}));
    return { status: resp.status, data };
  } finally {
    clearTimeout(timer);
  }
}

async function postJson(urlStr: string, payload: Record<string, unknown>, timeoutMs = 12000): Promise<{ status: number; data: any }> {
  const url = validateMsAuthUrl(urlStr);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const resp = await fetch(url.toString(), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify(payload),
      signal: controller.signal,
    });
    const data = await resp.json().catch(() => ({}));
    return { status: resp.status, data };
  } finally {
    clearTimeout(timer);
  }
}

async function getJsonBearer(urlStr: string, bearerToken: string, timeoutMs = 12000): Promise<{ status: number; data: any }> {
  const url = validateMsAuthUrl(urlStr);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const resp = await fetch(url.toString(), {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${bearerToken}`,
        Accept: 'application/json',
      },
      signal: controller.signal,
    });
    const data = await resp.json().catch(() => ({}));
    return { status: resp.status, data };
  } finally {
    clearTimeout(timer);
  }
}

export async function startMsDeviceCodeFlow(clientId?: string | null): Promise<MsDeviceCodeResult> {
  const cfg = resolveMsAuthMode(clientId);
  const params: Record<string, string> = {
    client_id: cfg.clientId,
    scope: cfg.scope,
  };
  if (cfg.mode === 'live') {
    params.response_type = 'device_code';
  }
  const { status, data } = await postFormJson(cfg.deviceCodeUrl, params);
  if (status < 200 || status >= 300 || !data || !data.device_code || !data.user_code) {
    const detail = data?.error_description || data?.error || `HTTP ${status}`;
    throw new Error(`No se pudo iniciar el código de dispositivo Microsoft: ${detail}`);
  }
  return {
    ok: true,
    mode: cfg.mode,
    clientId: cfg.clientId,
    deviceCode: String(data.device_code),
    userCode: String(data.user_code),
    verificationUri: String(data.verification_uri || 'https://www.microsoft.com/link'),
    interval: Math.max(2, Number(data.interval) || 5),
    expiresIn: Math.max(60, Number(data.expires_in) || 900),
    message: String(data.message || ''),
  };
}

export async function exchangeMsaForMinecraft(
  msaAccessToken: string,
  refreshToken: string,
  cfg: MsAuthModeConfig
): Promise<MsAccountSession> {
  const xblRes = await postJson(XBL_AUTH_URL, {
    Properties: {
      AuthMethod: 'RPS',
      SiteName: 'user.auth.xboxlive.com',
      RpsTicket: `${cfg.rpsPrefix}${msaAccessToken}`,
    },
    RelyingParty: 'http://auth.xboxlive.com',
    TokenType: 'JWT',
  });
  const xblToken = xblRes.data?.Token;
  const uhs = xblRes.data?.DisplayClaims?.xui?.[0]?.uhs;
  if (xblRes.status < 200 || xblRes.status >= 300 || !xblToken || !uhs) {
    throw new Error(`Xbox Live no aceptó el token de Microsoft (HTTP ${xblRes.status}).`);
  }

  const xstsRes = await postJson(XSTS_AUTH_URL, {
    Properties: {
      SandboxId: 'RETAIL',
      UserTokens: [xblToken],
    },
    RelyingParty: 'rp://api.minecraftservices.com/',
    TokenType: 'JWT',
  });
  if (xstsRes.status < 200 || xstsRes.status >= 300 || !xstsRes.data?.Token) {
    const msg = mapXstsErrorCode(xstsRes.data?.XErr);
    throw new Error(msg);
  }
  const xstsToken = String(xstsRes.data.Token);
  const xstsUhs = String(xstsRes.data?.DisplayClaims?.xui?.[0]?.uhs || uhs);
  const xuid = String(xstsRes.data?.DisplayClaims?.xui?.[0]?.xid || xstsRes.data?.DisplayClaims?.xui?.[0]?.uhs || '0');

  const mcLoginRes = await postJson(MC_LOGIN_URL, {
    identityToken: `XBL3.0 x=${xstsUhs};${xstsToken}`,
  });
  const mcAccessToken = mcLoginRes.data?.access_token;
  if (mcLoginRes.status < 200 || mcLoginRes.status >= 300 || !mcAccessToken) {
    throw new Error(`Minecraft Services rechazó el inicio de sesión (HTTP ${mcLoginRes.status}).`);
  }
  const expiresInSec = Math.max(300, Number(mcLoginRes.data?.expires_in) || 86400);

  const entRes = await getJsonBearer(MC_ENTITLEMENTS_URL, String(mcAccessToken));
  const items = Array.isArray(entRes.data?.items) ? entRes.data.items : [];
  const ownsMinecraft = items.some((item: any) =>
    item && (item.name === 'game_minecraft' || item.name === 'product_minecraft')
  );

  const profRes = await getJsonBearer(MC_PROFILE_URL, String(mcAccessToken));
  if (profRes.status === 404 || !profRes.data?.id || !profRes.data?.name) {
    throw new Error(
      ownsMinecraft
        ? 'Tu cuenta tiene licencia pero no tiene creado un nombre de perfil Minecraft Java todavía (ábrelo una vez en minecraft.net).'
        : 'Esta cuenta Microsoft no posee Minecraft: Java Edition ni Game Pass activo.'
    );
  }
  if (profRes.status < 200 || profRes.status >= 300) {
    throw new Error(`No se pudo obtener el perfil de Minecraft (HTTP ${profRes.status}).`);
  }

  const rawUuid = String(profRes.data.id).replace(/[^0-9a-f]/gi, '').toLowerCase();
  const dashedUuid = formatDashedUuid(rawUuid);
  return {
    id: dashedUuid,
    uuid: dashedUuid,
    rawUuid,
    name: String(profRes.data.name),
    xuid,
    accessToken: String(mcAccessToken),
    refreshToken: String(refreshToken || ''),
    expiresAt: Date.now() + expiresInSec * 1000,
    clientId: cfg.clientId,
    mode: cfg.mode,
    ownsMinecraft: true,
  };
}

export async function pollMsDeviceCodeOnce(
  deviceCode: string,
  clientId?: string | null
): Promise<MsPollResponse> {
  const cfg = resolveMsAuthMode(clientId);
  const params: Record<string, string> = {
    grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
    client_id: cfg.clientId,
    device_code: String(deviceCode || '').trim(),
  };
  const { status, data } = await postFormJson(cfg.tokenUrl, params);
  const errCode = String(data?.error || '');

  if (errCode === 'authorization_pending') {
    return { ok: true, status: 'pending' };
  }
  if (errCode === 'slow_down') {
    return { ok: true, status: 'slow_down' };
  }
  if (errCode === 'expired_token') {
    return {
      ok: false,
      status: 'expired',
      code: 'EXPIRED',
      error: 'El código de Microsoft expiró. Pulsa «Entrar con Microsoft» de nuevo.',
    };
  }
  if (errCode === 'authorization_declined' || errCode === 'access_denied') {
    return {
      ok: false,
      status: 'declined',
      code: 'DECLINED',
      error: 'Se canceló o denegó el inicio de sesión en Microsoft.',
    };
  }

  if (status < 200 || status >= 300 || !data?.access_token) {
    return {
      ok: false,
      status: 'error',
      code: errCode || 'TOKEN_ERROR',
      error: String(data?.error_description || data?.error || `HTTP ${status}`),
    };
  }

  const account = await exchangeMsaForMinecraft(
    String(data.access_token),
    String(data.refresh_token || ''),
    cfg
  );
  return {
    ok: true,
    status: 'authenticated',
    account,
  };
}

export async function refreshMsAccountSession(
  refreshToken: string,
  clientId?: string | null
): Promise<MsAccountSession> {
  const cleanRefresh = String(refreshToken || '').trim();
  if (!cleanRefresh) {
    throw new Error('No hay refresh_token guardado para restaurar la sesión de Microsoft.');
  }
  const cfg = resolveMsAuthMode(clientId);
  const { status, data } = await postFormJson(cfg.tokenUrl, {
    grant_type: 'refresh_token',
    client_id: cfg.clientId,
    refresh_token: cleanRefresh,
    scope: cfg.scope,
  });
  if (status < 200 || status >= 300 || !data?.access_token) {
    const detail = data?.error_description || data?.error || `HTTP ${status}`;
    throw new Error(`La sesión de Microsoft caducó o fue revocada (${detail}). Vuelve a iniciar sesión.`);
  }
  return exchangeMsaForMinecraft(
    String(data.access_token),
    String(data.refresh_token || cleanRefresh),
    cfg
  );
}
