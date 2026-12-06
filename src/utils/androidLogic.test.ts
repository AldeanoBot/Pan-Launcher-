import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import {
  buildAndroidInstallGuideHtml,
  buildAndroidJvmArgs,
  buildAndroidMobileTermuxSh,
  buildAndroidPackReadme,
  detectDevicePlatform,
  isValidApkArchive,
  sanitizeArchiveEntryName,
  validateApkExternalUrl,
} from './androidLogic';

test('detectDevicePlatform distinguishes Android phone, tablet, iOS, and desktop', () => {
  const androidPhone = detectDevicePlatform(
    'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36',
    5,
    390
  );
  assert.equal(androidPhone.isAndroid, true);
  assert.equal(androidPhone.isIOS, false);
  assert.equal(androidPhone.isMobile, true);
  assert.equal(androidPhone.recommendedAndroidLauncher, 'zalith');

  const iosPhone = detectDevicePlatform(
    'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148',
    5,
    390
  );
  assert.equal(iosPhone.isIOS, true);
  assert.equal(iosPhone.isAndroid, false);
  assert.equal(iosPhone.isMobile, true);

  const desktop = detectDevicePlatform(
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/126.0.0.0 Safari/537.36',
    0,
    1440
  );
  assert.equal(desktop.isAndroid, false);
  assert.equal(desktop.isIOS, false);
  assert.equal(desktop.isMobile, false);
});

test('sanitizeArchiveEntryName neutralizes path traversal and enforces extensions', () => {
  assert.equal(sanitizeArchiveEntryName('../../mods/Sodium 0.6.jar', '.jar'), 'Sodium 0.6.jar');
  assert.equal(sanitizeArchiveEntryName('C:\\packs\\PvP:Pack?.zip', '.zip'), 'PvP_Pack_.zip');
  assert.equal(sanitizeArchiveEntryName('...', '.zip'), 'pack-item.zip');
});

test('buildAndroidJvmArgs produces safe Android G1GC/Shenandoah flags clamped for mobile RAM', () => {
  const modernArgs = buildAndroidJvmArgs(3072, 'ZGC', '1.21.4');
  assert.ok(modernArgs.includes('-Xmx3072M'));
  assert.ok(modernArgs.includes('-XX:+UseG1GC'));

  const hugeArgs = buildAndroidJvmArgs(16384, 'Shenandoah', '26.3');
  assert.ok(hugeArgs.includes('-Xmx8192M'));
  assert.ok(hugeArgs.includes('-XX:+UseShenandoahGC'));

  const legacyArgs = buildAndroidJvmArgs(512, 'Shenandoah', '1.8.9');
  assert.ok(legacyArgs.includes('-Xmx1024M'));
  assert.ok(legacyArgs.includes('-XX:+UseG1GC'));
});

test('buildAndroidPackReadme and HTML/Termux helpers output valid launcher-mobile setup', () => {
  const esGuide = buildAndroidPackReadme({
    lang: 'es',
    mcVersion: '26.3',
    loader: 'Fabric',
    loaderVersion: '0.20.1',
    ramMb: 3072,
    modFilenames: ['sodium.jar'],
    resourcePackFilenames: ['pvp.zip'],
  });
  assert.ok(esGuide.includes('Zalith Launcher'));
  assert.ok(esGuide.includes('PojavLauncher'));
  assert.ok(esGuide.includes('Java 25'));
  assert.ok(esGuide.includes('MobileGlues'));
  assert.ok(esGuide.includes('launcher-mobile.zip'));

  const enGuide = buildAndroidPackReadme({
    lang: 'en',
    mcVersion: '1.8.9',
    loader: 'Forge',
    ramMb: 2048,
    modFilenames: [],
    resourcePackFilenames: ['1.8-pack.zip'],
  });
  assert.ok(enGuide.includes('Java 8'));
  assert.ok(enGuide.includes('MojoLauncher'));
  assert.ok(enGuide.includes('.minecraft/resourcepacks/'));

  const html = buildAndroidInstallGuideHtml({
    lang: 'en',
    mcVersion: '26.3',
    loader: 'Fabric',
    ramMb: 3072,
    modFilenames: ['sodium.jar'],
    resourcePackFilenames: ['pvp.zip'],
  });
  assert.match(html, /LAUNCHER-MOBILE/);
  assert.match(html, /Java 25/);
  assert.match(html, /launcher-mobile-termux\.sh/);

  const termuxSh = buildAndroidMobileTermuxSh('2.4.0');
  assert.match(termuxSh, /http\.server/);
  assert.match(termuxSh, /launcher-mobile\/app\.zip/);
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pan-mobile-test-'));
  try {
    const shFile = path.join(tmpDir, 'launcher-mobile-termux.sh');
    fs.writeFileSync(shFile, termuxSh, 'utf8');
    execFileSync('bash', ['-n', shFile]);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('validateApkExternalUrl and isValidApkArchive validate real HTTPS APK URLs and ZIP headers', () => {
  assert.equal(
    validateApkExternalUrl('https://github.com/user/pan-launcher/releases/latest/download/launcher-mobile.apk'),
    'https://github.com/user/pan-launcher/releases/latest/download/launcher-mobile.apk'
  );
  assert.equal(validateApkExternalUrl('javascript:alert(1)'), null);
  assert.equal(validateApkExternalUrl('http://evil.example.com/launcher-mobile.apk'), null);
  assert.equal(validateApkExternalUrl('https://user:pass@example.com/launcher-mobile.apk'), null);
  assert.equal(validateApkExternalUrl('https://example.com/launcher-mobile.zip'), null);

  const fakeZip = Buffer.from('PK\x03\x04\x14\x00\x00\x00random.txt..........', 'binary');
  assert.equal(isValidApkArchive(fakeZip), false);

  const validApkStub = Buffer.from('PK\x03\x04\x14\x00\x00\x00AndroidManifest.xml...', 'binary');
  assert.equal(isValidApkArchive(validApkStub), true);
});


