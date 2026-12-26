// SPDX-License-Identifier: AGPL-3.0-only
import {expect, test} from 'vitest';
import {buildEnv} from '../scripts/sentry-release-build.mjs';

test('path remap keeps home and checkout paths with spaces as single rustc arguments', () => {
  const flags = base => buildEnv(base, '/Users/John Smith', '/Volumes/2TB SSD/scanner').CARGO_ENCODED_RUSTFLAGS.split('\x1f');
  const remap = ['--remap-path-prefix=/Users/John Smith=~', '--remap-path-prefix=/Volumes/2TB SSD/scanner=.'];
  expect(flags({})).toEqual(remap);
  // Cargo ignores RUSTFLAGS once the encoded form is set, so existing flags must be merged.
  expect(flags({RUSTFLAGS: '-C  debuginfo=1'})).toEqual(['-C', 'debuginfo=1', ...remap]);
  expect(flags({CARGO_ENCODED_RUSTFLAGS: '--cfg\x1fa b', RUSTFLAGS: '-C ignored'})).toEqual(['--cfg', 'a b', ...remap]);
});
