#!/usr/bin/env node

import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const OPENCODE_VERSION = 'v2.4.3';
const RELEASE_BASE_URL = `https://github.com/anomalyco/opencode/releases/download/${OPENCODE_VERSION}`;

export const TARGET_MAP = {
  'x86_64-pc-windows-msvc': {
    asset: 'opencode-windows-x64.zip',
    sha256: '4b78df40b66b70bb1f7c02690294d4a0467c38f4563b2f35309b402bc77ad92d',
    binaryInArchive: 'opencode.exe',
    sidecarName: 'opencode-x86_64-pc-windows-msvc.exe',
  },
  'aarch64-pc-windows-msvc': {
    asset: 'opencode-windows-arm64.zip',
    sha256: '60318d6b6eaf8d5d11d76553452fe0fa516b4c1068843344ab13550b4afb7651',
    binaryInArchive: 'opencode.exe',
    sidecarName: 'opencode-aarch64-pc-windows-msvc.exe',
  },
  'aarch64-apple-darwin': {
    asset: 'opencode-darwin-arm64.zip',
    sha256: '81a7abcf4587e2d48ff814206a41ae9ff3937efec155eb4e74d4ba034e678233',
    binaryInArchive: 'opencode',
    sidecarName: 'opencode-aarch64-apple-darwin',
  },
  'x86_64-apple-darwin': {
    asset: 'opencode-darwin-x64.zip',
    sha256: '59b31589021b96f6817e04c6e4d0ca5ee929233a39e11aec35f1fb89b8277aac',
    binaryInArchive: 'opencode',
    sidecarName: 'opencode-x86_64-apple-darwin',
  },
};

function detectHostTarget() {
  const envTriple = process.env.TAURI_ENV_TARGET_TRIPLE?.trim();
  if (envTriple && TARGET_MAP[envTriple]) return envTriple;
  const platform = os.platform();
  const arch = os.arch();
  if (platform === 'win32' && arch === 'x64') return 'x86_64-pc-windows-msvc';
  if (platform === 'win32' && arch === 'arm64') return 'aarch64-pc-windows-msvc';
  if (platform === 'darwin' && arch === 'arm64') return 'aarch64-apple-darwin';
  if (platform === 'darwin' && arch === 'x64') return 'x86_64-apple-darwin';
  throw new Error(`Unsupported host platform/arch for sidecar auto-detection: ${platform}/${arch}`);
}

/** Official release line: `<64 hex>  <filename>` or `<64 hex> *<filename>`. */
export function parseSha256Sums(text, assetName) {
  for (const line of String(text).split(/\r?\n/)) {
    const match = line.trim().match(/^([a-f0-9]{64})\s+\*?(\S+)$/i);
    if (match && match[2] === assetName) return match[1].toLowerCase();
  }
  return null;
}

function sha256File(filePath) {
  const hash = crypto.createHash('sha256');
  const fd = fs.openSync(filePath, 'r');
  const buf = Buffer.alloc(1024 * 1024);
  try {
    let bytesRead = 0;
    while ((bytesRead = fs.readSync(fd, buf, 0, buf.length, null)) > 0) {
      hash.update(buf.subarray(0, bytesRead));
    }
  } finally {
    fs.closeSync(fd);
  }
  return hash.digest('hex');
}

function findFileRecursive(dir, targetName) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      const nested = findFileRecursive(full, targetName);
      if (nested) return nested;
    } else if (entry.name === targetName) {
      return full;
    }
  }
  return null;
}

async function downloadToFile(url, destPath) {
  if (os.platform() === 'win32') {
    execFileSync('curl.exe', ['-fL', '--retry', '3', '--retry-delay', '2', '-o', destPath, url], {
      stdio: 'inherit',
    });
    return;
  }
  execFileSync('curl', ['-fL', '--retry', '3', '--retry-delay', '2', '-o', destPath, url], {
    stdio: 'inherit',
  });
}

function extractZip(zipPath, outDir) {
  fs.mkdirSync(outDir, { recursive: true });
  if (os.platform() === 'win32') {
    execFileSync('tar.exe', ['-xf', zipPath, '-C', outDir], { stdio: 'inherit' });
    return;
  }
  execFileSync('unzip', ['-q', '-o', zipPath, '-d', outDir], { stdio: 'inherit' });
}

export async function ensureSidecarForTarget(repoRoot, target, force = false) {
  const spec = TARGET_MAP[target];
  if (!spec) {
    throw new Error(`Unknown target "${target}". Expected one of: ${Object.keys(TARGET_MAP).join(', ')}`);
  }
  const binariesDir = path.join(repoRoot, 'src-tauri', 'binaries');
  const destBinary = path.join(binariesDir, spec.sidecarName);
  const stampFile = `${destBinary}.version`;

  fs.mkdirSync(binariesDir, { recursive: true });
  const cacheDir = path.join(os.tmpdir(), 'osc-opencode-sidecar-cache', OPENCODE_VERSION);
  fs.mkdirSync(cacheDir, { recursive: true });
  const zipPath = path.join(cacheDir, spec.asset);

  let needDownload = true;
  if (fs.existsSync(zipPath)) {
    const actual = sha256File(zipPath);
    if (actual === spec.sha256) {
      needDownload = false;
      console.log(`[opencode-sidecar] Reusing cached verified archive: ${zipPath}`);
    } else {
      fs.unlinkSync(zipPath);
    }
  }

  if (needDownload) {
    const sumsPath = path.join(cacheDir, 'SHA256SUMS');
    const sumsUrl = `${RELEASE_BASE_URL}/SHA256SUMS`;
    console.log(`[opencode-sidecar] Downloading ${sumsUrl} ...`);
    await downloadToFile(sumsUrl, sumsPath);
    const official = parseSha256Sums(fs.readFileSync(sumsPath, 'utf8'), spec.asset);
    if (!official) {
      throw new Error(`SHA256SUMS has no entry for ${spec.asset}`);
    }
    if (official !== spec.sha256) {
      throw new Error(
        `Pinned SHA-256 for ${spec.asset} does not match official SHA256SUMS. pinned=${spec.sha256} official=${official}`,
      );
    }
    const url = `${RELEASE_BASE_URL}/${spec.asset}`;
    console.log(`[opencode-sidecar] Downloading ${url} ...`);
    await downloadToFile(url, zipPath);
    const actual = sha256File(zipPath);
    if (actual !== spec.sha256) {
      fs.unlinkSync(zipPath);
      throw new Error(`SHA-256 mismatch for ${spec.asset}: expected ${spec.sha256}, got ${actual}`);
    }
  }

  const extractDir = fs.mkdtempSync(path.join(os.tmpdir(), 'osc-opencode-extract-'));
  try {
    extractZip(zipPath, extractDir);
    const extracted = findFileRecursive(extractDir, spec.binaryInArchive);
    if (!extracted) {
      throw new Error(`Could not find ${spec.binaryInArchive} inside ${spec.asset}`);
    }
    const binaryHash = sha256File(extracted);
    if (force || !fs.existsSync(destBinary) || sha256File(destBinary) !== binaryHash) fs.copyFileSync(extracted, destBinary);
    if (os.platform() !== 'win32') {
      fs.chmodSync(destBinary, 0o755);
    }
    fs.writeFileSync(stampFile, `${OPENCODE_VERSION}:${spec.sha256}:${binaryHash}\n`, 'utf8');
    console.log(`[opencode-sidecar] Installed ${destBinary}`);
    return destBinary;
  } finally {
    fs.rmSync(extractDir, { recursive: true, force: true });
  }
}

async function main() {
  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const args = process.argv.slice(2);
  const force = args.includes('--force');
  const targetIdx = args.indexOf('--target');
  const rawTarget = targetIdx >= 0 ? args[targetIdx + 1] : 'current';

  let targets = [];
  if (!rawTarget || rawTarget === 'current') {
    targets = [detectHostTarget()];
  } else if (rawTarget === 'all') {
    targets = Object.keys(TARGET_MAP);
  } else if (rawTarget === 'macos') {
    targets = ['aarch64-apple-darwin', 'x86_64-apple-darwin'];
  } else {
    targets = rawTarget.split(',').map((s) => s.trim()).filter(Boolean);
  }

  for (const target of targets) {
    await ensureSidecarForTarget(repoRoot, target, force);
  }
}

if (import.meta.url === `file://${process.argv[1].replace(/\\/g, '/')}` || process.argv[1]?.endsWith('fetch-opencode-sidecar.mjs')) {
  main().catch((err) => {
    console.error('[opencode-sidecar] Failed:', err instanceof Error ? err.message : err);
    process.exit(1);
  });
}
