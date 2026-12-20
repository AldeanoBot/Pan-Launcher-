import test from 'node:test';
import assert from 'node:assert/strict';
import {
  BEDROCK_DEFAULT_PORT,
  BEDROCK_STORE_PRODUCT_ID,
  BEDROCK_UWP_FAMILY_NAME,
  buildBedrockLaunchUri,
  buildMicrosoftStoreUri,
  buildMicrosoftStoreWebUrl,
  classifyBedrockInstallOutcome,
  parseWindowsAppxStatusJson,
  sanitizeBedrockServer,
  validateBedrockPackFilename
} from './bedrock';

test('sanitizeBedrockServer normalizes host, port and server name safely', () => {
  const res = sanitizeBedrockServer({
    name: '  Hive|PvP?Server  ',
    host: 'bedrock://geo.hivebedrock.network:19132/',
    port: ''
  });
  assert.equal(res.ok, true);
  if (res.ok) {
    assert.equal(res.server.name, 'Hive PvP Server');
    assert.equal(res.server.host, 'geo.hivebedrock.network');
    assert.equal(res.server.port, 19132);
  }

  const defPort = sanitizeBedrockServer({ name: 'MiMundo', host: 'play.cubecraft.net' });
  assert.equal(defPort.ok, true);
  if (defPort.ok) {
    assert.equal(defPort.server.port, BEDROCK_DEFAULT_PORT);
  }

  const badPort = sanitizeBedrockServer({ name: 'Test', host: 'play.example.net', port: 99999 });
  assert.equal(badPort.ok, false);

  const badHost = sanitizeBedrockServer({ name: 'Test', host: 'bad host with spaces' });
  assert.equal(badHost.ok, false);
});

test('buildBedrockLaunchUri constructs official minecraft:// and addExternalServer URIs', () => {
  assert.equal(buildBedrockLaunchUri(), 'minecraft://');
  assert.equal(buildBedrockLaunchUri({ preview: true }), 'minecraft-preview://');
  assert.equal(
    buildBedrockLaunchUri({
      server: { name: 'The Hive', host: 'geo.hivebedrock.network', port: 19132 }
    }),
    'minecraft://?addExternalServer=The%20Hive|geo.hivebedrock.network:19132'
  );
});

test('Store URIs target official Minecraft for Windows Store product ID', () => {
  assert.equal(
    buildMicrosoftStoreUri(),
    `ms-windows-store://pdp/?ProductId=${BEDROCK_STORE_PRODUCT_ID}`
  );
  assert.equal(
    buildMicrosoftStoreWebUrl(),
    `https://apps.microsoft.com/detail/${BEDROCK_STORE_PRODUCT_ID}`
  );
});

test('validateBedrockPackFilename accepts only official Bedrock pack extensions', () => {
  const ok = validateBedrockPackFilename('C:\\Downloads\\PvP Texture!.mcpack');
  assert.equal(ok.ok, true);
  if (ok.ok) {
    assert.equal(ok.ext, '.mcpack');
    assert.equal(ok.filename, 'PvP Texture_.mcpack');
  }

  const addon = validateBedrockPackFilename('../../cool_addon.mcaddon');
  assert.equal(addon.ok, true);
  if (addon.ok) {
    assert.equal(addon.ext, '.mcaddon');
    assert.equal(addon.filename, 'cool_addon.mcaddon');
  }

  const bad = validateBedrockPackFilename('malicious.jar');
  assert.equal(bad.ok, false);
});

test('parseWindowsAppxStatusJson & classifyBedrockInstallOutcome handle installed and Store-required paths', () => {
  const parsed = parseWindowsAppxStatusJson(JSON.stringify({
    installed: true,
    version: '1.21.70.4',
    packageFamilyName: BEDROCK_UWP_FAMILY_NAME,
    previewInstalled: false,
    previewVersion: ''
  }));
  assert.equal(parsed.installed, true);
  assert.equal(parsed.version, '1.21.70.4');
  assert.equal(parsed.previewInstalled, false);

  const okNew = classifyBedrockInstallOutcome({
    installedAfter: true,
    exitCode: 0,
    output: 'Successfully installed'
  });
  assert.equal(okNew.ok, true);
  assert.equal(okNew.kind, 'installed');

  const needStore = classifyBedrockInstallOutcome({
    installedAfter: false,
    exitCode: 1,
    output: 'msstore source requires user account sign in / entitlement'
  });
  assert.equal(needStore.ok, false);
  assert.equal(needStore.kind, 'store_required');
  assert.equal(needStore.openStoreRecommended, true);

  const noWinget = classifyBedrockInstallOutcome({
    installedAfter: false,
    exitCode: 9009,
    wingetAvailable: false,
    output: 'winget is not recognized'
  });
  assert.equal(noWinget.kind, 'winget_missing');
  assert.equal(noWinget.openStoreRecommended, true);
});
