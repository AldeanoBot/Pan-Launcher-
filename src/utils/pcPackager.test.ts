import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  buildLinuxDesktopEntry,
  buildLinuxReadmeTxt,
  buildMacCommandWrapper,
  buildMacReadmeTxt,
  buildMacSelfContainedCommand,
  buildUnixLocalServerPy,
  buildUnixSelfContainedSh,
  buildWindowsExe,
  buildWindowsGuidedGuiPs1,
  buildWindowsLaunchPs1,
  buildWindowsSelfContainedBat,
  buildWindowsServerPs1,
} from './pcPackager';
import { execFileSync } from 'node:child_process';
import os from 'node:os';

test('buildWindowsExe injects valid .panpkg PE section and recomputes PE CheckSum cleanly', () => {
  const stubPath = path.resolve(process.cwd(), 'native/pan-stub.exe');
  assert.ok(fs.existsSync(stubPath), 'native/pan-stub.exe must exist');
  const stubBuf = fs.readFileSync(stubPath);
  const mockZip = Buffer.from('PK\x03\x04MOCK_DIST_ZIP_CONTENT', 'binary');

  const exeBuf = buildWindowsExe(stubBuf, mockZip, '2.2.0');

  assert.equal(exeBuf.subarray(0, 2).toString('ascii'), 'MZ');
  const peOffset = exeBuf.readUInt32LE(0x3c);
  assert.equal(exeBuf.toString('ascii', peOffset, peOffset + 4), 'PE\0\0');

  const numSections = exeBuf.readUInt16LE(peOffset + 6);
  const stubSections = stubBuf.readUInt16LE(peOffset + 6);
  assert.equal(numSections, stubSections + 1);

  const optStart = peOffset + 24;
  const checkSum = exeBuf.readUInt32LE(optStart + 64);
  assert.ok(checkSum !== 0, 'PE OptionalHeader.CheckSum must be non-zero');

  const optSize = exeBuf.readUInt16LE(peOffset + 20);
  const lastSecOff = optStart + optSize + (numSections - 1) * 40;
  assert.equal(exeBuf.toString('ascii', lastSecOff, lastSecOff + 7), '.panpkg');

  const vSize = exeBuf.readUInt32LE(lastSecOff + 8);
  const rawPtr = exeBuf.readUInt32LE(lastSecOff + 20);
  assert.equal(vSize, mockZip.length);
  assert.ok(rawPtr >= stubBuf.length);

  const extractedZip = exeBuf.subarray(rawPtr, rawPtr + vSize);
  assert.ok(Buffer.compare(extractedZip, mockZip) === 0, 'Extracted .panpkg bytes must match input zip');
});

test('buildWindowsSelfContainedBat embeds hardened run.ps1, server.ps1, launch.ps1, resourcepacks, and zip payload', () => {
  const fakeZipB64 = Buffer.from('PK_MOCK_ZIP').toString('base64');
  const bat = buildWindowsSelfContainedBat(fakeZipB64, '2.0.1');

  assert.match(bat, /@echo off/);
  assert.match(bat, /set "PAN_SELF=%~f0"/);
  assert.match(bat, /::PAN_PS_B64::/);
  assert.match(bat, /::PAN_ZIP_B64::/);
  assert.ok(bat.includes(fakeZipB64));
  assert.ok(!bat.includes('ais-dev'), 'Must never embed protected AI Studio dev URL');

  const marker = '::PAN_PS_B64::\r\n';
  const start = bat.indexOf(marker) + marker.length;
  const end = bat.indexOf('\r\n::PAN_ZIP_B64::');
  const decodedRunPs1 = Buffer.from(bat.slice(start, end), 'base64').toString('utf8');
  assert.match(decodedRunPs1, /http:\/\/127\.0\.0\.1:\$port\//);
  assert.match(decodedRunPs1, /2\.0\.1/);
  assert.match(decodedRunPs1, /--app=\$url/);
  assert.match(decodedRunPs1, /launch\.ps1/);

  const b64Matches = [...decodedRunPs1.matchAll(/FromBase64String\('([A-Za-z0-9+/=]+)'\)/g)];
  assert.equal(b64Matches.length, 3, 'run.ps1 must embed server.ps1, launch.ps1, and PanLauncherApp.cs');

  const serverPs1 = Buffer.from(b64Matches[0][1], 'base64').toString('utf8');
  assert.match(serverPs1, /canLaunchJava":true,"resourcePacks":true/);
  assert.match(serverPs1, /api\/local\/launch/);
  assert.match(serverPs1, /api\/local\/stop/);
  assert.match(serverPs1, /api\/local\/status/);
  assert.match(serverPs1, /api\/local\/hide-ui/);
  assert.match(serverPs1, /api\/local\/shutdown/);
  assert.match(serverPs1, /api\/local\/mods/);
  assert.match(serverPs1, /api\/local\/mods\/upload/);
  assert.match(serverPs1, /api\/local\/mods\/delete/);
  assert.match(serverPs1, /api\/local\/mods\/open-folder/);
  assert.match(serverPs1, /api\/local\/resourcepacks/);
  assert.match(serverPs1, /api\/local\/resourcepacks\/file/);
  assert.match(serverPs1, /api\/local\/resourcepacks\/upload/);
  assert.match(serverPs1, /api\/local\/resourcepacks\/delete/);
  assert.match(serverPs1, /api\/local\/resourcepacks\/open-folder/);
  assert.match(serverPs1, /"bedrock":true/);
  assert.match(serverPs1, /api\/local\/bedrock/);
  assert.match(serverPs1, /api\/local\/bedrock\/launch/);
  assert.match(serverPs1, /api\/local\/bedrock\/install/);
  assert.match(serverPs1, /9NBLGGH2JHXJ/);
  assert.match(serverPs1, /Get-BedrockPackageStatus/);
  assert.match(serverPs1, /Test-IsLoopbackOrigin/);
  assert.match(serverPs1, /Test-BlockedIpAddress/);
  assert.doesNotMatch(serverPs1, /Access-Control-Allow-Origin.*'\*'/);
  assert.match(serverPs1, /api\/mc\/ping/);
  assert.match(serverPs1, /api\/pc\/download-app/);
  assert.match(serverPs1, /Resolve-LoaderCatalog/);
  assert.match(serverPs1, /Get-QueryParamUtf8/);
  assert.match(serverPs1, /Resolve-ResourcePackDiskPath/);
  assert.match(serverPs1, /Get-ResourcePackMirrorDirs/);
  assert.match(serverPs1, /Sync-ResourcePackToTargets/);
  assert.match(serverPs1, /Remove-ResourcePackFromTargets/);
  assert.match(serverPs1, /\.minecraft\\+resourcepacks/);
  assert.match(serverPs1, /Extension -ieq "\.zip"/);
  assert.match(serverPs1, /SecurityProtocolType\]::Tls12/);
  assert.match(serverPs1, /SecurityProtocol -bor 12288/);
  assert.match(serverPs1, /Get-MojangVersionsManifest/);
  assert.match(serverPs1, /api\/pan\/versions/);
  assert.match(serverPs1, /"26\.2"/);
  assert.match(serverPs1, /\$ordered = @\(\$raw \| Where-Object \{ \$_\.loader -and \$_\.loader\.stable \}\) \+ @\(\$raw \| Where-Object \{ -not \(\$_\.loader -and \$_\.loader\.stable\) \}\)/);
  assert.match(serverPs1, /Start-LaunchWorker/);
  assert.match(serverPs1, /KeepAlive = \$false/);
  assert.match(serverPs1, /try \{ \$res\.StatusCode = 500 \} catch \{\}/);

  const guidedPs1 = buildWindowsGuidedGuiPs1('2.0.1');
  assert.match(guidedPs1, /api\/local\/shutdown/);
  assert.match(guidedPs1, /Get-Process -Name "Pan-Launcher"/);
  assert.match(guidedPs1, /\$legacyExe = Join-Path \$baseDir "Pan-launcher\.exe"/);
  assert.match(guidedPs1, /\$oldAppDir = Join-Path \$baseDir "app"/);
  assert.match(guidedPs1, /Pan-Launcher\.lnk/);
  assert.match(guidedPs1, /\$sc\.IconLocation = \$shortcutIcon/);
  assert.match(guidedPs1, /WinHttp\.WinHttpRequest\.5\.1/);

  const launchPs1 = Buffer.from(b64Matches[1][1], 'base64').toString('utf8');
  assert.match(launchPs1, /SecurityProtocolType\]::Tls12/);
  assert.match(launchPs1, /SecurityProtocol -bor 12288/);
  assert.match(launchPs1, /@\(\$lJson\.libraries \| Where-Object \{ \$_ \}\)/);
  assert.match(launchPs1, /@\(Invoke-GetJson "https:\/\/meta\.fabricmc\.net/);
  assert.match(launchPs1, /@\(Invoke-GetJson "https:\/\/meta\.quiltmc\.org/);
  assert.match(launchPs1, /https:\/\/repo1\.maven\.org\/maven2\//);
  assert.match(launchPs1, /piston-meta\.mojang\.com\/mc\/game\/version_manifest_v2\.json/);
  assert.match(launchPs1, /api\.adoptium\.net\/v3\/binary\/latest/);
  assert.match(launchPs1, /meta\.fabricmc\.net\/v2\/versions\/loader/);
  assert.match(launchPs1, /meta\.quiltmc\.org\/v3\/versions\/loader/);
  assert.match(launchPs1, /maven\.minecraftforge\.net\/net\/minecraftforge\/forge/);
  assert.match(launchPs1, /maven\.neoforged\.net\/releases\/net\/neoforged\/neoforge/);
  assert.match(launchPs1, /launcher_profiles\.json/);
  assert.match(launchPs1, /natives-windows-\(arm64\|x86\)/);
  assert.match(launchPs1, /api\.modrinth\.com\/v2\/project/);
  assert.match(launchPs1, /fabric-api/);
  assert.match(launchPs1, /version_type -eq "release"/);
  assert.match(launchPs1, /\$javaMajor -ge 21/);
  assert.match(launchPs1, /-XX:\+UseG1GC/);
  assert.match(launchPs1, /-XX:\+ExplicitGCInvokesConcurrent/);
  assert.doesNotMatch(launchPs1, /UseCompactObjectHeaders/);
  assert.doesNotMatch(launchPs1, /DisableExplicitGC/);
  assert.match(launchPs1, /Merge-OptionsTxt/);
  assert.match(launchPs1, /Normalize-ResourcePacksFolder/);
  assert.match(launchPs1, /\$mcVer -match "\^1\\\\\.(\\\\d\+)"/.source.replace(/\\\\\\\\/, '\\\\') === '' ? /never/ : /\$mcVer -match "\^1\\\.\(\\d\+\)"/);
  assert.doesNotMatch(launchPs1, /\$mcVer -match "\^1\\\\\\\\/);
  assert.match(launchPs1, /mklink \/J `"\$instSub`" `"\$sharedSub`"/);
  assert.match(launchPs1, /Bootstrap-SharedState/);
  assert.match(launchPs1, /Sync-SharedFileNewest/);
  assert.match(launchPs1, /Link-SharedDirectory/);
  assert.match(launchPs1, /Sync-InstanceBackToShared/);
  assert.match(launchPs1, /servers\.dat/);
  assert.match(launchPs1, /screenshots/);
  assert.match(launchPs1, /resourcepacks/);
  assert.match(launchPs1, /Open-PanUiWindow/);
  assert.match(launchPs1, /javaw\.exe/);
  assert.match(launchPs1, /--quickPlayMultiplayer/);
  assert.match(launchPs1, /dependency_type -eq "required"/);
  assert.match(launchPs1, /TotalPhysicalMemory/);
  assert.match(launchPs1, /Find-CrashTailSafe/);
  assert.match(launchPs1, /pan-custom-mods\.json/);
  assert.match(launchPs1, /customModFiles/);
    assert.match(launchPs1, /incompatibleResourcePacks:\["/);
  assert.match(launchPs1, /sharedOptPath/);
  assert.match(launchPs1, /Test-FabricMinVersion/);
  assert.match(launchPs1, /api\.modrinth\.com\/v2\/version\/\$verId/);
  assert.match(launchPs1, /ConvertTo-Json -InputObject @\(\$managedArr\) -Compress/);
  assert.match(launchPs1, /ConvertTo-Json -InputObject @\(\$appliedCustom\.ToArray\(\)\) -Compress/);
  assert.match(launchPs1, /\$dlHash -ne \$expectedSha1/);
  assert.doesNotMatch(launchPs1, /"instances\\\\"/);
  assert.doesNotMatch(launchPs1, /fml\\\\\.startup\\\\\./);
  assert.match(serverPs1, /Test-NeedsJava25/);
  assert.ok(!/"\$\{(auth_|natives_|classpath|launcher_|version_|game_|assets_)/.test(launchPs1), 'Must use single quotes for Mojang template tokens in PowerShell');

  const panAppCs = Buffer.from(b64Matches[2][1], 'base64').toString('utf8');
  assert.match(panAppCs, /using Microsoft\.Web\.WebView2\.WinForms;/);
  assert.match(panAppCs, /LoadBreadIcon/);
  assert.doesNotMatch(panAppCs, /CreateEmeraldIcon/);
  assert.match(panAppCs, /Pan-Launcher\.ico/);
  assert.match(panAppCs, /WindowCloseRequested/);
  assert.match(panAppCs, /http:\/\/127\.0\.0\.1:41735\//);
  assert.match(decodedRunPs1, /Pan-Launcher\.exe/);
  assert.match(decodedRunPs1, /\/win32icon:/);
  assert.match(decodedRunPs1, /csc\.exe/);
  assert.match(decodedRunPs1, /Pan-Launcher\.lnk/);
  assert.match(decodedRunPs1, /"\$icoPath,0"/);
  assert.match(decodedRunPs1, /IconLocation = \$shortcutIcon/);
});

test('buildUnixSelfContainedSh and Mac/Linux helpers embed hardened Python 3 backend and pass bash -n + py_compile', () => {
  const fakeZipB64 = Buffer.from('PK_MOCK_ZIP').toString('base64');
  const sh = buildUnixSelfContainedSh(fakeZipB64, '2.0.1');
  const macCmdWrapper = buildMacCommandWrapper();
  const macCmdSelf = buildMacSelfContainedCommand(fakeZipB64, '2.0.1');
  const macReadme = buildMacReadmeTxt();
  const linuxDesktop = buildLinuxDesktopEntry();
  const linuxReadme = buildLinuxReadmeTxt();

  assert.match(sh, /^#!\/usr\/bin\/env bash/);
  assert.match(sh, /127\.0\.0\.1/);
  assert.match(sh, /pan_health_check/);
  assert.match(sh, /__PAN_SERVER_PY_B64__/);
  assert.match(sh, /__PAN_ZIP_B64__/);
  assert.ok(sh.includes(fakeZipB64));
  assert.match(macCmdWrapper, /Pan-Launcher\.sh/);
  assert.match(macCmdSelf, /com\.apple\.quarantine/);
  assert.match(macReadme, /-XstartOnFirstThread/);
  assert.match(linuxDesktop, /Type=Application/);
  assert.match(linuxDesktop, /Name=Pan-Launcher/);
  assert.match(linuxDesktop, /StartupWMClass=Pan-Launcher/);
  assert.match(linuxReadme, /chmod \+x Pan-Launcher\.sh/);
  assert.match(sh, /Pan-Launcher\.app/);
  assert.match(sh, /AppIcon\.icns/);
  assert.match(sh, /hicolor\/512x512\/apps\/pan-launcher\.png/);
  assert.match(sh, /Name=Pan-Launcher/);
  assert.match(sh, /--class=Pan-Launcher/);

  const serverPy = buildUnixLocalServerPy();
  assert.match(serverPy, /"canLaunchJava": True, "resourcePacks": True/);
  assert.match(serverPy, /"pan-launcher-macos" if sys\.platform == "darwin" else "pan-launcher-linux"/);
  assert.match(serverPy, /-XstartOnFirstThread/);
  assert.match(serverPy, /"natives-osx"/);
  assert.match(serverPy, /Library\/Application Support\/minecraft/);
  assert.match(serverPy, /api\/local\/launch/);
  assert.match(serverPy, /api\/local\/stop/);
  assert.match(serverPy, /api\/local\/hide-ui/);
  assert.match(serverPy, /api\/local\/status/);
  assert.match(serverPy, /api\/local\/shutdown/);
  assert.match(serverPy, /api\/local\/mods/);
  assert.match(serverPy, /api\/local\/mods\/upload/);
  assert.match(serverPy, /api\/local\/mods\/delete/);
  assert.match(serverPy, /api\/local\/mods\/open-folder/);
  assert.match(serverPy, /api\/local\/resourcepacks/);
  assert.match(serverPy, /api\/local\/resourcepacks\/file/);
  assert.match(serverPy, /api\/local\/resourcepacks\/upload/);
  assert.match(serverPy, /api\/local\/resourcepacks\/delete/);
  assert.match(serverPy, /api\/local\/resourcepacks\/open-folder/);
  assert.match(serverPy, /"bedrock": True/);
  assert.match(serverPy, /api\/local\/bedrock/);
  assert.match(serverPy, /api\/local\/bedrock\/launch/);
  assert.match(serverPy, /get_bedrock_status/);
  assert.match(serverPy, /_check_origin/);
  assert.match(serverPy, /is_blocked_ip/);
  assert.doesNotMatch(serverPy, /"Access-Control-Allow-Origin", "\*"/);
  assert.match(serverPy, /pan-custom-mods\.json/);
  assert.match(serverPy, /customModFiles/);
  assert.match(serverPy, /meta\.quiltmc\.org\/v3\/versions\/loader/);
  assert.match(serverPy, /maven\.minecraftforge\.net\/net\/minecraftforge\/forge/);
  assert.match(serverPy, /api\.adoptium\.net\/v3\/binary\/latest/);
  assert.match(serverPy, /-XX:\+ExplicitGCInvokesConcurrent/);
  assert.doesNotMatch(serverPy, /UseCompactObjectHeaders/);
  assert.doesNotMatch(serverPy, /DisableExplicitGC/);
  assert.match(serverPy, /merge_options_txt/);
  assert.match(serverPy, /normalize_resource_packs_dir/);
  assert.match(serverPy, /resolve_resource_pack_disk_path/);
  assert.match(serverPy, /get_mc_resourcepacks_dir/);
  assert.match(serverPy, /sync_resourcepack_to_targets/);
  assert.match(serverPy, /remove_resourcepack_from_targets/);
  assert.match(serverPy, /bootstrap_shared_state/);
  assert.match(serverPy, /sync_shared_file_newest/);
  assert.match(serverPy, /link_shared_dir/);
  assert.match(serverPy, /sync_instance_back_to_shared/);
  assert.match(serverPy, /servers\.dat/);
  assert.match(serverPy, /screenshots/);
  assert.match(serverPy, /resourcepacks/);
  assert.match(serverPy, /open_launcher_ui/);
  assert.match(serverPy, /watch_mc_exit/);
  assert.match(serverPy, /find_crash_tail/);
  assert.match(serverPy, /incompatibleResourcePacks:/);
  assert.match(serverPy, /shared_dir \/ "options\.txt"/);
  assert.match(serverPy, /version_type.*==.*"release"/);
  assert.match(serverPy, /ordered = \[r for r in raw if \(r\.get\("loader"\) or \{\}\)\.get\("stable"\)\] \+ \[r for r in raw if not \(r\.get\("loader"\) or \{\}\)\.get\("stable"\)\]/);

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pan-unix-test-'));
  try {
    const shFile = path.join(tmpDir, 'Pan-Launcher.sh');
    const macWrapFile = path.join(tmpDir, 'Pan-Launcher-wrap.command');
    const macSelfFile = path.join(tmpDir, 'Pan-Launcher-self.command');
    const pyFile = path.join(tmpDir, 'server.py');
    fs.writeFileSync(shFile, sh, 'utf8');
    fs.writeFileSync(macWrapFile, macCmdWrapper, 'utf8');
    fs.writeFileSync(macSelfFile, macCmdSelf, 'utf8');
    fs.writeFileSync(pyFile, serverPy, 'utf8');
    execFileSync('bash', ['-n', shFile]);
    execFileSync('bash', ['-n', macWrapFile]);
    execFileSync('bash', ['-n', macSelfFile]);
    execFileSync('python3', ['-m', 'py_compile', pyFile]);

    // Execute generated Python resource pack helpers against real files to verify runtime behavior
    const pyTest = [
      'import importlib.util, json, pathlib, sys, tempfile, zipfile',
      `spec = importlib.util.spec_from_file_location("panserv", ${JSON.stringify(pyFile)})`,
      'mod = importlib.util.module_from_spec(spec)',
      'spec.loader.exec_module(mod)',
      'with tempfile.TemporaryDirectory() as td:',
      '  d = pathlib.Path(td)',
      '  zp = d / "CoolPack.zip"',
      '  with zipfile.ZipFile(zp, "w") as z:',
      '    z.writestr("CoolPack/pack.mcmeta", json.dumps({"pack": {"pack_format": 1, "description": "Hi"}}))',
      '    z.writestr("__MACOSX/CoolPack/._pack.mcmeta", b"junk")',
      '  mod.normalize_resource_packs_dir(d)',
      '  with zipfile.ZipFile(zp, "r") as z:',
      '    names = z.namelist()',
      '    assert "pack.mcmeta" in names, f"Expected root pack.mcmeta, got {names}"',
      '    assert all(not n.startswith("__MACOSX") for n in names)',
      '  opt = d / "options.txt"',
      '  opt.write_text("maxFps:120\\nresourcePacks:[\\"vanilla\\"]\\n", encoding="utf-8")',
      '  mod.merge_resource_packs_line(opt, ["CoolPack.zip"], "1.21.4", ["CoolPack.zip"])',
      '  txt = opt.read_text(encoding="utf-8")',
      '  assert "resourcePacks:[\\"vanilla\\",\\"file/CoolPack.zip\\"]" in txt, txt',
      '  assert "incompatibleResourcePacks:[\\"file/CoolPack.zip\\"]" in txt, txt',
      '  mod.merge_resource_packs_line(opt, ["CoolPack.zip"], "1.8.9", ["CoolPack.zip"])',
      '  txt2 = opt.read_text(encoding="utf-8")',
      '  assert "resourcePacks:[\\"CoolPack.zip\\"]" in txt2, txt2',
      '  assert "incompatibleResourcePacks:[]" in txt2, txt2',
      '  fake_home = d / "home"',
      '  fake_app = d / "appbase"',
      '  (fake_app / "instances" / "pvp" / "resourcepacks").mkdir(parents=True)',
      '  mod.APP_BASE = fake_app',
      '  mod.Path.home = classmethod(lambda cls: fake_home)',
      '  payload = b"PK\\x03\\x04TEST_PACK_BYTES"',
      '  synced = mod.sync_resourcepack_to_targets("PvP Cuties v1.6.3.zip", payload)',
      '  assert len(synced) >= 3, synced',
      '  assert (fake_app / "shared" / "resourcepacks" / "PvP Cuties v1.6.3.zip").read_bytes() == payload',
      '  assert (fake_app / "instances" / "pvp" / "resourcepacks" / "PvP Cuties v1.6.3.zip").read_bytes() == payload',
      '  assert mod.get_mc_resourcepacks_dir().joinpath("PvP Cuties v1.6.3.zip").read_bytes() == payload',
      '  mod.remove_resourcepack_from_targets("PvP Cuties v1.6.3.zip")',
      '  assert not (fake_app / "shared" / "resourcepacks" / "PvP Cuties v1.6.3.zip").exists()',
      '  assert not (fake_app / "instances" / "pvp" / "resourcepacks" / "PvP Cuties v1.6.3.zip").exists()',
      '  assert not mod.get_mc_resourcepacks_dir().joinpath("PvP Cuties v1.6.3.zip").exists()',
      'assert mod.is_fabric_at_least("0.20.1", (0, 19, 5))',
      'assert mod.is_fabric_at_least("0.19.5", (0, 19, 5))',
      'assert not mod.is_fabric_at_least("0.16.10", (0, 19, 5))',
      'assert mod.parse_semver_tuple("0.20.1") > mod.parse_semver_tuple("0.19.5")',
      'assert mod.parse_semver_tuple("26.3.0.120") > mod.parse_semver_tuple("26.3.0.117")',
      'assert mod.required_java_for_version("26.3") == 25',
      'assert mod.required_java_for_version("26.2") == 25',
      'assert mod.MODRINTH_SLUGS.get("badoptimizations") == "g96Z4WVZ"',
      'assert mod.MODRINTH_SLUGS.get("ferritecore") == "uXXizFIs"',
      'assert mod.MODRINTH_SLUGS.get("scalablelux") == "UMxybHE8"',
    ].join('\n');
    execFileSync('python3', ['-c', pyTest], { stdio: 'pipe' });
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  const ps1 = buildWindowsLaunchPs1();
  const srvPs1 = buildWindowsServerPs1();
  assert.match(ps1, /CreateRunspacePool\(1, 8\)/);
  assert.match(ps1, /"badoptimizations"\s*=\s*"g96Z4WVZ"/);
  assert.match(ps1, /"scalablelux"\s*=\s*"UMxybHE8"/);
  assert.match(ps1, /pan-client\.jar/);
  assert.match(ps1, /pan-client\.json/);
  assert.match(ps1, /pan-options-initialized\.flag/);
  assert.match(ps1, /Expand-ZipStripRoot/);
  assert.match(ps1, /Find-SystemJavaw/);
  assert.match(ps1, /api\.azul\.com/);
  assert.match(ps1, /"16M".*"32M"/);
  assert.match(ps1, /G1HeapRegionSize=\$g1Region/);
  assert.match(ps1, /auth_session/);
  assert.match(srvPs1, /Install-ServerManagedJava/);
  assert.match(srvPs1, /api\/local\/minimize-ui/);
  assert.match(srvPs1, /api\/local\/apply-options/);
  assert.match(srvPs1, /api\/local\/java/);
  assert.match(srvPs1, /api\/local\/java\/install/);
  assert.match(srvPs1, /Select-Object -First 1200/);
  assert.match(srvPs1, /supported/);
  assert.match(serverPy, /api\/local\/minimize-ui/);
  assert.match(serverPy, /api\/local\/apply-options/);
  assert.match(serverPy, /api\/local\/java/);
  assert.match(serverPy, /api\/local\/java\/install/);
  assert.match(serverPy, /install_managed_java/);
  assert.match(serverPy, /api\.azul\.com/);
  assert.match(serverPy, /"16M".*"32M"/);
  assert.match(serverPy, /G1HeapRegionSize=\{region_mb\}/);
  assert.match(serverPy, /auth_session/);
  assert.match(serverPy, /"supported":/);
  assert.match(serverPy, /pan-options-initialized\.flag/);
  assert.match(serverPy, /pan-client\.json/);
  assert.match(ps1, /net\.fabricmc:fabric-loader/);
  assert.match(ps1, /\$loader -in @\("Fabric","Quilt","NeoForge","Forge"\)/);
  assert.match(ps1, /"noisium"\s*=\s*"hasdd01q"/);
  assert.match(ps1, /"threadtweak"\s*=\s*"vSEH1ERy"/);
  assert.match(serverPy, /"net\.fabricmc:fabric-loader" not in cp_map/);
  assert.match(serverPy, /loader in \("Fabric", "Quilt", "NeoForge", "Forge"\)/);
  assert.match(serverPy, /"noisium": "hasdd01q"/);
  assert.match(serverPy, /"threadtweak": "vSEH1ERy"/);
});

test('native Windows C host sources and CI workflow include manifest, startup fallback, and Setup.exe assembly', () => {
  const root = process.cwd();
  const hostRc = fs.readFileSync(path.join(root, 'src/native/pan_host.rc'), 'utf8');
  const hostManifest = fs.readFileSync(path.join(root, 'src/native/pan_host.manifest'), 'utf8');
  const hostC = fs.readFileSync(path.join(root, 'src/native/pan_host.c'), 'utf8');
  const stubC = fs.readFileSync(path.join(root, 'src/native/pan_stub.c'), 'utf8');
  const mcC = fs.readFileSync(path.join(root, 'src/native/pan_mc.c'), 'utf8');
  const workflow = fs.readFileSync(path.join(root, '.github/workflows/build-pan-client-and-native.yml'), 'utf8');

  assert.match(hostRc, /pan_host\.manifest/);
  assert.match(hostManifest, /name="PanLauncher\.Desktop"/);
  assert.match(hostC, /No se encontraron los archivos de la interfaz/);
  assert.match(hostC, /app\\\\index\.html/);
  assert.match(stubC, /CheckLocalPortOpen/);
  assert.match(stubC, /Bedrock Edition/);
  assert.match(mcC, /if \(truncated\) break;/);
  assert.match(mcC, /pan_src_resolved/);
  assert.match(workflow, /-O2 -s -municode -mwindows/);
  assert.match(workflow, /build-release-installers:/);
  assert.match(workflow, /npm run build:releases/);
  assert.match(workflow, /Pan-Launcher-Setup\.exe/);
});



