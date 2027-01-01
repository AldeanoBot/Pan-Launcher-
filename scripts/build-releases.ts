import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import JSZip from 'jszip';
import { build as viteBuild } from 'vite';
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
  buildWindowsServerPs1,
  buildWindowsStartServerCmd,
} from '../src/utils/pcPackager';
import {
  buildAndroidInstallGuideHtml,
  buildAndroidJvmArgs,
  buildAndroidMobileTermuxSh,
  buildAndroidPackReadme,
} from '../src/utils/androidLogic';
import { generateOptionsTxt } from '../src/utils/fpsEngine';
import { INITIAL_PROFILES, PRESET_VIDEO_MAP } from '../src/data/catalog';
import { inspectNativeExeStatus } from '../src/utils/nativeStatus';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, '..');

async function main() {
  const distDir = path.resolve(rootDir, 'dist');
  const distIndex = path.join(distDir, 'index.html');
  if (!fs.existsSync(distIndex)) {
    await viteBuild({ root: rootDir, logLevel: 'silent' });
  }

  const hostExePath = path.resolve(rootDir, 'native/pan-host.exe');
  const stubExePath = path.resolve(rootDir, 'native/pan-stub.exe');
  if (!fs.existsSync(hostExePath)) {
    throw new Error('Missing native/pan-host.exe');
  }
  if (!fs.existsSync(stubExePath)) {
    throw new Error('Missing native/pan-stub.exe');
  }

  const releaseDir = path.resolve(rootDir, 'release');
  fs.mkdirSync(releaseDir, { recursive: true });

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

  const stat = fs.statSync(distIndex);
  const version = String(Math.round(stat.mtimeMs));
  const withUtf8Bom = (s: string) => `\uFEFF${s}`;

  const distZip = new JSZip();
  const winScriptZip = new JSZip();
  const winExeZip = new JSZip();

  for (const item of distEntries) {
    distZip.file(item.rel, item.data);
    winScriptZip.file(`app/${item.rel}`, item.data);
    winExeZip.file(`app/${item.rel}`, item.data);
  }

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
    distZip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE', compressionOptions: { level: 6 } }),
    winScriptZip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE', compressionOptions: { level: 6 } }),
    winExeZip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE', compressionOptions: { level: 6 } }),
  ]);
  const zipBase64 = zipBuffer.toString('base64');

  // 1. Pan-Launcher-Setup.exe
  const setupExeBuffer = buildWindowsExe(fs.readFileSync(stubExePath), winExeBundleBuffer, version);
  fs.writeFileSync(path.join(releaseDir, 'Pan-Launcher-Setup.exe'), setupExeBuffer);

  // 2. Pan-Launcher-Windows.zip
  const winPkg = new JSZip();
  winPkg.file('Instalar-Guiado.cmd', buildWindowsGuidedCmd());
  winPkg.file('setup-gui.ps1', withUtf8Bom(buildWindowsGuidedGuiPs1(version)));
  winPkg.file('app-bundle.zip', winScriptBundleBuffer);
  winPkg.file(
    'LEEME_SI_WINDOWS_BLOQUEA.txt',
    [
      'INSTALADOR OFICIAL DE PAN-LAUNCHER (WINDOWS 10 / 11)',
      '====================================================',
      '',
      '1. Haz clic derecho en Pan-Launcher-Windows.zip -> "Extraer todo..." en una carpeta.',
      '2. Haz doble clic en: Instalar-Guiado.cmd',
      '   Abre el asistente de 4 pasos de Pan-Launcher (sin ejecutables .exe sin firma).',
      '3. Incluye soporte completo para Bedrock Edition, Microsoft Login, Mods (.jar), Resource Packs (.zip) y Java 25.',
      '   Los Resource Packs (.zip) se guardan en:',
      '   - %LOCALAPPDATA%\\Pan-launcher\\shared\\resourcepacks',
      '   - %APPDATA%\\.minecraft\\resourcepacks',
      '',
      'Nota: Si ya tenias una version anterior, Instalar-Guiado.cmd actualiza encima sin borrar tus mods ni mundos.',
      '',
    ].join('\r\n')
  );
  fs.writeFileSync(
    path.join(releaseDir, 'Pan-Launcher-Windows.zip'),
    await winPkg.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE', compressionOptions: { level: 6 } })
  );

  // 3. Unix shell + Mac/Linux bundles
  const unixSh = buildUnixSelfContainedSh(zipBase64, version);
  const macCmd = buildMacSelfContainedCommand(zipBase64, version);
  fs.writeFileSync(path.join(releaseDir, 'Pan-Launcher.sh'), unixSh, { mode: 0o755 });
  fs.writeFileSync(path.join(releaseDir, 'Pan-Launcher.command'), macCmd, { mode: 0o755 });

  const macPkg = new JSZip();
  macPkg.file('Pan-Launcher.command', buildMacCommandWrapper(), { unixPermissions: '755' });
  macPkg.file('Pan-Launcher.sh', unixSh, { unixPermissions: '755' });
  macPkg.file('LEEME_MACOS.txt', buildMacReadmeTxt());
  fs.writeFileSync(
    path.join(releaseDir, 'Pan-Launcher-macOS.zip'),
    await macPkg.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' })
  );

  const linuxPkg = new JSZip();
  linuxPkg.file('Pan-Launcher.sh', unixSh, { unixPermissions: '755' });
  linuxPkg.file('pan-launcher.desktop', buildLinuxDesktopEntry(), { unixPermissions: '755' });
  linuxPkg.file('LEEME_LINUX.txt', buildLinuxReadmeTxt());
  fs.writeFileSync(
    path.join(releaseDir, 'Pan-Launcher-Linux.zip'),
    await linuxPkg.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' })
  );

  // 4. launcher-mobile.zip
  const mobileZip = new JSZip();
  mobileZip.folder('mods');
  mobileZip.folder('resourcepacks');
  const readmeOpts = {
    lang: 'es' as const,
    mcVersion: '1.21.4',
    loader: 'Fabric',
    profileName: 'Pan-Launcher Mobile (launcher-mobile)',
    ramMb: 2048,
    modFilenames: [],
    resourcePackFilenames: [],
    modrinthSlugs: ['sodium', 'lithium', 'ferritecore', 'entityculling', 'immediatelyfast', 'dynamic-fps'],
  };
  mobileZip.file('options.txt', generateOptionsTxt(PRESET_VIDEO_MAP.pvp, INITIAL_PROFILES[0].network));
  mobileZip.file('pan-jvm-args.txt', buildAndroidJvmArgs(2048, 'G1GC', '1.21.4'));
  mobileZip.file('INSTALAR_EN_ANDROID.html', buildAndroidInstallGuideHtml(readmeOpts));
  mobileZip.file('LEEME_LAUNCHER_MOBILE.txt', buildAndroidPackReadme(readmeOpts));
  mobileZip.file('launcher-mobile/app.zip', zipBuffer);
  mobileZip.file('launcher-mobile-termux.sh', buildAndroidMobileTermuxSh(version), { unixPermissions: '755' });
  fs.writeFileSync(
    path.join(releaseDir, 'launcher-mobile.zip'),
    await mobileZip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE', compressionOptions: { level: 6 } })
  );

  const nativeStatus = inspectNativeExeStatus(rootDir);
  console.log('Generated release bundles in release/:', {
    version,
    nativeStatus,
    files: fs.readdirSync(releaseDir).sort(),
  });
}

main().catch((err) => {
  console.error('Failed building release bundles:', err);
  process.exit(1);
});
