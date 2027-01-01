import fs from 'node:fs';
import path from 'node:path';

export interface NativeExeStatus {
  ready: boolean;
  hostPresent: boolean;
  stubPresent: boolean;
  panClientJarPresent: boolean;
  hasBedrock: boolean;
  hasMsAuth: boolean;
  missingCapabilities: string[];
  hostSizeBytes: number;
  stubSizeBytes: number;
  hostMtimeMs: number | null;
}

export function inspectNativeHostBuffer(buf: Buffer): {
  hasBedrock: boolean;
  hasMsAuth: boolean;
} {
  if (!buf || buf.length < 16) {
    return { hasBedrock: false, hasMsAuth: false };
  }
  const hasBedrock = buf.includes(Buffer.from('"bedrock":true', 'ascii'));
  const hasMsAuth = buf.includes(Buffer.from('"msAuth":true', 'ascii'));
  return { hasBedrock, hasMsAuth };
}

export function inspectNativeExeStatus(rootDir: string): NativeExeStatus {
  const hostPath = path.resolve(rootDir, 'native/pan-host.exe');
  const stubPath = path.resolve(rootDir, 'native/pan-stub.exe');
  const panClientCandidates = [
    path.resolve(rootDir, 'public/assets/mods/pan-client.jar'),
    path.resolve(rootDir, 'assets/mods/pan-client.jar'),
    path.resolve(rootDir, 'dist/assets/mods/pan-client.jar'),
  ];

  let hostPresent = false;
  let hostSizeBytes = 0;
  let hostMtimeMs: number | null = null;
  let hasBedrock = false;
  let hasMsAuth = false;

  try {
    if (fs.existsSync(hostPath)) {
      const st = fs.statSync(hostPath);
      if (st.isFile() && st.size > 1024) {
        hostPresent = true;
        hostSizeBytes = st.size;
        hostMtimeMs = Math.round(st.mtimeMs);
        const cap = inspectNativeHostBuffer(fs.readFileSync(hostPath));
        hasBedrock = cap.hasBedrock;
        hasMsAuth = cap.hasMsAuth;
      }
    }
  } catch {
    hostPresent = false;
  }

  let stubPresent = false;
  let stubSizeBytes = 0;
  try {
    if (fs.existsSync(stubPath)) {
      const st = fs.statSync(stubPath);
      if (st.isFile() && st.size > 1024) {
        stubPresent = true;
        stubSizeBytes = st.size;
      }
    }
  } catch {
    stubPresent = false;
  }

  let panClientJarPresent = false;
  for (const jarPath of panClientCandidates) {
    try {
      if (fs.existsSync(jarPath)) {
        const st = fs.statSync(jarPath);
        if (st.isFile() && st.size >= 512) {
          panClientJarPresent = true;
          break;
        }
      }
    } catch {
      // Ignore unreadable candidate
    }
  }

  const missingCapabilities: string[] = [];
  if (!hostPresent) missingCapabilities.push('pan-host.exe');
  if (!stubPresent) missingCapabilities.push('pan-stub.exe');
  if (!hasBedrock) missingCapabilities.push('bedrock');
  if (!hasMsAuth) missingCapabilities.push('msAuth');
  if (!panClientJarPresent) missingCapabilities.push('pan-client.jar');

  const ready = hostPresent && stubPresent && hasBedrock && hasMsAuth;
  return {
    ready,
    hostPresent,
    stubPresent,
    panClientJarPresent,
    hasBedrock,
    hasMsAuth,
    missingCapabilities,
    hostSizeBytes,
    stubSizeBytes,
    hostMtimeMs,
  };
}
