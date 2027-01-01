import test from 'node:test';
import assert from 'node:assert/strict';
import { inspectNativeExeStatus, inspectNativeHostBuffer } from './nativeStatus';

test('inspectNativeHostBuffer detects modern capabilities vs legacy binaries', () => {
  const modern = Buffer.from('{"ok":true,"service":"pan-launcher-native","bedrock":true,"msAuth":true}', 'ascii');
  assert.deepEqual(inspectNativeHostBuffer(modern), {
    hasBedrock: true,
    hasMsAuth: true,
  });

  const legacy = Buffer.from('{"ok":true,"service":"pan-launcher-native","canLaunchJava":true}', 'ascii');
  assert.deepEqual(inspectNativeHostBuffer(legacy), {
    hasBedrock: false,
    hasMsAuth: false,
  });
});

test('inspectNativeExeStatus reports honest structure for current workspace binaries', () => {
  const status = inspectNativeExeStatus(process.cwd());
  assert.equal(typeof status.ready, 'boolean');
  assert.equal(typeof status.hostPresent, 'boolean');
  assert.equal(typeof status.stubPresent, 'boolean');
  assert.equal(typeof status.panClientJarPresent, 'boolean');
  assert.ok(Array.isArray(status.missingCapabilities));
});
