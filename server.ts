import express from 'express';
import fs from 'node:fs';
import net from 'node:net';
import dns from 'node:dns/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import JSZip from 'jszip';
import { build as viteBuild, createServer as createViteServer } from 'vite';
import {
  buildLinuxDesktopEntry,
  buildLinuxReadmeTxt,
  buildMacCommandWrapper,
  buildMacReadmeTxt,
  buildMacSelfContainedCommand,
  buildUnixSelfContainedSh,
  buildWindowsExe,
  buildWindowsGuidedCmd,
  buildWindowsGuidedGuiPs1,
  buildWindowsLaunchPs1,
  buildWindowsPanAppCs,
  buildWindowsSelfContainedBat,
  buildWindowsServerPs1,
  buildWindowsStartServerCmd,
} from './src/utils/pcPackager';
import {
  buildAndroidInstallGuideHtml,
  buildAndroidJvmArgs,
  buildAndroidMobileTermuxSh,
  buildAndroidPackReadme,
  isValidApkArchive,
  sanitizeArchiveEntryName,
  validateApkExternalUrl,
} from './src/utils/androidLogic';
import {
  DefaultSkinAsset,
  PanLoaderCatalogItem,
  PanVersionItem,
  RawMojangManifest,
  generateDefaultPngSkin,
  mapFabricLoaderItems,
  mapForgeLoaderItems,
  mapMojangManifest,
  mapNeoforgeLoaderItems,
  mapQuiltLoaderItems,
  requiredJavaForVersion,
} from './src/utils/panBackend';
import {
  detectModConflicts,
  estimatePerformance,
  generateJvmArgs,
  generateOptionsTxt,
  generatePanClientJson,
} from './src/utils/fpsEngine';
import {
  INITIAL_MODS,
  INITIAL_PROFILES,
  PRESET_VIDEO_MAP,
} from './src/data/catalog';
import {
  pollMsDeviceCodeOnce,
  refreshMsAccountSession,
  startMsDeviceCodeFlow,
} from './src/utils/msAuth';
import { inspectNativeExeStatus } from './src/utils/nativeStatus';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

function writeVarInt(value: number): Buffer {
  const bytes: number[] = [];
  let v = value >>> 0;
  do {
    let temp = v & 0x7f;
    v >>>= 7;
    if (v !== 0) temp |= 0x80;
    bytes.push(temp);
  } while (v !== 0);
  return Buffer.from(bytes);
}

function readVarInt(buffer: Buffer, offset = 0): { value: number; length: number } | null {
  let numRead = 0;
  let result = 0;
  let read: number;
  do {
    if (offset + numRead >= buffer.length) return null;
    read = buffer[offset + numRead];
    const value = read & 0x7f;
    result |= value << (7 * numRead);
    numRead++;
    if (numRead > 5) throw new Error('VarInt demasiado grande');
  } while ((read & 0x80) !== 0);
  return { value: result, length: numRead };
}

function createPacket(packetId: number, payload: Buffer): Buffer {
  const idBuf = writeVarInt(packetId);
  const full = Buffer.concat([idBuf, payload]);
  return Buffer.concat([writeVarInt(full.length), full]);
}

function stripMotdFormatting(desc: unknown): string {
  if (!desc) return 'Servidor Minecraft';
  if (typeof desc === 'string') {
    return desc.replace(/§[0-9a-fk-or]/gi, '').replace(/\s+/g, ' ').trim();
  }
  if (typeof desc === 'object') {
    const obj = desc as { text?: string; extra?: unknown[] };
    let out = obj.text || '';
    if (Array.isArray(obj.extra)) {
      out += obj.extra.map((part) => stripMotdFormatting(part)).join('');
    }
    return out.replace(/§[0-9a-fk-or]/gi, '').replace(/\s+/g, ' ').trim();
  }
  return 'Servidor Minecraft';
}

interface PingResult {
  online: boolean;
  host: string;
  port: number;
  latencyMs: number | null;
  playersOnline: number | null;
  playersMax: number | null;
  versionName: string | null;
  motd: string | null;
  checkedAt: string;
  error?: string;
}

const MAX_SLP_BUFFER_BYTES = 65536;

function isSafeHostname(host: string): boolean {
  if (!host || host.length > 253) return false;
  if (!/^[a-zA-Z0-9.-]+$/.test(host)) return false;
  if (host.startsWith('.') || host.endsWith('.') || host.includes('..')) return false;
  return true;
}

function isBlockedIpv4Num(n: number): boolean {
  const a = (n >>> 24) & 0xff;
  const b = (n >>> 16) & 0xff;
  const c = (n >>> 8) & 0xff;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 0 && (c === 0 || c === 2)) return true;
  if (a === 192 && b === 168) return true;
  if (a === 198 && (b === 18 || b === 19)) return true;
  if (a === 198 && b === 51 && c === 100) return true;
  if (a === 203 && b === 0 && c === 113) return true;
  if (a >= 224) return true;
  return false;
}

function parseIpv4Int(ip: string): number | null {
  const parts = ip.split('.');
  if (parts.length !== 4) return null;
  let val = 0;
  for (const p of parts) {
    if (!/^\d{1,3}$/.test(p)) return null;
    const oct = Number.parseInt(p, 10);
    if (oct < 0 || oct > 255) return null;
    val = ((val << 8) | oct) >>> 0;
  }
  return val;
}

function isBlockedIp(rawIp: string): boolean {
  const ip = String(rawIp || '').split('%')[0].trim().toLowerCase();
  const ver = net.isIP(ip);
  if (ver === 4) {
    const num = parseIpv4Int(ip);
    return num === null ? true : isBlockedIpv4Num(num);
  }
  if (ver === 6) {
    if (ip === '::' || ip === '::1') return true;
    const v4Mapped = ip.match(/^::(?:ffff:)?(\d+\.\d+\.\d+\.\d+)$/i);
    if (v4Mapped) {
      const num = parseIpv4Int(v4Mapped[1]);
      return num === null ? true : isBlockedIpv4Num(num);
    }
    const v4HexMapped = ip.match(/^::(?:ffff:)?([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i);
    if (v4HexMapped) {
      const hi = Number.parseInt(v4HexMapped[1], 16);
      const lo = Number.parseInt(v4HexMapped[2], 16);
      const num = ((hi << 16) | lo) >>> 0;
      return isBlockedIpv4Num(num);
    }
    if (ip.startsWith('64:ff9b::')) return true;
    if (ip.startsWith('fc') || ip.startsWith('fd')) return true;
    if (/^fe[89ab][0-9a-f]:/i.test(ip) || /^fe[89ab]:/i.test(ip)) return true;
    if (ip.startsWith('ff')) return true;
    return false;
  }
  return true;
}

async function resolvePublicMinecraftTarget(
  host: string
): Promise<{ address: string; family: 4 | 6 } | null> {
  if (net.isIP(host)) {
    if (isBlockedIp(host)) return null;
    return { address: host, family: net.isIP(host) as 4 | 6 };
  }
  try {
    const records = await Promise.race([
      dns.lookup(host, { all: true }),
      new Promise<never>((_, rej) => setTimeout(() => rej(new Error('DNS timeout')), 1500)),
    ]);
    if (!Array.isArray(records) || records.length === 0) return null;
    for (const rec of records) {
      if (!rec?.address || isBlockedIp(rec.address)) {
        return null;
      }
    }
    const first = records[0];
    return {
      address: first.address,
      family: first.family === 6 ? 6 : 4,
    };
  } catch {
    return null;
  }
}

async function pingMinecraftServer(rawAddress: string): Promise<PingResult> {
  const trimmed = rawAddress.trim();
  const colonCount = (trimmed.match(/:/g) || []).length;
  if (!trimmed || trimmed.length > 260 || colonCount > 1) {
    return {
      online: false,
      host: trimmed,
      port: 25565,
      latencyMs: null,
      playersOnline: null,
      playersMax: null,
      versionName: null,
      motd: null,
      checkedAt: new Date().toISOString(),
      error: 'Dirección IP o dominio inválido',
    };
  }
  const [hostPart, portPart] = trimmed.split(':');
  let host = hostPart || '';
  let port = portPart !== undefined ? Number.parseInt(portPart, 10) : 25565;
  if (
    (portPart !== undefined && !/^\d{1,5}$/.test(portPart)) ||
    !Number.isFinite(port) ||
    port < 1 ||
    port > 65535
  ) {
    return {
      online: false,
      host: hostPart || trimmed,
      port: 25565,
      latencyMs: null,
      playersOnline: null,
      playersMax: null,
      versionName: null,
      motd: null,
      checkedAt: new Date().toISOString(),
      error: 'Puerto de servidor no válido',
    };
  }

  if (!isSafeHostname(host)) {
    return {
      online: false,
      host: trimmed,
      port,
      latencyMs: null,
      playersOnline: null,
      playersMax: null,
      versionName: null,
      motd: null,
      checkedAt: new Date().toISOString(),
      error: 'Dirección IP o dominio inválido',
    };
  }

  // Try SRV lookup when no explicit port was given and host is not a numeric IP
  if (portPart === undefined && !net.isIP(host)) {
    try {
      const srv = await Promise.race([
        dns.resolveSrv(`_minecraft._tcp.${host}`),
        new Promise<never>((_, rej) => setTimeout(() => rej(new Error('SRV timeout')), 700)),
      ]);
      if (srv && srv.length > 0) {
        const srvHost = String(srv[0].name || '').replace(/\.$/, '');
        const srvPort = Number(srv[0].port);
        if (isSafeHostname(srvHost) && Number.isInteger(srvPort) && srvPort >= 1 && srvPort <= 65535) {
          host = srvHost;
          port = srvPort;
        }
      }
    } catch {
      // Ignore SRV failure and connect directly
    }
  }

  const target = await resolvePublicMinecraftTarget(host);
  if (!target) {
    return {
      online: false,
      host: hostPart,
      port,
      latencyMs: null,
      playersOnline: null,
      playersMax: null,
      versionName: null,
      motd: null,
      checkedAt: new Date().toISOString(),
      error: 'Dirección de servidor no permitida o no resoluble',
    };
  }

  return new Promise((resolve) => {
    const startTime = Date.now();
    const socket = new net.Socket();
    let settled = false;
    let recvBuffer = Buffer.alloc(0);

    const finish = (result: PingResult) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(result);
    };

    socket.setTimeout(2500);

    socket.on('timeout', () => {
      finish({
        online: false,
        host: hostPart,
        port,
        latencyMs: null,
        playersOnline: null,
        playersMax: null,
        versionName: null,
        motd: null,
        checkedAt: new Date().toISOString(),
        error: 'Tiempo de espera agotado (2.5s)',
      });
    });

    socket.on('error', (err) => {
      finish({
        online: false,
        host: hostPart,
        port,
        latencyMs: null,
        playersOnline: null,
        playersMax: null,
        versionName: null,
        motd: null,
        checkedAt: new Date().toISOString(),
        error: err.message || 'No se pudo conectar',
      });
    });

    socket.connect({ host: target.address, port, family: target.family }, () => {
      const protocolVersion = writeVarInt(767);
      const hostBytes = Buffer.from(host, 'utf8');
      const hostLen = writeVarInt(hostBytes.length);
      const portBuf = Buffer.alloc(2);
      portBuf.writeUInt16BE(port, 0);
      const nextState = writeVarInt(1); // Status

      const handshakePayload = Buffer.concat([protocolVersion, hostLen, hostBytes, portBuf, nextState]);
      const handshakePacket = createPacket(0x00, handshakePayload);
      const statusRequestPacket = createPacket(0x00, Buffer.alloc(0));

      socket.write(Buffer.concat([handshakePacket, statusRequestPacket]));
    });

    socket.on('data', (chunk) => {
      if (recvBuffer.length + chunk.length > MAX_SLP_BUFFER_BYTES) {
        finish({
          online: false,
          host: hostPart,
          port,
          latencyMs: null,
          playersOnline: null,
          playersMax: null,
          versionName: null,
          motd: null,
          checkedAt: new Date().toISOString(),
          error: 'Respuesta de protocolo demasiado grande',
        });
        return;
      }
      recvBuffer = Buffer.concat([recvBuffer, chunk]);
      try {
        const packetLength = readVarInt(recvBuffer, 0);
        if (!packetLength) return;
        const totalExpected = packetLength.length + packetLength.value;
        if (recvBuffer.length < totalExpected) return;

        let cursor = packetLength.length;
        const packetId = readVarInt(recvBuffer, cursor);
        if (!packetId || packetId.value !== 0x00) {
          finish({
            online: false,
            host: hostPart,
            port,
            latencyMs: null,
            playersOnline: null,
            playersMax: null,
            versionName: null,
            motd: null,
            checkedAt: new Date().toISOString(),
            error: 'Respuesta de protocolo inesperada',
          });
          return;
        }
        cursor += packetId.length;
        const jsonLen = readVarInt(recvBuffer, cursor);
        if (!jsonLen || jsonLen.value < 0 || jsonLen.value > MAX_SLP_BUFFER_BYTES) return;
        cursor += jsonLen.length;
        if (cursor + jsonLen.value > recvBuffer.length) return;
        const jsonStr = recvBuffer.subarray(cursor, cursor + jsonLen.value).toString('utf8');
        const parsed = JSON.parse(jsonStr);
        const latencyMs = Math.max(1, Date.now() - startTime);

        finish({
          online: true,
          host: hostPart,
          port,
          latencyMs,
          playersOnline: typeof parsed?.players?.online === 'number' ? parsed.players.online : null,
          playersMax: typeof parsed?.players?.max === 'number' ? parsed.players.max : null,
          versionName: parsed?.version?.name ? String(parsed.version.name) : null,
          motd: stripMotdFormatting(parsed?.description) || 'Servidor Minecraft',
          checkedAt: new Date().toISOString(),
        });
      } catch {
        // Wait for more bytes or fail cleanly on close
      }
    });
  });
}

let cachedVersions: { latest: { release: string; snapshot: string }; versions: Array<{ id: string; type: string }> } | null = null;

interface PanVersionsCacheEntry {
  items: PanVersionItem[];
  fetchedAt: number;
  stale: boolean;
  warning: string | null;
  source: 'official' | 'cache' | 'unavailable';
}

let cachedPanManifest: PanVersionsCacheEntry | null = null;
const cachedPanCatalogs = new Map<string, { items: PanLoaderCatalogItem[]; fetchedAt: number }>();
let cachedDefaultSkins: DefaultSkinAsset[] | null = null;

const PAN_MANIFEST_TTL_MS = 5 * 60 * 1000;
const PAN_CATALOG_TTL_MS = 15 * 60 * 1000;

async function fetchWithTimeout(url: string, accept: string, timeoutMs = 7500): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, {
      headers: {
        Accept: accept,
        'User-Agent': 'PanLauncher/0.1.0',
      },
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timer);
  }
}

async function fetchWithRetry(
  url: string,
  accept: string,
  timeoutMs = 7500,
  attempts = 3
): Promise<Response> {
  let lastErr: unknown = null;
  for (let i = 0; i < attempts; i++) {
    try {
      const resp = await fetchWithTimeout(url, accept, timeoutMs);
      if (resp.ok || resp.status === 400 || resp.status === 404 || i === attempts - 1) {
        return resp;
      }
      if (resp.status !== 429 && resp.status < 500) {
        return resp;
      }
      lastErr = new Error(`Error HTTP ${resp.status}`);
    } catch (err) {
      lastErr = err;
      if (i === attempts - 1) throw err;
    }
    await new Promise((r) => setTimeout(r, 220 * (i + 1)));
  }
  throw lastErr instanceof Error ? lastErr : new Error('Error de red al consultar el servidor oficial.');
}

async function getPanVersions(force = false): Promise<PanVersionsCacheEntry> {
  if (!force && cachedPanManifest && Date.now() - cachedPanManifest.fetchedAt < PAN_MANIFEST_TTL_MS) {
    return cachedPanManifest;
  }
  try {
    const resp = await fetchWithRetry(
      'https://piston-meta.mojang.com/mc/game/version_manifest_v2.json',
      'application/json',
      7500
    );
    if (!resp.ok) {
      throw new Error(`Error HTTP ${resp.status} en piston-meta.mojang.com`);
    }
    const data = (await resp.json()) as RawMojangManifest;
    const items = mapMojangManifest(data);
    if (items.length === 0) {
      throw new Error('El manifest oficial no contiene versiones.');
    }
    cachedPanManifest = {
      items,
      fetchedAt: Date.now(),
      stale: false,
      warning: null,
      source: 'official',
    };
    return cachedPanManifest;
  } catch (err) {
    if (cachedPanManifest) {
      return {
        ...cachedPanManifest,
        stale: true,
        source: 'cache',
        warning: `Manifest oficial en caché: ${err instanceof Error ? err.message : 'sin conexión'}.`,
      };
    }
    const fallbackItems: PanVersionItem[] = [
      { id: '26.3', order: 0, type: 'release', category: 'release', rawType: 'release', released: '2026-04-01T12:00:00+00:00', sha1: '', source: 'cache', latestRelease: true, latestSnapshot: false },
      { id: '26.2', order: 1, type: 'release', category: 'release', rawType: 'release', released: '2026-03-10T12:00:00+00:00', sha1: '', source: 'cache', latestRelease: false, latestSnapshot: false },
      { id: '1.21.11', order: 2, type: 'release', category: 'release', rawType: 'release', released: '2025-12-09T12:00:00+00:00', sha1: '', source: 'cache', latestRelease: false, latestSnapshot: false },
      { id: '1.21.4', order: 3, type: 'release', category: 'release', rawType: 'release', released: '2024-12-03T12:00:00+00:00', sha1: '', source: 'cache', latestRelease: false, latestSnapshot: false },
      { id: '1.21.3', order: 4, type: 'release', category: 'release', rawType: 'release', released: '2024-10-23T12:00:00+00:00', sha1: '', source: 'cache', latestRelease: false, latestSnapshot: false },
      { id: '1.21.1', order: 5, type: 'release', category: 'release', rawType: 'release', released: '2024-08-08T12:00:00+00:00', sha1: '', source: 'cache', latestRelease: false, latestSnapshot: false },
      { id: '1.20.4', order: 6, type: 'release', category: 'release', rawType: 'release', released: '2023-12-07T12:00:00+00:00', sha1: '', source: 'cache', latestRelease: false, latestSnapshot: false },
      { id: '1.20.1', order: 7, type: 'release', category: 'release', rawType: 'release', released: '2023-06-12T12:00:00+00:00', sha1: '', source: 'cache', latestRelease: false, latestSnapshot: false },
      { id: '1.19.4', order: 8, type: 'release', category: 'release', rawType: 'release', released: '2023-03-14T12:00:00+00:00', sha1: '', source: 'cache', latestRelease: false, latestSnapshot: false },
      { id: '1.16.5', order: 9, type: 'release', category: 'release', rawType: 'release', released: '2021-01-15T12:00:00+00:00', sha1: '', source: 'cache', latestRelease: false, latestSnapshot: false },
      { id: '1.12.2', order: 10, type: 'release', category: 'release', rawType: 'release', released: '2017-09-18T12:00:00+00:00', sha1: '', source: 'cache', latestRelease: false, latestSnapshot: false },
      { id: '1.8.9', order: 11, type: 'release', category: 'release', rawType: 'release', released: '2015-12-09T12:00:00+00:00', sha1: '', source: 'cache', latestRelease: false, latestSnapshot: false },
    ];
    return {
      items: fallbackItems,
      fetchedAt: Date.now(),
      stale: true,
      warning: 'No se pudo consultar piston-meta.mojang.com; se muestra lista local en caché.',
      source: 'cache',
    };
  }
}

const LOADER_DISPLAY_NAMES: Record<string, string> = {
  fabric: 'Fabric',
  forge: 'Forge',
  neoforge: 'NeoForge',
  quilt: 'Quilt',
};

async function getPanLoaderCatalog(
  loader: 'fabric' | 'forge' | 'neoforge' | 'quilt',
  gameVersion: string,
  force = false
): Promise<{
  schemaVersion: number;
  loader: string;
  gameVersion: string;
  fetchedAt: number;
  source: 'official' | 'cache';
  supported: boolean;
  stale: boolean;
  warning: string | null;
  items: PanLoaderCatalogItem[];
}> {
  if (!/^[A-Za-z0-9._+-]{1,64}$/.test(gameVersion)) {
    throw new Error('Versión de Minecraft no válida.');
  }
  const key = `${loader}:${gameVersion}`;
  const cached = cachedPanCatalogs.get(key);
  if (!force && cached && Date.now() - cached.fetchedAt < PAN_CATALOG_TTL_MS) {
    const supported = cached.items.length > 0;
    return {
      schemaVersion: 1,
      loader,
      gameVersion,
      fetchedAt: cached.fetchedAt,
      source: 'official',
      supported,
      stale: false,
      warning: supported
        ? null
        : `${LOADER_DISPLAY_NAMES[loader] || loader} no publica compilaciones oficiales para Minecraft ${gameVersion}.`,
      items: cached.items,
    };
  }
  try {
    let items: PanLoaderCatalogItem[] = [];
    if (loader === 'fabric') {
      const resp = await fetchWithRetry(
        `https://meta.fabricmc.net/v2/versions/loader/${encodeURIComponent(gameVersion)}`,
        'application/json',
        7500
      );
      if (resp.status === 400 || resp.status === 404) {
        items = [];
      } else {
        if (!resp.ok) throw new Error(`Error HTTP ${resp.status} en meta.fabricmc.net`);
        items = mapFabricLoaderItems(await resp.json(), gameVersion);
      }
    } else if (loader === 'quilt') {
      const resp = await fetchWithRetry(
        `https://meta.quiltmc.org/v3/versions/loader/${encodeURIComponent(gameVersion)}`,
        'application/json',
        7500
      );
      if (resp.status === 400 || resp.status === 404) {
        items = [];
      } else {
        if (!resp.ok) throw new Error(`Error HTTP ${resp.status} en meta.quiltmc.org`);
        items = mapQuiltLoaderItems(await resp.json(), gameVersion);
      }
    } else if (loader === 'forge') {
      const resp = await fetchWithRetry(
        'https://maven.minecraftforge.net/net/minecraftforge/forge/maven-metadata.xml',
        'application/xml,text/xml;q=0.9,*/*;q=0.8',
        9000
      );
      if (resp.status === 404) {
        items = [];
      } else {
        if (!resp.ok) throw new Error(`Error HTTP ${resp.status} en maven.minecraftforge.net`);
        items = mapForgeLoaderItems(await resp.text(), gameVersion);
      }
    } else {
      const resp = await fetchWithRetry(
        'https://maven.neoforged.net/releases/net/neoforged/neoforge/maven-metadata.xml',
        'application/xml,text/xml;q=0.9,*/*;q=0.8',
        9000
      );
      if (resp.status === 404) {
        items = [];
      } else {
        if (!resp.ok) throw new Error(`Error HTTP ${resp.status} en maven.neoforged.net`);
        items = mapNeoforgeLoaderItems(await resp.text(), gameVersion);
      }
    }
    const fetchedAt = Date.now();
    const supported = items.length > 0;
    cachedPanCatalogs.set(key, { items, fetchedAt });
    return {
      schemaVersion: 1,
      loader,
      gameVersion,
      fetchedAt,
      source: 'official',
      supported,
      stale: false,
      warning: supported
        ? null
        : `${LOADER_DISPLAY_NAMES[loader] || loader} no publica compilaciones oficiales para Minecraft ${gameVersion}.`,
      items,
    };
  } catch (err) {
    if (cached) {
      return {
        schemaVersion: 1,
        loader,
        gameVersion,
        fetchedAt: cached.fetchedAt,
        source: 'cache',
        supported: cached.items.length > 0,
        stale: true,
        warning: err instanceof Error ? err.message : 'Catálogo en caché por falta de conexión.',
        items: cached.items,
      };
    }
    throw err;
  }
}

async function startServer() {
  const app = express();
  app.disable('x-powered-by');
  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Permitted-Cross-Domain-Policies', 'none');
    next();
  });
  const MODRINTH_SLUGS: Record<string, { slug: string; name: string; projectId?: string }> = {
    sodium: { slug: 'sodium', name: 'Sodium', projectId: 'AANobbMI' },
    'sodium-extra': { slug: 'sodium-extra', name: 'Sodium Extra', projectId: 'PtjYWJkn' },
    'reeses-sodium-options': { slug: 'reeses-sodium-options', name: "Reese's Sodium Options", projectId: 'Bh37bMuy' },
    lithium: { slug: 'lithium', name: 'Lithium', projectId: 'gvQqBUqZ' },
    immediatelyfast: { slug: 'immediatelyfast', name: 'ImmediatelyFast', projectId: '5ZwdcRci' },
    ferritecore: { slug: 'ferrite-core', name: 'FerriteCore', projectId: 'uXXizFIs' },
    'ferrite-core': { slug: 'ferrite-core', name: 'FerriteCore', projectId: 'uXXizFIs' },
    entityculling: { slug: 'entityculling', name: 'EntityCulling', projectId: 'NNAgCjsB' },
    modernfix: { slug: 'modernfix', name: 'ModernFix', projectId: 'nmDcB62a' },
    moreculling: { slug: 'moreculling', name: 'MoreCulling', projectId: '51shyZVL' },
    krypton: { slug: 'krypton', name: 'Krypton', projectId: 'fQEb0iXm' },
    badoptimizations: { slug: 'badoptimizations', name: 'BadOptimizations', projectId: 'g96Z4WVZ' },
    noisium: { slug: 'noisiumforked', name: 'NoisiumForked', projectId: 'hasdd01q' },
    threadtweak: { slug: 'threadtweak', name: 'ThreadTweak', projectId: 'vSEH1ERy' },
    'dynamic-fps': { slug: 'dynamic-fps', name: 'Dynamic FPS', projectId: 'LQ3K71Q1' },
    scalablelux: { slug: 'scalablelux', name: 'ScalableLux', projectId: 'UMxybHE8' },
    c2me: { slug: 'c2me-fabric', name: 'C2ME', projectId: 'VSNURh3q' },
    'c2me-fabric': { slug: 'c2me-fabric', name: 'C2ME', projectId: 'VSNURh3q' },
    nvidium: { slug: 'nvidium', name: 'Nvidium', projectId: 'SfMw2IZN' },
    vulkanmod: { slug: 'vulkanmod', name: 'VulkanMod', projectId: 'JYQHzJyQ' },
  };

  const MODRINTH_CANONICAL_IDS: Record<string, { projectId: string; name: string }> = {
    'fabric-api': { projectId: 'P7dR8mSH', name: 'Fabric API' },
    P7dR8mSH: { projectId: 'P7dR8mSH', name: 'Fabric API' },
    sodium: { projectId: 'AANobbMI', name: 'Sodium' },
    AANobbMI: { projectId: 'AANobbMI', name: 'Sodium' },
    'sodium-extra': { projectId: 'PtjYWJkn', name: 'Sodium Extra' },
    PtjYWJkn: { projectId: 'PtjYWJkn', name: 'Sodium Extra' },
    'reeses-sodium-options': { projectId: 'Bh37bMuy', name: "Reese's Sodium Options" },
    Bh37bMuy: { projectId: 'Bh37bMuy', name: "Reese's Sodium Options" },
    lithium: { projectId: 'gvQqBUqZ', name: 'Lithium' },
    gvQqBUqZ: { projectId: 'gvQqBUqZ', name: 'Lithium' },
    ferritecore: { projectId: 'uXXizFIs', name: 'FerriteCore' },
    'ferrite-core': { projectId: 'uXXizFIs', name: 'FerriteCore' },
    uXXizFIs: { projectId: 'uXXizFIs', name: 'FerriteCore' },
    'cloth-config': { projectId: '9s6osm5g', name: 'Cloth Config' },
    '9s6osm5g': { projectId: '9s6osm5g', name: 'Cloth Config' },
    architectury: { projectId: 'lhGA9TYQ', name: 'Architectury API' },
    lhGA9TYQ: { projectId: 'lhGA9TYQ', name: 'Architectury API' },
    sk9rgfiA: { projectId: 'sk9rgfiA', name: 'Embeddium' },
    embeddium: { projectId: 'sk9rgfiA', name: 'Embeddium' },
    '4ZqxOvjD': { projectId: '4ZqxOvjD', name: 'Rubidium' },
    oY2B1pjg: { projectId: 'oY2B1pjg', name: 'Embeddium Extra' },
    S1tndFDa: { projectId: 'S1tndFDa', name: "TexTrue's Embeddium Options" },
  };

  interface ModrinthFileEntry {
    id: string;
    name: string;
    filename: string;
    url: string;
    sha512: string;
    sha1: string;
    size: number;
  }

  interface ModrinthApiVersion {
    id?: string;
    project_id?: string;
    version_type?: string;
    files?: Array<{
      url: string;
      filename: string;
      primary?: boolean;
      size?: number;
      hashes?: { sha512?: string; sha1?: string };
    }>;
    dependencies?: Array<{
      dependency_type?: string;
      project_id?: string | null;
      version_id?: string | null;
    }>;
  }

  async function resolveModsFromModrinth(
    modIds: string[],
    mcVersion: string,
    loader: string
  ): Promise<ModrinthFileEntry[]> {
    const low = loader.toLowerCase();
    if (low === 'vanilla') return [];
    const loaderSlug =
      low === 'neoforge'
        ? 'neoforge'
        : low === 'forge'
          ? 'forge'
          : low === 'quilt'
            ? 'quilt'
            : 'fabric';
    const hasSodium = modIds.includes('sodium');
    const useVulkanOnly = modIds.includes('vulkanmod') && !hasSodium;
    const sodiumFamily = new Set(['sodium', 'sodium-extra', 'reeses-sodium-options', 'nvidium']);
    const rawTargets = modIds.filter((id) => {
      if (!MODRINTH_SLUGS[id]) return false;
      if (id === 'vulkanmod' && hasSodium) return false;
      if (useVulkanOnly && sodiumFamily.has(id)) return false;
      return true;
    });
    if (rawTargets.length === 0) return [];
    // Resolve Nvidium before Sodium so pinned Sodium requirements apply immediately
    const targets = [...rawTargets].sort((a, b) => (a === 'nvidium' ? -1 : b === 'nvidium' ? 1 : 0));

    interface QueueTask {
      key: string;
      id: string;
      name: string;
      versionId?: string;
    }
    const queue: QueueTask[] = [];
    if (loaderSlug === 'fabric') {
      queue.push({ key: 'P7dR8mSH', id: 'fabric-api', name: 'Fabric API' });
    }
    for (const id of targets) {
      const meta = MODRINTH_SLUGS[id];
      queue.push({ key: meta.projectId || meta.slug, id, name: meta.name });
    }

    const visitedUnpinned = new Set<string>();
    const pinnedVersionByProject = new Map<string, string>();
    const resolvedByProject = new Map<string, ModrinthFileEntry>();
    const fetchOpts = { headers: { 'User-Agent': 'PanLauncher/2.4 (https://pan-launcher.local)' } };

    while (queue.length > 0 && resolvedByProject.size < 28) {
      const task = queue.shift()!;
      const mapped = MODRINTH_CANONICAL_IDS[task.key];
      const canonKey = mapped ? mapped.projectId : task.key;
      const displayName = mapped ? mapped.name : task.name;

      if (task.versionId) {
        if (pinnedVersionByProject.get(canonKey) === task.versionId) continue;
        pinnedVersionByProject.set(canonKey, task.versionId);
      } else {
        if (visitedUnpinned.has(canonKey) || pinnedVersionByProject.has(canonKey)) continue;
      }
      visitedUnpinned.add(canonKey);

      try {
        let preferred: ModrinthApiVersion | null = null;
        if (task.versionId) {
          const controller = new AbortController();
          const timer = setTimeout(() => controller.abort(), 4500);
          const resp = await fetch(`https://api.modrinth.com/v2/version/${encodeURIComponent(task.versionId)}`, {
            ...fetchOpts,
            signal: controller.signal,
          });
          clearTimeout(timer);
          if (resp.ok) {
            preferred = (await resp.json()) as ModrinthApiVersion;
          }
        } else {
          const candidates: Array<{ project: string; loader: string }> = [
            { project: canonKey, loader: loaderSlug },
          ];
          if (loaderSlug === 'quilt') {
            candidates.push({ project: canonKey, loader: 'fabric' });
          } else if (loaderSlug === 'forge' || loaderSlug === 'neoforge') {
            if (canonKey === 'AANobbMI') {
              candidates.push({ project: 'sk9rgfiA', loader: loaderSlug });
              if (loaderSlug === 'forge') candidates.push({ project: '4ZqxOvjD', loader: 'forge' });
            } else if (canonKey === 'PtjYWJkn') {
              candidates.push({ project: 'oY2B1pjg', loader: loaderSlug });
            } else if (canonKey === 'Bh37bMuy') {
              candidates.push({ project: 'S1tndFDa', loader: loaderSlug });
            }
          }
          for (const cand of candidates) {
            const url = `https://api.modrinth.com/v2/project/${encodeURIComponent(cand.project)}/version?game_versions=${encodeURIComponent(
              JSON.stringify([mcVersion])
            )}&loaders=${encodeURIComponent(JSON.stringify([cand.loader]))}`;
            const controller = new AbortController();
            const timer = setTimeout(() => controller.abort(), 4500);
            const resp = await fetch(url, { ...fetchOpts, signal: controller.signal });
            clearTimeout(timer);
            if (resp.ok) {
              const versions = (await resp.json()) as ModrinthApiVersion[];
              if (Array.isArray(versions) && versions.length > 0) {
                preferred = versions.find((v) => v.version_type === 'release') || versions[0];
                break;
              }
            }
          }
        }
        if (!preferred) continue;
        const actualProj = preferred.project_id || canonKey;
        visitedUnpinned.add(actualProj);
        const file = preferred.files?.find((f) => f.primary) || preferred.files?.[0];
        if (file?.url && file?.filename) {
          resolvedByProject.set(actualProj, {
            id: task.id,
            name: displayName,
            filename: file.filename,
            url: file.url,
            sha512: file.hashes?.sha512 || '',
            sha1: file.hashes?.sha1 || '',
            size: file.size || 0,
          });
        }
        for (const dep of preferred.dependencies || []) {
          if (dep.dependency_type !== 'required') continue;
          const depProj = dep.project_id ? String(dep.project_id) : '';
          const depVer = dep.version_id ? String(dep.version_id) : undefined;
          const depKey = depProj || depVer || '';
          if (!depKey) continue;
          const depCanon = MODRINTH_CANONICAL_IDS[depKey]?.projectId || depKey;
          if (depVer) {
            if (pinnedVersionByProject.get(depCanon) !== depVer) {
              queue.push({ key: depCanon, id: depProj || depVer, name: MODRINTH_CANONICAL_IDS[depCanon]?.name || depCanon, versionId: depVer });
            }
          } else if (!visitedUnpinned.has(depCanon) && !pinnedVersionByProject.has(depCanon)) {
            queue.push({ key: depCanon, id: depCanon, name: MODRINTH_CANONICAL_IDS[depCanon]?.name || depCanon });
          }
        }
      } catch {
        // Ignore transient mod lookup failure and continue remaining mods
      }
    }
    return [...resolvedByProject.values()];
  }

  // Register Android pack exporter with larger payload cap before the global 1MB parser
  app.post('/api/android/export-pack', express.json({ limit: '45mb' }), async (req, res) => {
    try {
      const body = req.body || {};
      const rawMcVer = typeof body.mcVersion === 'string' ? body.mcVersion.trim() : '1.21.4';
      if (!/^[A-Za-z0-9._+-]{1,64}$/.test(rawMcVer)) {
        res.status(400).json({ error: 'Versión de Minecraft no válida' });
        return;
      }
      const mcVersion = rawMcVer;
      const rawLoader = typeof body.loader === 'string' ? body.loader.trim() : 'Fabric';
      const allowedLoaders = new Set(['vanilla', 'fabric', 'forge', 'neoforge', 'quilt']);
      if (!allowedLoaders.has(rawLoader.toLowerCase())) {
        res.status(400).json({ error: 'Loader no válido' });
        return;
      }
      const loader = rawLoader;
      const loaderVersion = typeof body.loaderVersion === 'string' ? body.loaderVersion.trim().slice(0, 64) : null;
      const lang = body.lang === 'en' ? 'en' : 'es';
      const rawProfileName = typeof body.profileName === 'string' ? body.profileName : 'Pan Launcher Android';
      const profileName = rawProfileName.replace(/[\x00-\x1F\x7F]/g, '').trim().slice(0, 80) || 'Pan Launcher Android';
      const ramMb = typeof body.ramMb === 'number' && Number.isFinite(body.ramMb) ? body.ramMb : 2048;
      const gc = typeof body.gc === 'string' ? body.gc : 'G1GC';
      const optionsTxt = typeof body.optionsTxt === 'string' && body.optionsTxt.trim()
        ? body.optionsTxt.slice(0, 65536)
        : generateOptionsTxt(PRESET_VIDEO_MAP.pvp, INITIAL_PROFILES[0].network);

      const rawModIds: unknown[] = Array.isArray(body.modIds) ? body.modIds : [];
      const modIds = rawModIds.slice(0, 24).map((v) => String(v)).filter((id: string) => /^[a-z0-9_-]{1,40}$/i.test(id));
      const resolvedModrinth = await resolveModsFromModrinth(modIds, mcVersion, loader);

      const zip = new JSZip();
      zip.folder('mods');
      zip.folder('resourcepacks');

      const addedModFiles: string[] = [];
      const fallbackSlugs: string[] = [];

      await Promise.all(
        resolvedModrinth.map(async (entry) => {
          const safeJar = sanitizeArchiveEntryName(entry.filename, '.jar');
          try {
            const parsedUrl = new URL(entry.url);
            if (parsedUrl.protocol !== 'https:' || !parsedUrl.hostname.endsWith('modrinth.com')) {
              fallbackSlugs.push(`${entry.name} (${safeJar})`);
              return;
            }
            const resp = await fetchWithTimeout(entry.url, 'application/java-archive,application/octet-stream', 5500);
            if (!resp.ok) {
              fallbackSlugs.push(`${entry.name} (${safeJar})`);
              return;
            }
            const buf = Buffer.from(await resp.arrayBuffer());
            if (buf.length < 4 || buf.length > 25 * 1024 * 1024 || buf[0] !== 0x50 || buf[1] !== 0x4b) {
              fallbackSlugs.push(`${entry.name} (${safeJar})`);
              return;
            }
            zip.file(`mods/${safeJar}`, buf);
            addedModFiles.push(safeJar);
          } catch {
            fallbackSlugs.push(`${entry.name} (${safeJar})`);
          }
        })
      );

      const customMods = Array.isArray(body.customMods) ? body.customMods.slice(0, 32) : [];
      for (const item of customMods) {
        if (!item || typeof item !== 'object' || typeof item.dataBase64 !== 'string') continue;
        const safeJar = sanitizeArchiveEntryName(item.filename, '.jar');
        const buf = Buffer.from(item.dataBase64, 'base64');
        if (buf.length >= 4 && buf.length <= 25 * 1024 * 1024 && buf[0] === 0x50 && buf[1] === 0x4b) {
          zip.file(`mods/${safeJar}`, buf);
          addedModFiles.push(safeJar);
        }
      }

      const addedPackFiles: string[] = [];
      const resourcePacks = Array.isArray(body.resourcePacks) ? body.resourcePacks.slice(0, 24) : [];
      for (const item of resourcePacks) {
        if (!item || typeof item !== 'object' || typeof item.dataBase64 !== 'string') continue;
        const safeZip = sanitizeArchiveEntryName(item.filename, '.zip');
        const buf = Buffer.from(item.dataBase64, 'base64');
        if (buf.length >= 4 && buf.length <= 25 * 1024 * 1024 && buf[0] === 0x50 && buf[1] === 0x4b) {
          zip.file(`resourcepacks/${safeZip}`, buf);
          addedPackFiles.push(safeZip);
        }
      }

      if (fallbackSlugs.length > 0 && resolvedModrinth.length > 0) {
        zip.file(
          'modrinth-fallback-links.json',
          JSON.stringify(
            resolvedModrinth.map((m) => ({ name: m.name, filename: m.filename, url: m.url })),
            null,
            2
          )
        );
      }

      const jvmArgsText = buildAndroidJvmArgs(ramMb, gc, mcVersion);
      const readmeOpts = {
        lang: lang as 'es' | 'en',
        mcVersion,
        loader,
        loaderVersion,
        profileName,
        ramMb,
        modFilenames: addedModFiles,
        resourcePackFilenames: addedPackFiles,
        modrinthSlugs: fallbackSlugs,
      };
      const readmeText = buildAndroidPackReadme(readmeOpts);
      const installGuideHtml = buildAndroidInstallGuideHtml(readmeOpts);

      try {
        const { zipBuffer, version } = await getDistZipBundle();
        zip.file('launcher-mobile/app.zip', zipBuffer);
        zip.file('launcher-mobile-termux.sh', buildAndroidMobileTermuxSh(version), { unixPermissions: '755' });
      } catch {
        zip.file('launcher-mobile-termux.sh', buildAndroidMobileTermuxSh('1.0.0'), { unixPermissions: '755' });
      }

      zip.file('options.txt', optionsTxt);
      zip.file('pan-jvm-args.txt', jvmArgsText);
      zip.file('config/pan-client.json', generatePanClientJson(body.panClient));
      const panClientJarPath = path.resolve(__dirname, 'public/assets/mods/pan-client.jar');
      if (['fabric', 'quilt', 'neoforge', 'forge'].includes(loader.toLowerCase()) && modIds.includes('pan-client') && fs.existsSync(panClientJarPath)) {
        try {
          zip.file('mods/pan-client.jar', fs.readFileSync(panClientJarPath));
          addedModFiles.push('pan-client.jar');
        } catch {
          // Ignore unreadable bundled mod jar
        }
      }
      zip.file('INSTALAR_EN_ANDROID.html', installGuideHtml);
      zip.file('LEEME_LAUNCHER_MOBILE.txt', readmeText);

      const archive = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE', compressionOptions: { level: 6 } });
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('Content-Type', 'application/zip');
      res.setHeader('Content-Disposition', 'attachment; filename="launcher-mobile.zip"');
      res.send(archive);
    } catch (err) {
      console.error('Error building Android pack:', err);
      res.status(500).json({ error: 'No se pudo generar launcher-mobile.zip para Android.' });
    }
  });

  app.use(express.json({ limit: '1mb' }));
  app.use((err: unknown, _req: express.Request, res: express.Response, next: express.NextFunction) => {
    if (err && typeof err === 'object' && 'type' in err) {
      res.status(400).json({ error: 'Cuerpo JSON no válido o demasiado grande' });
      return;
    }
    next(err);
  });

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true, service: 'pan-launcher-api', canLaunchJava: false, msAuth: true });
  });

  app.post('/api/local/auth/microsoft/device-code', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    try {
      const clientId = typeof req.body?.clientId === 'string' ? req.body.clientId : '';
      const result = await startMsDeviceCodeFlow(clientId);
      res.json(result);
    } catch (err) {
      res.status(400).json({
        ok: false,
        error: err instanceof Error ? err.message : 'No se pudo iniciar el inicio de sesión con Microsoft.',
      });
    }
  });

  app.post('/api/local/auth/microsoft/poll', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    try {
      const deviceCode = typeof req.body?.deviceCode === 'string' ? req.body.deviceCode : '';
      const clientId = typeof req.body?.clientId === 'string' ? req.body.clientId : '';
      if (!deviceCode.trim()) {
        res.status(400).json({ ok: false, status: 'error', error: 'Falta deviceCode.' });
        return;
      }
      const result = await pollMsDeviceCodeOnce(deviceCode, clientId);
      res.json(result);
    } catch (err) {
      res.status(400).json({
        ok: false,
        status: 'error',
        error: err instanceof Error ? err.message : 'Error comprobando el código de Microsoft.',
      });
    }
  });

  app.post('/api/local/auth/microsoft/refresh', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    try {
      const refreshToken = typeof req.body?.refreshToken === 'string' ? req.body.refreshToken : '';
      const clientId = typeof req.body?.clientId === 'string' ? req.body.clientId : '';
      if (!refreshToken.trim()) {
        res.status(400).json({ ok: false, error: 'Falta refreshToken.' });
        return;
      }
      const account = await refreshMsAccountSession(refreshToken, clientId);
      res.json({ ok: true, account });
    } catch (err) {
      res.status(401).json({
        ok: false,
        error: err instanceof Error ? err.message : 'No se pudo renovar la sesión de Microsoft.',
      });
    }
  });

  app.get('/api/pan/versions', async (req, res) => {
    const force = req.query.force === 'true' || req.query.force === '1';
    const result = await getPanVersions(force);
    res.json(result);
  });

  app.get('/api/pan/catalog/:kind/:gameVersion', async (req, res) => {
    const kind = String(req.params.kind || '').toLowerCase();
    const gameVersion = String(req.params.gameVersion || '');
    const force = req.query.force === 'true' || req.query.force === '1';
    try {
      if (kind === 'vanilla') {
        const result = await getPanVersions(force);
        res.json({
          schemaVersion: 1,
          loader: 'vanilla',
          gameVersion: null,
          fetchedAt: result.fetchedAt,
          source: result.source,
          stale: result.stale,
          warning: result.warning,
          items: result.items,
        });
        return;
      }
      if (kind !== 'fabric' && kind !== 'forge' && kind !== 'neoforge' && kind !== 'quilt') {
        res.status(400).json({ error: 'Loader no válido (Vanilla, Fabric, Forge, NeoForge o Quilt).' });
        return;
      }
      const catalog = await getPanLoaderCatalog(kind, gameVersion, force);
      res.json(catalog);
    } catch (err) {
      res.status(502).json({
        error: err instanceof Error ? err.message : `No se pudo consultar el catálogo de ${kind}.`,
      });
    }
  });

  app.get('/api/pan/loaders/:loader/:gameVersion', async (req, res) => {
    const loader = String(req.params.loader || '').toLowerCase();
    const gameVersion = String(req.params.gameVersion || '');
    const force = req.query.force === 'true' || req.query.force === '1';
    if (loader !== 'fabric' && loader !== 'forge' && loader !== 'neoforge' && loader !== 'quilt') {
      res.status(400).json({ error: 'Loader no válido (Fabric, Forge, NeoForge o Quilt).' });
      return;
    }
    try {
      const catalog = await getPanLoaderCatalog(loader, gameVersion, force);
      res.json(catalog);
    } catch (err) {
      res.status(502).json({
        error: err instanceof Error ? err.message : `No se pudo consultar el catálogo de ${loader}.`,
      });
    }
  });

  app.get('/api/pan/modrinth/search', async (req, res) => {
    try {
      const q = String(req.query.q || '').trim().slice(0, 120);
      const projectType = String(req.query.projectType || 'mod').toLowerCase() === 'resourcepack'
        ? 'resourcepack'
        : 'mod';
      const mcVersion = String(req.query.mcVersion || '').trim().slice(0, 40);
      const rawLoader = String(req.query.loader || '').trim().toLowerCase();
      const indexRaw = String(req.query.index || (q ? 'relevance' : 'downloads')).toLowerCase();
      const index = ['relevance', 'downloads', 'updated', 'newest', 'follows'].includes(indexRaw)
        ? indexRaw
        : 'downloads';
      const limit = Math.max(1, Math.min(24, Number(req.query.limit) || 12));
      const offset = Math.max(0, Math.min(240, Number(req.query.offset) || 0));

      const facets: string[][] = [[`project_type:${projectType}`]];
      if (mcVersion) {
        facets.push([`versions:${mcVersion}`]);
      }
      if (projectType === 'mod' && ['fabric', 'forge', 'neoforge', 'quilt'].includes(rawLoader)) {
        facets.push([`categories:${rawLoader}`]);
      }

      const params = new URLSearchParams({
        limit: String(limit),
        offset: String(offset),
        index,
        facets: JSON.stringify(facets),
      });
      if (q) params.set('query', q);

      const mrResp = await fetch(`https://api.modrinth.com/v2/search?${params.toString()}`, {
        headers: {
          'User-Agent': 'Pan-Launcher/2.2.0 (https://modrinth.com)',
          Accept: 'application/json',
        },
        signal: AbortSignal.timeout(12000),
      });
      if (!mrResp.ok) {
        res.status(502).json({ ok: false, error: `Modrinth respondió HTTP ${mrResp.status}.` });
        return;
      }
      const data = await mrResp.json() as {
        total_hits?: number;
        hits?: Array<{
          project_id?: string;
          slug?: string;
          title?: string;
          description?: string;
          author?: string;
          icon_url?: string;
          downloads?: number;
          categories?: string[];
          display_categories?: string[];
          versions?: string[];
          latest_version?: string;
          date_modified?: string;
        }>;
      };
      const hits = Array.isArray(data.hits)
        ? data.hits.map((h) => ({
            projectId: String(h.project_id || h.slug || ''),
            slug: String(h.slug || ''),
            title: String(h.title || h.slug || 'Modrinth Project'),
            description: String(h.description || ''),
            author: String(h.author || 'Modrinth'),
            iconUrl: typeof h.icon_url === 'string' && /^https:\/\//i.test(h.icon_url) ? h.icon_url : '',
            downloads: Number(h.downloads || 0),
            categories: Array.isArray(h.categories) ? h.categories.slice(0, 6) : [],
            versions: Array.isArray(h.versions) ? h.versions : [],
            latestVersion: String(h.latest_version || ''),
            projectType,
          }))
        : [];
      res.json({
        ok: true,
        source: 'modrinth',
        totalHits: Number(data.total_hits || hits.length),
        hits,
      });
    } catch (err) {
      res.status(502).json({
        ok: false,
        error: err instanceof Error ? err.message : 'No se pudo conectar con Modrinth.',
      });
    }
  });

  app.get('/api/pan/modrinth/versions/:projectId', async (req, res) => {
    try {
      const projectId = String(req.params.projectId || '').trim();
      if (!/^[A-Za-z0-9_-]{2,64}$/.test(projectId)) {
        res.status(400).json({ ok: false, error: 'ID de proyecto Modrinth no válido.' });
        return;
      }
      const projectType = String(req.query.projectType || 'mod').toLowerCase() === 'resourcepack'
        ? 'resourcepack'
        : 'mod';
      const mcVersion = String(req.query.mcVersion || '').trim();
      const rawLoader = String(req.query.loader || '').trim().toLowerCase();

      const queryVersions = async (useVersion: boolean, useLoader: boolean) => {
        const params = new URLSearchParams();
        if (useVersion && mcVersion) params.set('game_versions', JSON.stringify([mcVersion]));
        if (projectType === 'mod' && useLoader && ['fabric', 'forge', 'neoforge', 'quilt'].includes(rawLoader)) {
          params.set('loaders', JSON.stringify([rawLoader]));
        }
        const qs = params.toString();
        const url = `https://api.modrinth.com/v2/project/${encodeURIComponent(projectId)}/version${qs ? `?${qs}` : ''}`;
        const r = await fetch(url, {
          headers: {
            'User-Agent': 'Pan-Launcher/2.2.0',
            Accept: 'application/json',
          },
          signal: AbortSignal.timeout(12000),
        });
        if (!r.ok) return [];
        const arr = await r.json();
        return Array.isArray(arr) ? arr : [];
      };

      let list = await queryVersions(Boolean(mcVersion), Boolean(rawLoader));
      let fallbackReason = '';
      if (!list.length && mcVersion && rawLoader && projectType === 'mod') {
        list = await queryVersions(false, true);
        if (list.length) fallbackReason = `No hubo build exacta para ${mcVersion}; usando última versión de ${rawLoader}.`;
      }
      if (!list.length && mcVersion) {
        list = await queryVersions(false, false);
        if (list.length) fallbackReason = `No hubo build exacta para ${mcVersion}; usando última versión disponible.`;
      }
      if (!list.length) {
        res.status(404).json({ ok: false, error: 'Este proyecto no tiene archivos descargables en Modrinth.' });
        return;
      }

      const preferredExt = projectType === 'resourcepack' ? '.zip' : '.jar';
      const ordered = [
        ...list.filter((v) => v && v.version_type === 'release'),
        ...list.filter((v) => v && v.version_type !== 'release'),
      ];
      let chosenVersion: Record<string, unknown> | null = null;
      let chosenFile: { url?: string; filename?: string; size?: number; primary?: boolean; hashes?: { sha1?: string } } | null = null;

      for (const ver of ordered) {
        const files = Array.isArray(ver?.files) ? ver.files : [];
        const match = files.find((f: { filename?: string; primary?: boolean }) => f?.primary && String(f.filename || '').toLowerCase().endsWith(preferredExt))
          || files.find((f: { filename?: string }) => String(f?.filename || '').toLowerCase().endsWith(preferredExt))
          || files.find((f: { primary?: boolean }) => Boolean(f?.primary))
          || files[0];
        if (match && typeof match.url === 'string' && typeof match.filename === 'string') {
          chosenVersion = ver;
          chosenFile = match;
          break;
        }
      }

      if (!chosenVersion || !chosenFile || !chosenFile.url || !chosenFile.filename) {
        res.status(404).json({ ok: false, error: 'No se encontró ningún archivo .jar o .zip descargable.' });
        return;
      }

      res.json({
        ok: true,
        projectId,
        versionId: String(chosenVersion.id || ''),
        versionNumber: String(chosenVersion.version_number || ''),
        gameVersions: Array.isArray(chosenVersion.game_versions) ? chosenVersion.game_versions : [],
        loaders: Array.isArray(chosenVersion.loaders) ? chosenVersion.loaders : [],
        filename: String(chosenFile.filename).replace(/[\\/]/g, ''),
        url: chosenFile.url,
        size: Number(chosenFile.size || 0),
        sha1: String(chosenFile.hashes?.sha1 || ''),
        fallbackReason,
      });
    } catch (err) {
      res.status(502).json({
        ok: false,
        error: err instanceof Error ? err.message : 'Error consultando archivos en Modrinth.',
      });
    }
  });

  app.post('/api/pan/modrinth/download', async (req, res) => {
    try {
      const rawUrl = typeof req.body?.url === 'string' ? req.body.url.trim() : '';
      let parsed: URL;
      try {
        parsed = new URL(rawUrl);
      } catch {
        res.status(400).json({ ok: false, error: 'URL de descarga no válida.' });
        return;
      }
      const host = parsed.hostname.toLowerCase();
      if (parsed.protocol !== 'https:' || (host !== 'cdn.modrinth.com' && !host.endsWith('.modrinth.com'))) {
        res.status(403).json({ ok: false, error: 'Solo se permiten descargas desde cdn.modrinth.com.' });
        return;
      }
      const dlResp = await fetch(parsed.toString(), {
        headers: { 'User-Agent': 'Pan-Launcher/2.2.0' },
        signal: AbortSignal.timeout(45000),
      });
      if (!dlResp.ok) {
        res.status(502).json({ ok: false, error: `Modrinth CDN respondió HTTP ${dlResp.status}.` });
        return;
      }
      const arr = await dlResp.arrayBuffer();
      if (arr.byteLength > 64 * 1024 * 1024) {
        res.status(413).json({ ok: false, error: 'El archivo supera el límite de 64 MB.' });
        return;
      }
      res.setHeader('Content-Type', 'application/octet-stream');
      res.setHeader('Cache-Control', 'no-store');
      res.send(Buffer.from(arr));
    } catch (err) {
      res.status(502).json({
        ok: false,
        error: err instanceof Error ? err.message : 'No se pudo descargar el archivo desde Modrinth.',
      });
    }
  });

  app.get('/api/pan/default-skins', (_req, res) => {
    if (!cachedDefaultSkins) {
      cachedDefaultSkins = [generateDefaultPngSkin('steve'), generateDefaultPngSkin('alex')];
    }
    res.json({ items: cachedDefaultSkins });
  });

  app.post('/api/pan/performance-eval', (req, res) => {
    try {
      const body = req.body || {};
      const presetKey: 'pvp' | 'survival' | 'potato' | 'shaders' =
        body.presetId === 'survival' || body.presetId === 'potato' || body.presetId === 'shaders'
          ? body.presetId
          : 'pvp';
      const defaultVideo = PRESET_VIDEO_MAP[presetKey];
      const defaultJvm = INITIAL_PROFILES[0].jvm;
      const defaultNetwork = INITIAL_PROFILES[0].network;

      let mods = INITIAL_MODS.map((m) => ({ ...m }));
      if (Array.isArray(body.mods) && body.mods.length > 0) {
        if (typeof body.mods[0] === 'string') {
          const activeIds = new Set(body.mods.map(String));
          mods = INITIAL_MODS.map((m) => ({ ...m, enabled: activeIds.has(m.id) }));
        } else {
          const byId = new Map(INITIAL_MODS.map((m) => [m.id, m]));
          mods = body.mods.map((raw: Record<string, unknown>) => {
            const base = byId.get(String(raw?.id || ''));
            return {
              id: String(raw?.id || base?.id || 'custom'),
              name: String(raw?.name || base?.name || 'Custom Mod'),
              version: String(raw?.version || base?.version || '1.0.0'),
              category: (raw?.category as (typeof INITIAL_MODS)[number]['category']) || base?.category || 'render',
              fpsBoostPercent: Number(raw?.fpsBoostPercent ?? base?.fpsBoostPercent ?? 10),
              ramSavedMb: Number(raw?.ramSavedMb ?? base?.ramSavedMb ?? 0),
              frametimeReductionMs: Number(raw?.frametimeReductionMs ?? base?.frametimeReductionMs ?? 0.5),
              enabled: raw?.enabled !== undefined ? Boolean(raw.enabled) : true,
              conflictsWith: Array.isArray(raw?.conflictsWith)
                ? raw.conflictsWith.map(String)
                : base?.conflictsWith || [],
              description: String(raw?.description || base?.description || ''),
              loaders: Array.isArray(raw?.loaders) ? raw.loaders.map(String) : base?.loaders || ['Fabric'],
            };
          });
        }
      } else if (Array.isArray(body.mods) && body.mods.length === 0) {
        mods = INITIAL_MODS.map((m) => ({ ...m, enabled: false }));
      }

      const video = { ...defaultVideo, ...(body.video && typeof body.video === 'object' ? body.video : {}) };
      const ramGbFromMb =
        typeof body.ramMb === 'number' && Number.isFinite(body.ramMb)
          ? Math.max(1, Math.round(body.ramMb / 1024))
          : defaultJvm.ramGb;
      const jvm = {
        ...defaultJvm,
        ramGb: ramGbFromMb,
        ...(body.jvm && typeof body.jvm === 'object' ? body.jvm : {}),
      };
      const network = {
        ...defaultNetwork,
        ...(body.network && typeof body.network === 'object' ? body.network : {}),
      };
      const hardwareTier =
        body.hardwareTier === 'low' || body.hardwareTier === 'high' ? body.hardwareTier : 'mid';
      const estimate = estimatePerformance(mods, video, jvm, hardwareTier);
      const conflicts = detectModConflicts(mods);
      const mcVer = typeof body.mcVersion === 'string' ? body.mcVersion : undefined;
      const jvmArgs = generateJvmArgs(jvm, mcVer);
      const optionsTxt = generateOptionsTxt(video, network);
      res.json({ estimate, conflicts, jvmArgs, optionsTxt });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Datos de rendimiento no válidos.',
      });
    }
  });

  app.post('/api/mc/ping', async (req, res) => {
    const address = typeof req.body?.address === 'string' ? req.body.address : '';
    if (!address.trim()) {
      res.status(400).json({ error: 'Dirección de servidor requerida' });
      return;
    }
    const result = await pingMinecraftServer(address);
    res.json(result);
  });

  app.get('/api/mc/versions', async (_req, res) => {
    if (cachedVersions) {
      res.json(cachedVersions);
      return;
    }
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 2500);
      const response = await fetch('https://piston-meta.mojang.com/mc/game/version_manifest_v2.json', {
        signal: controller.signal,
      });
      clearTimeout(timer);
      if (response.ok) {
        const data = (await response.json()) as {
          latest: { release: string; snapshot: string };
          versions: Array<{ id: string; type: string }>;
        };
        const releases = data.versions
          .filter((v) => v.type === 'release')
          .slice(0, 20)
          .map((v) => ({ id: v.id, type: v.type }));
        cachedVersions = { latest: data.latest, versions: releases };
        res.json(cachedVersions);
        return;
      }
    } catch {
      // Fallback curated list if network is restricted
    }

    res.json({
      latest: { release: '26.3', snapshot: '26w14a' },
      versions: [
        { id: '26.3', type: 'release' },
        { id: '26.2', type: 'release' },
        { id: '1.21.11', type: 'release' },
        { id: '1.21.4', type: 'release' },
        { id: '1.21.3', type: 'release' },
        { id: '1.21.1', type: 'release' },
        { id: '1.20.4', type: 'release' },
        { id: '1.20.1', type: 'release' },
        { id: '1.19.4', type: 'release' },
        { id: '1.18.2', type: 'release' },
        { id: '1.16.5', type: 'release' },
        { id: '1.12.2', type: 'release' },
        { id: '1.8.9', type: 'release' },
      ],
    });
  });

  // Modrinth FPS resolver hoisted above Android export route

  app.post('/api/mc/resolve-mods', async (req, res) => {
    const rawModIds: unknown[] = Array.isArray(req.body?.modIds) ? req.body.modIds : [];
    const modIds = rawModIds.slice(0, 32).map((v) => String(v)).filter((id: string) => /^[a-z0-9_-]{1,40}$/i.test(id));
    const rawMcVer = typeof req.body?.mcVersion === 'string' ? req.body.mcVersion.trim() : '1.21.4';
    const mcVersion = /^[A-Za-z0-9._+-]{1,64}$/.test(rawMcVer) ? rawMcVer : '1.21.4';
    const rawLoader = typeof req.body?.loader === 'string' ? req.body.loader.trim() : 'Fabric';
    const allowedLoaders = new Set(['vanilla', 'fabric', 'forge', 'neoforge', 'quilt']);
    const loader = allowedLoaders.has(rawLoader.toLowerCase()) ? rawLoader : 'Fabric';
    const resolved = await resolveModsFromModrinth(modIds, mcVersion, loader);
    res.json({ mcVersion, loader, mods: resolved });
  });

  app.post('/api/mc/export-mrpack', async (req, res) => {
    const rawModIds: unknown[] = Array.isArray(req.body?.modIds) ? req.body.modIds : [];
    const modIds = rawModIds.slice(0, 32).map((v) => String(v)).filter((id: string) => /^[a-z0-9_-]{1,40}$/i.test(id));
    const rawMcVer = typeof req.body?.mcVersion === 'string' ? req.body.mcVersion.trim() : '1.21.4';
    if (!/^[A-Za-z0-9._+-]{1,64}$/.test(rawMcVer)) {
      res.status(400).json({ error: 'Versión de Minecraft no válida' });
      return;
    }
    const mcVersion = rawMcVer;
    const rawLoader = typeof req.body?.loader === 'string' ? req.body.loader.trim() : 'Fabric';
    const allowedLoaders = new Set(['vanilla', 'fabric', 'forge', 'neoforge', 'quilt']);
    if (!allowedLoaders.has(rawLoader.toLowerCase())) {
      res.status(400).json({ error: 'Loader no válido' });
      return;
    }
    const loader = rawLoader;
    const rawProfileName = typeof req.body?.profileName === 'string' ? req.body.profileName : 'Pan-Launcher';
    const profileName = rawProfileName.replace(/[\x00-\x1F\x7F]/g, '').trim().slice(0, 80) || 'Pan-Launcher';
    const optionsTxt = typeof req.body?.optionsTxt === 'string' ? req.body.optionsTxt.slice(0, 65536) : '';
    const jvmArgs = typeof req.body?.jvmArgs === 'string' ? req.body.jvmArgs.slice(0, 16384) : '';

    const resolved = await resolveModsFromModrinth(modIds, mcVersion, loader);
    const dependencies: Record<string, string> = { minecraft: mcVersion };
    const lowLoader = loader.toLowerCase();
    const reqLoaderVersion = typeof req.body?.loaderVersion === 'string' ? req.body.loaderVersion.trim().slice(0, 64) : '';
    let resolvedLoaderVer = reqLoaderVersion;
    if (!resolvedLoaderVer && lowLoader !== 'vanilla') {
      try {
        const cat = await getPanLoaderCatalog(lowLoader as 'fabric' | 'quilt' | 'forge' | 'neoforge', mcVersion);
        if (cat.items.length > 0) resolvedLoaderVer = cat.items[0].id;
      } catch {
        // Fallback below
      }
    }
    if (lowLoader === 'neoforge') {
      dependencies['neoforge'] = resolvedLoaderVer || '21.4.0-beta';
    } else if (lowLoader === 'forge') {
      dependencies['forge'] = resolvedLoaderVer || '54.1.0';
    } else if (lowLoader === 'quilt') {
      dependencies['quilt-loader'] = resolvedLoaderVer || '0.28.0';
    } else if (lowLoader === 'fabric') {
      dependencies['fabric-loader'] = resolvedLoaderVer || (requiredJavaForVersion(mcVersion) >= 25 ? '0.20.1' : '0.16.14');
    }

    const indexJson = {
      formatVersion: 1,
      game: 'minecraft',
      versionId: `pan-launcher-${mcVersion}`,
      name: profileName,
      summary: 'Pack optimizado para máximo FPS generado con Pan-Launcher',
      files: resolved.map((m) => ({
        path: `mods/${m.filename}`,
        hashes: {
          ...(m.sha1 ? { sha1: m.sha1 } : {}),
          ...(m.sha512 ? { sha512: m.sha512 } : {}),
        },
        env: { client: 'required', server: 'optional' },
        downloads: [m.url],
        fileSize: m.size || 0,
      })),
      dependencies,
    };

    const zip = new JSZip();
    zip.file('modrinth.index.json', JSON.stringify(indexJson, null, 2));
    if (optionsTxt) {
      zip.file('overrides/options.txt', optionsTxt);
    }
    if (jvmArgs) {
      zip.file('overrides/pan-launcher-jvm-args.txt', jvmArgs);
    }
    if (['fabric', 'quilt', 'neoforge', 'forge'].includes(lowLoader) && modIds.includes('pan-client')) {
      zip.file('overrides/config/pan-client.json', generatePanClientJson(req.body?.panClient));
      const panClientJarPath = path.resolve(__dirname, 'public/assets/mods/pan-client.jar');
      if (fs.existsSync(panClientJarPath)) {
        try {
          zip.file('overrides/mods/pan-client.jar', fs.readFileSync(panClientJarPath));
        } catch {
          // Ignore unreadable bundled jar
        }
      }
    }

    const buffer = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
    const safeVer = mcVersion.replace(/[^a-zA-Z0-9._-]/g, '') || 'pack';
    res.setHeader('Content-Type', 'application/x-modrinth-modpack+zip');
    res.setHeader('Content-Disposition', `attachment; filename="Pan-Launcher-${safeVer}.mrpack"`);
    res.send(buffer);
  });

  let cachedPcBundle: {
    cacheKey: string;
    version: string;
    zipBase64: string;
    zipBuffer: Buffer;
    winExeBundleBuffer: Buffer;
    winScriptBundleBuffer: Buffer;
  } | null = null;

  async function getDistZipBundle(): Promise<{
    version: string;
    zipBase64: string;
    zipBuffer: Buffer;
    winExeBundleBuffer: Buffer;
    winScriptBundleBuffer: Buffer;
  }> {
    const distDir = path.resolve(__dirname, 'dist');
    const distIndex = path.join(distDir, 'index.html');
    if (!fs.existsSync(distIndex)) {
      await viteBuild({ root: __dirname, logLevel: 'silent' });
    }
    const hostExePath = path.resolve(__dirname, 'native/pan-host.exe');
    if (!fs.existsSync(hostExePath)) {
      throw new Error('Falta native/pan-host.exe para construir Pan-Launcher.exe');
    }
    const stat = fs.statSync(distIndex);
    const hostStat = fs.statSync(hostExePath);
    const cacheKey = `${stat.mtimeMs}:${hostStat.mtimeMs}`;
    if (cachedPcBundle && cachedPcBundle.cacheKey === cacheKey) {
      return {
        version: cachedPcBundle.version,
        zipBase64: cachedPcBundle.zipBase64,
        zipBuffer: cachedPcBundle.zipBuffer,
        winExeBundleBuffer: cachedPcBundle.winExeBundleBuffer,
        winScriptBundleBuffer: cachedPcBundle.winScriptBundleBuffer,
      };
    }

    const distEntries: Array<{ rel: string; data: Buffer }> = [];
    const walk = (dir: string) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        const rel = path.relative(distDir, full).replace(/\\/g, '/');
        if (rel === 'assets/aistudio' || rel.startsWith('assets/aistudio/')) {
          continue;
        }
        if (entry.isDirectory()) {
          walk(full);
        } else if (entry.isFile()) {
          distEntries.push({ rel, data: fs.readFileSync(full) });
        }
      }
    };
    walk(distDir);

    const zip = new JSZip();
    const winScriptZip = new JSZip();
    const winExeZip = new JSZip();

    for (const item of distEntries) {
      zip.file(item.rel, item.data);
      winScriptZip.file(`app/${item.rel}`, item.data);
      winExeZip.file(`app/${item.rel}`, item.data);
    }

    const version = String(Math.round(stat.mtimeMs));
    const withUtf8Bom = (s: string) => `\uFEFF${s}`;
    const commonWinFiles: Array<{ rel: string; content: string | Buffer }> = [
      { rel: 'server.ps1', content: withUtf8Bom(buildWindowsServerPs1()) },
      { rel: 'launch.ps1', content: withUtf8Bom(buildWindowsLaunchPs1()) },
      { rel: 'start-server.cmd', content: buildWindowsStartServerCmd() },
      { rel: 'appbin/PanLauncherApp.cs', content: buildWindowsPanAppCs() },
      { rel: 'version.txt', content: version },
    ];
    for (const f of commonWinFiles) {
      winScriptZip.file(f.rel, f.content);
    }
    winExeZip.file('version.txt', version);

    winExeZip.file('Pan-Launcher.exe', fs.readFileSync(hostExePath));

    const [zipBuffer, winScriptBundleBuffer, winExeBundleBuffer] = await Promise.all([
      zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE', compressionOptions: { level: 6 } }),
      winScriptZip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE', compressionOptions: { level: 6 } }),
      winExeZip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE', compressionOptions: { level: 6 } }),
    ]);

    const zipBase64 = zipBuffer.toString('base64');
    cachedPcBundle = {
      cacheKey,
      version,
      zipBase64,
      zipBuffer,
      winExeBundleBuffer,
      winScriptBundleBuffer,
    };
    return { version, zipBase64, zipBuffer, winExeBundleBuffer, winScriptBundleBuffer };
  }

  let cachedAndroidStarterJars: { fetchedAt: number; jars: Array<{ filename: string; buf: Buffer }>; slugs: string[] } | null = null;

  function resolveApkDistribution(): {
    available: boolean;
    source: 'local' | 'external' | 'none';
    filename: string;
    sizeBytes: number;
    filePath?: string;
    externalUrl?: string;
    downloadUrl: string | null;
  } {
    const apkPath = path.resolve(__dirname, 'release/launcher-mobile.apk');
    try {
      if (fs.existsSync(apkPath)) {
        const stat = fs.statSync(apkPath);
        if (stat.isFile() && stat.size > 256 && stat.size <= 250 * 1024 * 1024) {
          const buf = fs.readFileSync(apkPath);
          if (isValidApkArchive(buf)) {
            return {
              available: true,
              source: 'local',
              filename: 'launcher-mobile.apk',
              sizeBytes: stat.size,
              filePath: apkPath,
              downloadUrl: '/api/pc/download-app?os=android&format=apk',
            };
          }
        }
      }
    } catch {
      // Ignore unreadable APK candidate and check external fallback
    }

    const externalUrl = validateApkExternalUrl(process.env.PAN_MOBILE_APK_URL);
    if (externalUrl) {
      return {
        available: true,
        source: 'external',
        filename: 'launcher-mobile.apk',
        sizeBytes: 0,
        externalUrl,
        downloadUrl: '/api/pc/download-app?os=android&format=apk',
      };
    }

    return {
      available: false,
      source: 'none',
      filename: 'launcher-mobile.apk',
      sizeBytes: 0,
      downloadUrl: null,
    };
  }

  app.get('/api/pc/native-status', (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json(inspectNativeExeStatus(__dirname));
  });

  app.get('/api/pc/apk-status', (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const info = resolveApkDistribution();
    const nativeExe = inspectNativeExeStatus(__dirname);
    res.json({
      available: info.available,
      source: info.source,
      filename: info.filename,
      sizeBytes: info.sizeBytes,
      downloadUrl: info.downloadUrl,
      nativeExe,
    });
  });

  app.get('/api/pc/download-app', async (req, res) => {
    try {
      const rawOs = String(req.query.os || 'windows').toLowerCase();
      const osTarget =
        rawOs === 'mac' || rawOs === 'macos' || rawOs === 'darwin'
          ? 'mac'
          : rawOs === 'linux' || rawOs === 'unix'
            ? 'linux'
            : rawOs === 'android' || rawOs === 'mobile'
              ? 'android'
              : 'windows';
      const format = typeof req.query.format === 'string' ? req.query.format.toLowerCase() : 'exe';
      res.setHeader('Cache-Control', 'no-store');
      if (osTarget === 'android') {
        if (format === 'apk') {
          const apkInfo = resolveApkDistribution();
          if (apkInfo.source === 'local' && apkInfo.filePath) {
            res.setHeader('Content-Type', 'application/vnd.android.package-archive');
            res.setHeader('Content-Disposition', 'attachment; filename="launcher-mobile.apk"');
            res.sendFile(apkInfo.filePath);
            return;
          }
          if (apkInfo.source === 'external' && apkInfo.externalUrl) {
            res.redirect(302, apkInfo.externalUrl);
            return;
          }
          res.status(404).json({
            error:
              'launcher-mobile.apk aun no esta publicado en release/. Compilalo con GitHub Actions (.github/workflows/build-android-apk.yml) o Android Studio.',
          });
          return;
        }
        const lang = req.query.lang === 'en' ? 'en' : 'es';
        const starterZip = new JSZip();
        starterZip.folder('mods');
        starterZip.folder('resourcepacks');

        const addedStarterMods: string[] = [];
        let fallbackSlugs: string[] = [];
        try {
          if (!cachedAndroidStarterJars || Date.now() - cachedAndroidStarterJars.fetchedAt > 15 * 60 * 1000) {
            const starterEntries = await Promise.race([
              resolveModsFromModrinth(['sodium', 'lithium', 'ferritecore', 'entityculling', 'immediatelyfast', 'dynamic-fps'], '1.21.4', 'Fabric'),
              new Promise<ModrinthFileEntry[]>((resolve) => setTimeout(() => resolve([]), 2600)),
            ]);
            const jars: Array<{ filename: string; buf: Buffer }> = [];
            const slugs: string[] = [];
            await Promise.all(
              starterEntries.map(async (entry) => {
                const safeJar = sanitizeArchiveEntryName(entry.filename, '.jar');
                try {
                  const parsedUrl = new URL(entry.url);
                  if (parsedUrl.protocol !== 'https:' || !parsedUrl.hostname.endsWith('modrinth.com')) return;
                  const jarResp = await fetchWithTimeout(entry.url, 'application/java-archive,application/octet-stream', 3000);
                  if (!jarResp.ok) {
                    slugs.push(`${entry.name} (${safeJar})`);
                    return;
                  }
                  const jarBuf = Buffer.from(await jarResp.arrayBuffer());
                  if (jarBuf.length >= 4 && jarBuf.length <= 25 * 1024 * 1024 && jarBuf[0] === 0x50 && jarBuf[1] === 0x4b) {
                    jars.push({ filename: safeJar, buf: jarBuf });
                  }
                } catch {
                  slugs.push(`${entry.name} (${safeJar})`);
                }
              })
            );
            cachedAndroidStarterJars = { fetchedAt: Date.now(), jars, slugs };
          }
          for (const item of cachedAndroidStarterJars.jars) {
            starterZip.file(`mods/${item.filename}`, item.buf);
            addedStarterMods.push(item.filename);
          }
          fallbackSlugs = cachedAndroidStarterJars.slugs;
        } catch {
          // Proceed cleanly without starter mods if Modrinth is unreachable
        }

        const readmeOpts = {
          lang: lang as 'es' | 'en',
          mcVersion: '1.21.4',
          loader: 'Fabric',
          profileName: 'Pan-Launcher Mobile (launcher-mobile)',
          ramMb: 2048,
          modFilenames: addedStarterMods,
          resourcePackFilenames: [],
          modrinthSlugs: fallbackSlugs,
        };
        starterZip.file('options.txt', generateOptionsTxt(PRESET_VIDEO_MAP.pvp, INITIAL_PROFILES[0].network));
        starterZip.file('pan-jvm-args.txt', buildAndroidJvmArgs(2048, 'G1GC', '1.21.4'));
        starterZip.file('INSTALAR_EN_ANDROID.html', buildAndroidInstallGuideHtml(readmeOpts));
        starterZip.file('LEEME_LAUNCHER_MOBILE.txt', buildAndroidPackReadme(readmeOpts));

        try {
          const { zipBuffer, version } = await getDistZipBundle();
          starterZip.file('launcher-mobile/app.zip', zipBuffer);
          starterZip.file('launcher-mobile-termux.sh', buildAndroidMobileTermuxSh(version), { unixPermissions: '755' });
        } catch {
          starterZip.file('launcher-mobile-termux.sh', buildAndroidMobileTermuxSh('1.0.0'), { unixPermissions: '755' });
        }

        const buf = await starterZip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE', compressionOptions: { level: 6 } });
        res.setHeader('Content-Type', 'application/zip');
        res.setHeader('Content-Disposition', 'attachment; filename="launcher-mobile.zip"');
        res.send(buf);
        return;
      }

      const { version, zipBase64, winExeBundleBuffer, winScriptBundleBuffer } = await getDistZipBundle();
      if (osTarget === 'mac') {
        if (format === 'command') {
          const cmdScript = buildMacSelfContainedCommand(zipBase64, version);
          res.setHeader('Content-Type', 'text/x-shellscript; charset=utf-8');
          res.setHeader('Content-Disposition', 'attachment; filename="Pan-Launcher.command"');
          res.send(cmdScript);
          return;
        }
        const script = buildUnixSelfContainedSh(zipBase64, version);
        if (format === 'sh') {
          res.setHeader('Content-Type', 'text/x-shellscript; charset=utf-8');
          res.setHeader('Content-Disposition', 'attachment; filename="Pan-Launcher.sh"');
          res.send(script);
          return;
        }
        const pkg = new JSZip();
        pkg.file('Pan-Launcher.command', buildMacCommandWrapper(), { unixPermissions: '755' });
        pkg.file('Pan-Launcher.sh', script, { unixPermissions: '755' });
        pkg.file('LEEME_MACOS.txt', buildMacReadmeTxt());
        const buf = await pkg.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
        res.setHeader('Content-Type', 'application/zip');
        res.setHeader('Content-Disposition', 'attachment; filename="Pan-Launcher-macOS.zip"');
        res.send(buf);
        return;
      }

      if (osTarget === 'linux') {
        const script = buildUnixSelfContainedSh(zipBase64, version);
        if (format === 'zip') {
          const pkg = new JSZip();
          pkg.file('Pan-Launcher.sh', script, { unixPermissions: '755' });
          pkg.file('pan-launcher.desktop', buildLinuxDesktopEntry(), { unixPermissions: '755' });
          pkg.file('LEEME_LINUX.txt', buildLinuxReadmeTxt());
          const buf = await pkg.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
          res.setHeader('Content-Type', 'application/zip');
          res.setHeader('Content-Disposition', 'attachment; filename="Pan-Launcher-Linux.zip"');
          res.send(buf);
          return;
        }
        res.setHeader('Content-Type', 'text/x-shellscript; charset=utf-8');
        res.setHeader('Content-Disposition', 'attachment; filename="Pan-Launcher.sh"');
        res.send(script);
      } else if (format === 'bat') {
        const script = buildWindowsSelfContainedBat(zipBase64, version);
        res.setHeader('Content-Type', 'application/octet-stream');
        res.setHeader('Content-Disposition', 'attachment; filename="Pan-Launcher.bat"');
        res.send(script);
      } else {
        const stubPath = path.resolve(__dirname, 'native/pan-stub.exe');
        if (!fs.existsSync(stubPath)) {
          throw new Error('Falta native/pan-stub.exe para construir Pan-Launcher-Setup.exe');
        }
        const stubBuffer = fs.readFileSync(stubPath);
        const exeBuffer = buildWindowsExe(stubBuffer, winExeBundleBuffer, version);
        if (format === 'zip') {
          const pkg = new JSZip();
          pkg.file('Instalar-Guiado.cmd', buildWindowsGuidedCmd());
          pkg.file('setup-gui.ps1', `\uFEFF${buildWindowsGuidedGuiPs1(version)}`);
          pkg.file('app-bundle.zip', winScriptBundleBuffer);
          pkg.file(
            'LEEME_SI_WINDOWS_BLOQUEA.txt',
            [
              'INSTALADOR OFICIAL DE PAN-LAUNCHER (WINDOWS 10 / 11)',
              '====================================================',
              '',
              '1. Haz clic derecho en Pan-Launcher-Windows.zip -> "Extraer todo..." en una carpeta.',
              '2. Haz doble clic en: Instalar-Guiado.cmd',
              '   Abre el asistente de 4 pasos de Pan-Launcher (sin ejecutables .exe sin firma).',
              '3. Incluye soporte completo para Mods (.jar), Resource Packs (.zip), Java 25 y carpeta compartida.',
              '   Los Resource Packs (.zip) se guardan en:',
              '   - %LOCALAPPDATA%\\Pan-launcher\\shared\\resourcepacks',
              '   - %APPDATA%\\.minecraft\\resourcepacks',
              '',
              'Nota: Si ya tenias una version anterior, Instalar-Guiado.cmd actualiza encima sin borrar tus mods ni mundos.',
              '',
            ].join('\r\n')
          );
          const buf = await pkg.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
          res.setHeader('Content-Type', 'application/zip');
          res.setHeader('Content-Disposition', 'attachment; filename="Pan-Launcher-Windows.zip"');
          res.send(buf);
          return;
        }
        res.setHeader('Content-Type', 'application/vnd.microsoft.portable-executable');
        res.setHeader('Content-Disposition', 'attachment; filename="Pan-Launcher-Setup.exe"');
        res.send(exeBuffer);
      }
    } catch (err) {
      console.error('Error building PC app bundle:', err);
      res.status(500).json({ error: 'No se pudo generar el instalador local de Pan-Launcher.' });
    }
  });

  const isProd = process.env.NODE_ENV === 'production';
  if (!isProd) {
    const vite = await createViteServer({
      server: { middlewareMode: true, hmr: false },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(__dirname, 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  const PORT = Number(process.env.PORT) || 3000;
  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Pan-Launcher server listening on http://0.0.0.0:${PORT}`);
    if (fs.existsSync(path.resolve(__dirname, 'dist/index.html'))) {
      void getDistZipBundle().catch(() => {});
    }
  });
}

startServer();
