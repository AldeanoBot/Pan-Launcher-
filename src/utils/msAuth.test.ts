import assert from 'node:assert/strict';
import test from 'node:test';
import {
  DEFAULT_LIVE_CLIENT_ID,
  ENTRA_DEVICE_CODE_URL,
  LIVE_DEVICE_CODE_URL,
  formatDashedUuid,
  isValidEntraUuid,
  mapXstsErrorCode,
  resolveMsAuthMode,
  validateMsAuthUrl,
} from './msAuth';

test('resolveMsAuthMode defaults to zero-config Live Xbox device code', () => {
  const cfg = resolveMsAuthMode('');
  assert.equal(cfg.mode, 'live');
  assert.equal(cfg.clientId, DEFAULT_LIVE_CLIENT_ID);
  assert.equal(cfg.deviceCodeUrl, LIVE_DEVICE_CODE_URL);
  assert.equal(cfg.rpsPrefix, 't=');
});

test('resolveMsAuthMode selects Entra v2.0 when valid UUID Client ID is supplied', () => {
  const uuid = '12345678-1234-4123-8123-1234567890ab';
  assert.equal(isValidEntraUuid(uuid), true);
  assert.equal(isValidEntraUuid('not-a-uuid'), false);
  const cfg = resolveMsAuthMode(uuid);
  assert.equal(cfg.mode, 'entra');
  assert.equal(cfg.clientId, uuid);
  assert.equal(cfg.deviceCodeUrl, ENTRA_DEVICE_CODE_URL);
  assert.equal(cfg.rpsPrefix, 'd=');
});

test('validateMsAuthUrl strictly allows official Microsoft / Xbox / Mojang HTTPS hosts', () => {
  assert.equal(validateMsAuthUrl('https://login.live.com/oauth20_connect.srf').hostname, 'login.live.com');
  assert.equal(validateMsAuthUrl('https://api.minecraftservices.com/minecraft/profile').hostname, 'api.minecraftservices.com');
  assert.throws(() => validateMsAuthUrl('http://login.live.com/oauth20_connect.srf'));
  assert.throws(() => validateMsAuthUrl('https://evil.example.com/token'));
});

test('formatDashedUuid formats 32-char Mojang UUID cleanly', () => {
  assert.equal(
    formatDashedUuid('069a79f444e94726a5befca90e38aaf5'),
    '069a79f4-44e9-4726-a5be-fca90e38aaf5'
  );
  assert.equal(formatDashedUuid('invalid'), 'invalid');
});

test('mapXstsErrorCode provides human-readable Spanish guidance for known XSTS codes', () => {
  assert.match(mapXstsErrorCode(2148916233), /Xbox Live/i);
  assert.match(mapXstsErrorCode('2148916238'), /menor de edad|familiar/i);
  assert.match(mapXstsErrorCode('2148916236'), /edad/i);
});

test('frontend and backends agree on authenticated/declined/slow_down and account id/uuid contract', async () => {
  const fs = await import('node:fs');
  const path = await import('node:path');
  const root = process.cwd();

  const webBridge = fs.readFileSync(path.join(root, 'public/js/web-bridge.js'), 'utf8');
  assert.match(webBridge, /data\.status === 'authenticated' \|\| data\.status === 'complete'/);
  assert.match(webBridge, /data\.account\.uuid \|\| data\.account\.id/);
  assert.match(webBridge, /data\.status !== 'slow_down'/);

  const appJs = fs.readFileSync(path.join(root, 'public/js/app.js'), 'utf8');
  assert.match(appJs, /let intervalMs =/);
  assert.match(appJs, /poll\.status === 'authenticated' \|\| poll\.status === 'complete'/);
  assert.match(appJs, /poll\.status === 'slow_down'/);
  assert.match(appJs, /poll\.status === 'declined'/);

  const msAuthSrc = fs.readFileSync(path.join(root, 'src/utils/msAuth.ts'), 'utf8');
  assert.match(msAuthSrc, /id:\s*dashedUuid[\s\S]*uuid:\s*dashedUuid/);

  const panMc = fs.readFileSync(path.join(root, 'src/native/pan_mc.c'), 'utf8');
  assert.match(panMc, /"id\\":\\"%s\\",\\"uuid\\":\\"%s\\"/);
});

