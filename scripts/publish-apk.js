#!/usr/bin/env node
'use strict';

// Builds the Android bridge APK, bumps its version when needed, copies the
// ready-to-install APK to android-bridge/DocOmniBridge.apk and writes the
// release manifest read by the DocOmni server (/api/app/version and
// /api/app/download). Running this is all that is needed to ship an update:
// the phone's bridge app checks the manifest and offers to install it.

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');

const ROOT = path.join(__dirname, '..');
const ANDROID_DIR = path.join(ROOT, 'android-bridge');
const APP_GRADLE = path.join(ANDROID_DIR, 'app', 'build.gradle');
const RELEASE_META = path.join(ANDROID_DIR, 'release.json');
const APK_TARGET = path.join(ANDROID_DIR, 'DocOmniBridge.apk');
const APK_BUILT = path.join(ANDROID_DIR, 'app', 'build', 'outputs', 'apk', 'debug', 'app-debug.apk');

function parseArgs(argv) {
  const options = { bump: true, build: true, notes: '', help: false };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') {
      options.help = true;
    } else if (arg === '--no-bump') {
      options.bump = false;
    } else if (arg === '--skip-build') {
      options.build = false;
    } else if (arg === '--notes') {
      options.notes = String(argv[++i] || '');
    } else if (arg.startsWith('--notes=')) {
      options.notes = arg.slice('--notes='.length);
    } else {
      throw new Error('Argumen tidak dikenal: ' + arg);
    }
  }
  return options;
}

function readVersion(gradle) {
  const codeMatch = gradle.match(/versionCode\s+(\d+)/);
  const nameMatch = gradle.match(/versionName\s+['"]([^'"]+)['"]/);
  if (!codeMatch || !nameMatch) {
    throw new Error('versionCode/versionName tidak ditemukan di ' + APP_GRADLE);
  }
  return { code: Number(codeMatch[1]), name: nameMatch[1] };
}

function bumpVersionName(name) {
  const parts = name.split('.');
  if (parts.some((part) => !/^\d+$/.test(part))) {
    return name + '.1';
  }
  const numbers = parts.map(Number);
  if (numbers.length >= 3) {
    numbers[numbers.length - 1] += 1;
  } else {
    numbers[numbers.length - 1] += 1;
  }
  return numbers.join('.');
}

function readExistingRelease() {
  try {
    const meta = JSON.parse(fs.readFileSync(RELEASE_META, 'utf8'));
    const code = Number(meta.versionCode);
    return Number.isInteger(code) && code > 0 ? meta : null;
  } catch {
    return null;
  }
}

function resolveToolchain() {
  const local = process.env.LOCALAPPDATA
    || path.join(process.env.USERPROFILE || '', 'AppData', 'Local');
  const gradle = process.env.GRADLE_BIN
    || path.join(local, 'DocOmniToolchain', 'gradle-9.6.0', 'bin',
      process.platform === 'win32' ? 'gradle.bat' : 'gradle');
  const javaHome = process.env.JAVA_HOME
    || path.join(local, 'DocOmniToolchain', 'jdk-17.0.21.1+2');
  const androidHome = process.env.ANDROID_HOME
    || process.env.ANDROID_SDK_ROOT
    || path.join(local, 'Android', 'Sdk');
  if (!fs.existsSync(gradle)) {
    throw new Error('Gradle tidak ditemukan di ' + gradle + '. Set GRADLE_BIN.');
  }
  return { gradle, javaHome, androidHome };
}

function buildApk() {
  const { gradle, javaHome, androidHome } = resolveToolchain();
  const env = {
    ...process.env,
    JAVA_HOME: javaHome,
    ANDROID_HOME: androidHome,
    ANDROID_SDK_ROOT: androidHome
  };
  console.log('[publish-apk] Build APK...');
  let result;
  if (process.platform === 'win32') {
    const command = `"${gradle}" -p "${ANDROID_DIR}" assembleDebug --no-daemon`;
    result = spawnSync(process.env.ComSpec || 'cmd.exe',
      ['/d', '/s', '/c', `"${command}"`],
      { stdio: 'inherit', env, windowsVerbatimArguments: true });
  } else {
    result = spawnSync(gradle, ['-p', ANDROID_DIR, 'assembleDebug', '--no-daemon'],
      { stdio: 'inherit', env });
  }
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error('Build Gradle gagal (exit ' + result.status + ').');
  }
}

function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) {
    console.log([
      'Pemakaian: npm run publish:apk -- [--notes "catatan rilis"] [--no-bump] [--skip-build]',
      '',
      '  --notes      Catatan perubahan yang ditampilkan di dialog pembaruan HP.',
      '  --no-bump    Jangan naikkan versionCode/versionName otomatis.',
      '  --skip-build Pakai APK hasil build terakhir tanpa menjalankan Gradle.'
    ].join('\n'));
    return;
  }

  let gradle = fs.readFileSync(APP_GRADLE, 'utf8');
  let version = readVersion(gradle);
  const existing = readExistingRelease();

  if (options.build && options.bump && existing && version.code <= Number(existing.versionCode)) {
    const nextCode = version.code + 1;
    const nextName = bumpVersionName(version.name);
    gradle = gradle
      .replace(/versionCode\s+\d+/, `versionCode ${nextCode}`)
      .replace(/versionName\s+['"][^'"]+['"]/, `versionName '${nextName}'`);
    fs.writeFileSync(APP_GRADLE, gradle);
    version = { code: nextCode, name: nextName };
    console.log(`[publish-apk] Versi dinaikkan ke ${version.name} (versionCode ${version.code}).`);
  } else if (existing && version.code <= Number(existing.versionCode) && !options.bump) {
    throw new Error(
      `versionCode ${version.code} tidak lebih baru dari rilis ${existing.versionCode}. ` +
      'Naikkan versionCode/versionName atau jalankan tanpa --no-bump.'
    );
  }

  if (options.build) {
    buildApk();
  }

  let source;
  if (options.build || fs.existsSync(APK_BUILT)) {
    source = APK_BUILT;
  } else {
    source = APK_TARGET;
  }
  if (!fs.existsSync(source)) {
    throw new Error('APK hasil build tidak ditemukan: ' + source);
  }

  fs.copyFileSync(source, APK_TARGET);
  const data = fs.readFileSync(APK_TARGET);
  const sha256 = crypto.createHash('sha256').update(data).digest('hex');
  const meta = {
    versionCode: version.code,
    versionName: version.name,
    filename: 'DocOmniBridge.apk',
    sha256,
    size: data.length,
    notes: options.notes.trim(),
    publishedAt: new Date().toISOString()
  };
  fs.writeFileSync(RELEASE_META, JSON.stringify(meta, null, 2) + '\n');

  console.log('[publish-apk] Rilis siap:');
  console.log('  versi     : ' + meta.versionName + ' (versionCode ' + meta.versionCode + ')');
  console.log('  ukuran    : ' + (meta.size / 1024).toFixed(1) + ' KB');
  console.log('  sha256    : ' + meta.sha256);
  console.log('  APK       : ' + path.relative(ROOT, APK_TARGET));
  console.log('  metadata  : ' + path.relative(ROOT, RELEASE_META));
  console.log('Server DocOmni yang sedang berjalan langsung menyajikan rilis ini tanpa restart.');
}

try {
  main();
} catch (error) {
  console.error('[publish-apk] Gagal: ' + (error && error.message ? error.message : error));
  process.exitCode = 1;
}
