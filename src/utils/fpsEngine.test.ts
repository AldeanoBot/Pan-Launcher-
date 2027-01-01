import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {
  detectModConflicts,
  estimatePerformance,
  generateJvmArgs,
  generateMacLinuxDesktopLauncher,
  generateOptionsTxt,
  generatePanClientJson,
  generateUnixInstallerSh,
  generateWindowsBatLauncher,
  generateWindowsInstallerPs1,
} from './fpsEngine';
import {
  DEFAULT_PAN_CLIENT_SETTINGS,
  INITIAL_MODS,
  PRESET_VIDEO_MAP,
} from '../data/catalog';
import type { ClientProfile, PerfMod, VideoSettings, JvmConfig, NetworkConfig } from '../types/client';

const sampleVideo: VideoSettings = {
  renderDistance: 8,
  simulationDistance: 6,
  maxFps: 260,
  graphicsMode: 'fast',
  smoothLighting: false,
  entityShadows: false,
  particles: 'minimal',
  clouds: 'off',
  vsync: false,
  biomeBlend: 1,
  entityDistanceScaling: 80,
  guiScale: 2,
  fullbright: true,
};

const sampleJvm: JvmConfig = {
  ramGb: 6,
  gc: 'ZGC',
  alwaysPreTouch: true,
  stringDeduplication: false,
  parallelThreads: 4,
  customArgs: '',
};

const sampleNetwork: NetworkConfig = {
  packetCompressionThreshold: 256,
  nettyThreads: 4,
  keepAliveStabilizer: true,
  disableTelemetry: true,
  tcpNoDelay: true,
};

const sampleMods: PerfMod[] = [
  {
    id: 'sodium',
    name: 'Sodium',
    version: '0.6.5',
    category: 'render',
    fpsBoostPercent: 145,
    ramSavedMb: 180,
    frametimeReductionMs: 6.2,
    enabled: true,
    conflictsWith: ['optifine'],
    description: 'Motor de renderizado OpenGL moderno',
    loaders: ['Fabric', 'NeoForge'],
  },
  {
    id: 'lithium',
    name: 'Lithium',
    version: '0.14.3',
    category: 'cpu',
    fpsBoostPercent: 32,
    ramSavedMb: 90,
    frametimeReductionMs: 1.8,
    enabled: true,
    conflictsWith: [],
    description: 'Optimización de lógica y ticks',
    loaders: ['Fabric', 'NeoForge'],
  },
  {
    id: 'optifine',
    name: 'OptiFine Legacy',
    version: 'HD_U_J2',
    category: 'render',
    fpsBoostPercent: 35,
    ramSavedMb: 20,
    frametimeReductionMs: 1.5,
    enabled: false,
    conflictsWith: ['sodium'],
    description: 'Renderizado clásico heredado',
    loaders: ['Vanilla+'],
  },
];

test('estimatePerformance calculates substantial FPS gain over vanilla', () => {
  const result = estimatePerformance(sampleMods, sampleVideo, sampleJvm, 'mid');
  assert.ok(result.estimatedFps > result.vanillaFps, 'Estimated FPS must exceed vanilla FPS');
  assert.ok(result.fpsGainPercent > 50, 'FPS gain percent should be > 50% with Sodium + Lithium');
  assert.equal(result.ramSavedMb, 270);
  assert.equal(result.conflicts.length, 0);
});

test('vsync caps estimated FPS at 60', () => {
  const result = estimatePerformance(sampleMods, { ...sampleVideo, vsync: true }, sampleJvm, 'high');
  assert.equal(result.estimatedFps, 60);
});

test('detectModConflicts catches Sodium + OptiFine enabled together', () => {
  const conflictingMods = sampleMods.map((m) =>
    m.id === 'optifine' ? { ...m, enabled: true } : m
  );
  const conflicts = detectModConflicts(conflictingMods);
  assert.equal(conflicts.length, 1);
  assert.match(conflicts[0].label, /Sodium.*OptiFine|OptiFine.*Sodium/);
});

test('generateJvmArgs produces ZGC generational flags and safe memory/GC flags', () => {
  const args = generateJvmArgs(sampleJvm);
  assert.ok(args.includes('-Xms6144M'));
  assert.ok(args.includes('-Xmx6144M'));
  assert.ok(args.includes('-XX:+UseZGC'));
  assert.ok(args.includes('-XX:+ZGenerational'));
  assert.ok(!args.includes('-XX:+AlwaysPreTouch'));
  assert.ok(!args.includes('-XX:+DisableExplicitGC'));
  assert.ok(args.includes('-XX:+ExplicitGCInvokesConcurrent'));
  assert.ok(args.includes('-Djdk.nio.maxCachedBufferSize=262144'));
});

test('generateJvmArgs omits -XX:+ZGenerational and -XX:+UseCompactObjectHeaders on Java 25 / Minecraft 26.3 and keeps AlwaysPreTouch on G1GC', () => {
  const args263 = generateJvmArgs(sampleJvm, '26.3');
  assert.ok(args263.includes('-XX:+UseZGC'));
  assert.ok(!args263.includes('-XX:+ZGenerational'));
  assert.ok(!args263.includes('-XX:+UseCompactObjectHeaders'));

  const args112 = generateJvmArgs(sampleJvm, '1.12.2');
  assert.ok(!args112.includes('-XX:+UseZGC'));
  assert.ok(args112.includes('-XX:+UseG1GC'));
  assert.ok(args112.includes('-XX:+AlwaysPreTouch'));
});

test('generateOptionsTxt outputs valid Minecraft options keys, preserves guiScale, and toggles Ultra FPS flags', () => {
  const txt = generateOptionsTxt(sampleVideo, sampleNetwork);
  assert.match(txt, /renderDistance:8/);
  assert.match(txt, /ao:false/);
  assert.match(txt, /entityShadows:false/);
  assert.match(txt, /snooperEnabled:false/);
  assert.doesNotMatch(txt, /^guiScale:/m);
  assert.match(txt, /menuBackgroundBlurriness:5/);
  assert.match(txt, /glintSpeed:0\.5/);
  assert.match(txt, /fovEffectScale:1\.0/);

  const extremeTxt = generateOptionsTxt(
    {
      ...sampleVideo,
      renderDistance: 2,
      simulationDistance: 5,
      biomeBlend: 0,
      entityDistanceScaling: 50,
      viewBobbing: false,
      mipmapZero: true,
      disableVisualEffects: true,
    },
    sampleNetwork
  );
  assert.match(extremeTxt, /renderDistance:2/);
  assert.match(extremeTxt, /bobView:false/);
  assert.match(extremeTxt, /mipmapLevels:0/);
  assert.match(extremeTxt, /menuBackgroundBlurriness:0/);
  assert.match(extremeTxt, /glintSpeed:0\.0/);
  assert.match(extremeTxt, /fovEffectScale:0\.0/);
  assert.doesNotMatch(extremeTxt, /^guiScale:/m);
});

test('generateWindowsInstallerPs1 and generateUnixInstallerSh write options.txt and download resolved mods', () => {
  const profile: ClientProfile = {
    id: 'pvp-1214',
    name: 'Competitivo PvP',
    mcVersion: '1.21.4',
    loader: 'Fabric',
    presetId: 'pvp',
    lastPlayed: 'Hoy',
    playtimeHours: 42,
    jvm: sampleJvm,
    video: sampleVideo,
    network: sampleNetwork,
  };
  const resolved = [
    {
      id: 'sodium',
      name: 'Sodium',
      filename: 'sodium-fabric-0.6.5.jar',
      url: 'https://cdn.modrinth.com/data/AANobbMI/versions/mock/sodium-fabric-0.6.5.jar',
    },
  ];
  const ps1 = generateWindowsInstallerPs1(profile, resolved, 'mc.universocraft.com');
  assert.match(ps1, /options\.txt/);
  assert.match(ps1, /sodium-fabric-0\.6\.5\.jar/);
  assert.match(ps1, /-XX:\+UseZGC/);
  assert.match(ps1, /mc\.universocraft\.com/);

  const sh = generateUnixInstallerSh(profile, resolved);
  assert.match(sh, /#!\/usr\/bin\/env bash/);
  assert.match(sh, /curl -fsSL/);
  assert.match(sh, /sodium-fabric-0\.6\.5\.jar/);
});

test('generateWindowsBatLauncher and generateMacLinuxDesktopLauncher produce standalone --app scripts', () => {
  const bat = generateWindowsBatLauncher('https://pan-launcher.example.com');
  assert.match(bat, /@echo off/);
  assert.match(bat, /msedge\.exe" --app="%PAN_URL%"/);
  assert.match(bat, /https:\/\/pan-launcher\.example\.com/);

  const mac = generateMacLinuxDesktopLauncher('https://pan-launcher.example.com');
  assert.match(mac, /#!\/usr\/bin\/env bash/);
  assert.match(mac, /--app="\$PAN_URL"/);
});

test('high-vision presets preserve comfortable render distance and catalog includes 20 optimization mods + Pan Client defaults', () => {
  assert.equal(PRESET_VIDEO_MAP.pvp.renderDistance, 12);
  assert.equal(PRESET_VIDEO_MAP.survival.renderDistance, 16);
  assert.equal(PRESET_VIDEO_MAP.potato.renderDistance, 10);
  assert.equal(PRESET_VIDEO_MAP.pvp.vsync, false);

  assert.equal(INITIAL_MODS.length, 20);
  const modIds = new Set(INITIAL_MODS.map((m) => m.id));
  for (const id of [
    'pan-client',
    'sodium',
    'sodium-extra',
    'reeses-sodium-options',
    'lithium',
    'ferritecore',
    'entityculling',
    'immediatelyfast',
    'moreculling',
    'modernfix',
    'krypton',
    'badoptimizations',
    'noisium',
    'threadtweak',
    'dynamic-fps',
    'scalablelux',
  ]) {
    assert.ok(modIds.has(id), `Missing catalog mod ${id}`);
  }

  assert.equal(DEFAULT_PAN_CLIENT_SETTINGS.menuKeyCode, 340);
  assert.equal(DEFAULT_PAN_CLIENT_SETTINGS.menuKeyName, 'key.keyboard.left.shift');

  const json = JSON.parse(generatePanClientJson({ menuKeyCode: 344, menuKeyName: 'key.keyboard.right.shift', particleDensityPercent: 20 }));
  assert.equal(json.enabled, true);
  assert.equal(json.menuKeyCode, 344);
  assert.equal(json.menuKeyName, 'key.keyboard.right.shift');
  assert.equal(json.particleDensityPercent, 20);
  assert.equal(json.entityCulling, true);
  assert.equal(json.fastHudBatching, true);
});

test('pan-client-mod Java source tree, universal metadata, and /pan-optimization-mod folder are valid', () => {
  const modRoot = path.resolve(process.cwd(), 'pan-client-mod');
  const expectedFiles = [
    'build.gradle',
    'gradle.properties',
    'settings.gradle',
    'src/main/resources/fabric.mod.json',
    'src/main/resources/quilt.mod.json',
    'src/main/resources/META-INF/mods.toml',
    'src/main/resources/META-INF/neoforge.mods.toml',
    'src/main/resources/pan-client.mixins.json',
    'src/main/java/com/panlauncher/client/PanClientMod.java',
    'src/main/java/com/panlauncher/client/PanClientConfig.java',
    'src/main/java/com/panlauncher/client/PanHudRenderer.java',
    'src/main/java/com/panlauncher/client/util/FastMathLut.java',
    'src/main/java/com/panlauncher/client/gui/PanClientScreen.java',
    'src/main/java/com/panlauncher/client/mixin/ParticleManagerMixin.java',
    'src/main/java/com/panlauncher/client/mixin/EntityRenderDispatcherMixin.java',
    'src/main/java/com/panlauncher/client/mixin/BlockEntityRenderDispatcherMixin.java',
    'src/main/java/com/panlauncher/client/mixin/InactivityFpsLimiterMixin.java',
    'src/main/java/com/panlauncher/client/mixin/FastMathMixin.java',
    'src/main/java/com/panlauncher/client/mixin/WorldRendererOptMixin.java',
    'agent/PanUniversalAgent.java',
  ];
  for (const rel of expectedFiles) {
    assert.ok(fs.existsSync(path.join(modRoot, rel)), `Missing pan-client-mod file ${rel}`);
  }
  const fmod = JSON.parse(fs.readFileSync(path.join(modRoot, 'src/main/resources/fabric.mod.json'), 'utf8'));
  assert.equal(fmod.id, 'panclient');
  assert.equal(fmod.depends.minecraft, '*');
  assert.equal(fmod.depends.java, '>=21');
  const mixins = JSON.parse(fs.readFileSync(path.join(modRoot, 'src/main/resources/pan-client.mixins.json'), 'utf8'));
  assert.equal(mixins.injectors.defaultRequire, 0);
  assert.equal(mixins.client.length, 6);

  const optFolder = path.resolve(process.cwd(), 'pan-optimization-mod');
  for (const rel of [
    'README.md',
    'build.gradle',
    'gradle.properties',
    'pan-1000fps-stack.json',
    'config/pan-client-ultra-1000fps.json',
    'universal-agent/PanUniversalAgent.java',
    'src/main/resources/fabric.mod.json',
  ]) {
    assert.ok(fs.existsSync(path.join(optFolder, rel)), `Missing pan-optimization-mod file ${rel}`);
  }

  const gradleWrapperFiles = [
    'gradlew',
    'gradlew.bat',
    'gradle/wrapper/gradle-wrapper.properties',
    'gradle/wrapper/gradle-wrapper.jar',
  ];
  for (const rel of gradleWrapperFiles) {
    assert.ok(fs.existsSync(path.join(modRoot, rel)), `Missing Gradle wrapper file ${rel}`);
  }
  const wrapperJarSha = crypto
    .createHash('sha256')
    .update(fs.readFileSync(path.join(modRoot, 'gradle/wrapper/gradle-wrapper.jar')))
    .digest('hex');
  assert.equal(wrapperJarSha, '2db75c40782f5e8ba1fc278a5574bab070adccb2d21ca5a6e5ed840888448046');

  const buildGradle = fs.readFileSync(path.join(modRoot, 'build.gradle'), 'utf8');
  assert.match(buildGradle, /id 'fabric-loom' version '1\.9\.2'/);
  assert.match(buildGradle, /options\.release = 21/);

  const wfPath = path.resolve(process.cwd(), '.github/workflows/build-pan-client.yml');
  assert.ok(fs.existsSync(wfPath), 'Missing .github/workflows/build-pan-client.yml');
  const wf = fs.readFileSync(wfPath, 'utf8');
  assert.match(wf, /java-version:\s*'21'/);
  assert.match(wf, /\.\/gradlew clean build --no-daemon/);
  assert.match(wf, /sources\|dev\|javadoc/);
  assert.match(wf, /name:\s*pan-client-jar/);

  const modReadme = fs.readFileSync(path.join(modRoot, 'README.md'), 'utf8');
  assert.match(modReadme, /public\/assets\/mods\/pan-client\.jar/);
});

test('Sodium supports Fabric, Quilt, NeoForge, and Forge (via Embeddium fallback) and is built-in by default', () => {
  const sodiumCatalog = INITIAL_MODS.find((m) => m.id === 'sodium');
  assert.ok(sodiumCatalog, 'Sodium missing from INITIAL_MODS');
  assert.equal(sodiumCatalog.enabled, true);
  assert.deepEqual(sodiumCatalog.loaders, ['Fabric', 'Quilt', 'NeoForge', 'Forge']);

  const packagerSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/utils/pcPackager.ts'), 'utf8');
  assert.match(packagerSrc, /sk9rgfiA/);
  assert.match(packagerSrc, /oY2B1pjg/);
  assert.match(packagerSrc, /S1tndFDa/);

  const nativeSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/native/pan_mc.c'), 'utf8');
  assert.match(nativeSrc, /sk9rgfiA/);
  assert.match(nativeSrc, /strcmp\(modrinth_loader, "quilt"\) == 0/);

  const perfEngineCode = fs.readFileSync(path.resolve(process.cwd(), 'public/js/perf-engine.js'), 'utf8');
  assert.match(perfEngineCode, /builtInDefault:\s*defaultSet\.has\(m\.id\)/);
  assert.match(perfEngineCode, /\['Fabric', 'NeoForge', 'Forge', 'Quilt'\]/);
});

