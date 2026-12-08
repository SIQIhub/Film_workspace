import assert from 'node:assert/strict';
import test from 'node:test';

import { parseSha256Sums, TARGET_MAP } from './fetch-opencode-sidecar.mjs';

const SAMPLE = `
81a7abcf4587e2d48ff814206a41ae9ff3937efec155eb4e74d4ba034e678233  opencode-darwin-arm64.zip
59b31589021b96f6817e04c6e4d0ca5ee929233a39e11aec35f1fb89b8277aac *opencode-darwin-x64.zip
4b78df40b66b70bb1f7c02690294d4a0467c38f4563b2f35309b402bc77ad92d  opencode-windows-x64.zip
`;

test('parseSha256Sums reads official two-space and star prefixes', () => {
  assert.equal(
    parseSha256Sums(SAMPLE, 'opencode-windows-x64.zip'),
    '4b78df40b66b70bb1f7c02690294d4a0467c38f4563b2f35309b402bc77ad92d',
  );
  assert.equal(
    parseSha256Sums(SAMPLE, 'opencode-darwin-x64.zip'),
    '59b31589021b96f6817e04c6e4d0ca5ee929233a39e11aec35f1fb89b8277aac',
  );
  assert.equal(parseSha256Sums(SAMPLE, 'missing.zip'), null);
});

test('pinned sidecar hashes match the v2.4.3 SHA256SUMS lines', () => {
  assert.equal(TARGET_MAP['x86_64-pc-windows-msvc'].sha256, parseSha256Sums(SAMPLE, 'opencode-windows-x64.zip'));
  assert.equal(TARGET_MAP['aarch64-apple-darwin'].sha256, parseSha256Sums(SAMPLE, 'opencode-darwin-arm64.zip'));
  assert.equal(TARGET_MAP['x86_64-apple-darwin'].sha256, parseSha256Sums(SAMPLE, 'opencode-darwin-x64.zip'));
});
