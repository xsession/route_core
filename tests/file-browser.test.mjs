import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { listDirectory } from '../apps/studio/server/file-browser.mjs';
import { createStudioServer } from '../apps/studio/server/http-server.mjs';
import { ProjectService } from '../apps/studio/server/project-service.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));

function tree() {
  const folder = mkdtempSync(join(tmpdir(), 'routecore-fs-test-'));
  mkdirSync(join(folder, 'b-folder'));
  mkdirSync(join(folder, 'A-folder'));
  writeFileSync(join(folder, '.hidden'), 'x');
  writeFileSync(join(folder, 'loom.routecore'), 'database');
  writeFileSync(join(folder, 'notes.txt'), 'n');
  return folder;
}

test('folder listing puts folders first, hides dot-files and filters by ending', () => {
  const folder = tree();
  try {
    const all = listDirectory({ path: folder });
    assert.deepEqual(all.entries.map((entry) => entry.name), ['A-folder', 'b-folder', 'loom.routecore', 'notes.txt']);
    assert.equal(all.entries.find((entry) => entry.name === 'loom.routecore').size, 8);
    assert.equal(all.error, '');
    assert.ok(all.roots.length > 0 && all.home);
    assert.ok(listDirectory({ path: folder, hidden: true }).entries.some((entry) => entry.name === '.hidden'));
    assert.deepEqual(listDirectory({ path: folder, extensions: ['.routecore'] }).entries.map((entry) => entry.name), ['A-folder', 'b-folder', 'loom.routecore']);
    assert.deepEqual(listDirectory({ path: folder, kind: 'dir' }).entries.map((entry) => entry.name), ['A-folder', 'b-folder']);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});

test('a file path lists its folder with the file selected; a missing folder falls back to a parent', () => {
  const folder = tree();
  try {
    const file = listDirectory({ path: join(folder, 'loom.routecore') });
    assert.equal(file.path, folder);
    assert.equal(file.selected, 'loom.routecore');
    const missing = listDirectory({ path: join(folder, 'gone', 'deeper') });
    assert.equal(missing.path, folder);
    assert.match(missing.error, /No folder/);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});

test('the /api/fs route lists folders for the studio and refuses other sites', async () => {
  const home = mkdtempSync(join(tmpdir(), 'routecore-fs-http-'));
  const folder = tree();
  const service = new ProjectService({ home });
  service.createProject({ path: join(home, 'project.routecore'), name: 'FS Test', template: 'blank' });
  const running = await createStudioServer(service, { host: '127.0.0.1', port: 0 });
  const base = `http://${running.host}:${running.port}`;
  try {
    const query = new URLSearchParams({ path: folder, ext: '.routecore' });
    const response = await fetch(`${base}/api/fs?${query}`);
    assert.equal(response.status, 200);
    assert.deepEqual((await response.json()).entries.map((entry) => entry.name), ['A-folder', 'b-folder', 'loom.routecore']);
    const foreign = await fetch(`${base}/api/fs?${query}`, { headers: { Origin: 'http://evil.example' } });
    assert.equal(foreign.status, 403);
    const crossSite = await fetch(`${base}/api/fs?${query}`, { headers: { 'Sec-Fetch-Site': 'cross-site' } });
    assert.equal(crossSite.status, 403);
  } finally {
    await new Promise((resolve) => running.server.close(resolve));
    service.close();
    rmSync(home, { recursive: true, force: true });
    rmSync(folder, { recursive: true, force: true });
  }
});

test('every editable path field in the studio has a Browse button', () => {
  const source = readFileSync(join(root, 'apps/studio/public/src/main.ts'), 'utf8');
  const fields = [...source.matchAll(/textControl\('([\w-]+)'[^)]*className: '[^']*path-field/g)].map((match) => match[1]);
  assert.ok(fields.includes('open-project-path') && fields.includes('new-project-path'), `path fields found: ${fields}`);
  const missing = fields.filter((id) => !source.includes(`attachPathBrowser(root, '#${id}'`));
  assert.deepEqual(missing, [], `path fields without attachPathBrowser: ${missing}`);
  const built = readFileSync(join(root, 'apps/studio/public/js/main.js'), 'utf8');
  assert.match(built, /attachPathBrowser/, 'rebuild the frontend: public/js is out of date');
});
