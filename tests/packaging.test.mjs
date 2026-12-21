import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function trackedFiles() {
  try {
    return execFileSync('git', ['ls-files', '-z'], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
      .split('\0')
      .filter(Boolean);
  } catch {
    return null;
  }
}

test('release packages are not tracked in the repository', (t) => {
  const files = trackedFiles();
  if (!files) return t.skip('not a git checkout');
  const packages = files.filter(file => /\.(zip|xpi|crx)$/i.test(file) || file.startsWith('dist/'));
  assert.deepEqual(packages, [], 'build packages with `npm run build` and attach them to a release instead of committing them');
});

test('extension icons stay in sync with the Chrome Web Store / site proposed-mark set', () => {
  const manifest = JSON.parse(readFileSync(path.join(root, 'manifest.json'), 'utf8'));
  const iconPairs = [
    ['icons/icon-16.png', 'site/assets/icons/icon-16.png'],
    ['icons/icon-32.png', 'site/assets/icons/icon-32.png'],
    ['icons/icon-48.png', 'site/assets/icons/icon-48.png'],
    ['icons/icon-128.png', 'site/assets/icons/icon-128.png'],
    ['icons/icon.svg', 'site/assets/icons/mark.svg']
  ];

  for (const [extIcon, siteIcon] of iconPairs) {
    assert.deepEqual(
      readFileSync(path.join(root, extIcon)),
      readFileSync(path.join(root, siteIcon)),
      `${extIcon} must match ${siteIcon}`
    );
  }

  for (const size of ['16', '32', '48', '128']) {
    assert.equal(manifest.icons[size], `icons/icon-${size}.png`);
    assert.equal(manifest.action.default_icon[size], `icons/icon-${size}.png`);
  }
});
