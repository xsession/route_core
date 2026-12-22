import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { ProjectService } from '../apps/studio/server/project-service.mjs';
import { createStudioServer } from '../apps/studio/server/http-server.mjs';

function minimalGlb() {
  const source = Buffer.from(JSON.stringify({ asset: { version: '2.0' }, scene: 0, scenes: [{}] }), 'utf8');
  const paddedLength = Math.ceil(source.length / 4) * 4;
  const output = Buffer.alloc(20 + paddedLength, 0x20);
  output.write('glTF', 0, 'ascii');
  output.writeUInt32LE(2, 4);
  output.writeUInt32LE(output.length, 8);
  output.writeUInt32LE(paddedLength, 12);
  output.writeUInt32LE(0x4e4f534a, 16);
  source.copy(output, 20);
  return output;
}

test('loopback HTTP application serves secure offline APIs and assets', async () => {
  const home = mkdtempSync(join(tmpdir(), 'routecore-http-test-'));
  const projectPath = join(home, 'project.routecore');
  const service = new ProjectService({ home });
  service.createProject({ path: projectPath, name: 'HTTP Test', template: 'sample' });
  const running = await createStudioServer(service, { host: '127.0.0.1', port: 0 });
  const base = `http://${running.host}:${running.port}`;
  try {
    const healthResponse = await fetch(`${base}/api/health`);
    assert.equal(healthResponse.status, 200);
    assert.equal(healthResponse.headers.get('x-frame-options'), 'DENY');
    assert.match(healthResponse.headers.get('content-security-policy') || '', /connect-src 'self'/);
    assert.deepEqual(await healthResponse.json(), { ok: true, offline: true, projectOpen: true });

    const bootstrapResponse = await fetch(`${base}/api/bootstrap`);
    const bootstrap = await bootstrapResponse.json();
    assert.equal(bootstrap.application.offline, true);
    assert.equal(bootstrap.application.networkPolicy, 'loopback-only');
    assert.equal(bootstrap.workspace.meta.name, 'HTTP Test');
    assert.ok(bootstrap.library.components.length > 0);

    const firstState = structuredClone(bootstrap.workspace.editor.document);
    firstState.metadata = { ...(firstState.metadata || {}), historyMarker: 'first' };
    const firstSaveResponse = await fetch(`${base}/api/project/document`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        modelId: bootstrap.workspace.editor.modelId,
        pageId: bootstrap.workspace.editor.pageId,
        viewKind: bootstrap.workspace.editor.viewKind,
        document: firstState,
        reason: 'http checkout first state',
      }),
    });
    assert.equal(firstSaveResponse.status, 200);
    const commandsAfterFirst = await (await fetch(`${base}/api/project/commands?limit=20`)).json();
    const firstCommand = commandsAfterFirst.find((entry) => entry.payload.reason === 'http checkout first state');
    assert.ok(firstCommand);
    assert.equal(firstCommand.restorable, true);

    const secondState = structuredClone(firstState);
    secondState.metadata.historyMarker = 'second';
    const secondSaveResponse = await fetch(`${base}/api/project/document`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        modelId: bootstrap.workspace.editor.modelId,
        pageId: bootstrap.workspace.editor.pageId,
        viewKind: bootstrap.workspace.editor.viewKind,
        document: secondState,
        reason: 'http checkout second state',
      }),
    });
    assert.equal(secondSaveResponse.status, 200);

    const checkoutResponse = await fetch(`${base}/api/project/commands/${firstCommand.sequence}/restore`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}',
    });
    assert.equal(checkoutResponse.status, 200);
    const checkout = await checkoutResponse.json();
    assert.equal(checkout.workspace.editor.document.metadata.historyMarker, 'first');
    assert.match(checkout.workspace.editor.contentHash, /^[0-9a-f]{64}$/u);

    const index = await fetch(`${base}/`);
    assert.equal(index.status, 200);
    const indexHtml = await index.text();
    assert.match(indexHtml, /RouteCore Offline Studio/);
    const importMapSource = indexHtml.match(/<script\b[^>]*\btype=["']importmap["'][^>]*>([\s\S]*?)<\/script>/iu)?.[1];
    assert.notEqual(importMapSource, undefined);
    const importMapHash = `sha256-${createHash('sha256').update(importMapSource).digest('base64')}`;
    const indexPolicy = index.headers.get('content-security-policy') || '';
    assert.ok(indexPolicy.includes(`script-src 'self' '${importMapHash}'`), 'CSP must authorize the exact inline import map');
    assert.doesNotMatch(indexPolicy.match(/script-src[^;]*/u)?.[0] || '', /'unsafe-inline'/u);

    const settings = await fetch(`${base}/api/settings`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ theme: 'light', density: 'compact' }),
    });
    assert.equal(settings.status, 200);
    assert.equal((await settings.json()).theme, 'light');

    const exports = await (await fetch(`${base}/api/exports`)).json();
    assert.equal(exports.length, 35);
    const svg = await fetch(`${base}/api/export/svg`);
    assert.equal(svg.status, 200);
    assert.match(svg.headers.get('content-type') || '', /image\/svg\+xml/);
    assert.match(await svg.text(), /data-editor-core-schema="1"/);

    const traversal = await fetch(`${base}/..%2F..%2Fetc%2Fpasswd`);
    assert.notEqual(traversal.status, 200);
  } finally {
    await new Promise((resolve) => running.server.close(resolve));
    service.close();
    rmSync(home, { recursive: true, force: true });
  }
});

test('loopback command-history endpoint restores an older editor state', async () => {
  const home = mkdtempSync(join(tmpdir(), 'routecore-http-history-test-'));
  const projectPath = join(home, 'history.routecore');
  const service = new ProjectService({ home });
  service.createProject({ path: projectPath, name: 'HTTP History Test', template: 'sample' });
  const running = await createStudioServer(service, { host: '127.0.0.1', port: 0 });
  const base = `http://${running.host}:${running.port}`;
  try {
    const workspace = await (await fetch(`${base}/api/project/workspace`)).json();
    const stateA = structuredClone(workspace.editor.document);
    stateA.metadata = { ...(stateA.metadata || {}), checkoutMarker: 'http-a' };
    let response = await fetch(`${base}/api/project/document`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        modelId: workspace.editor.modelId,
        pageId: workspace.editor.pageId,
        viewKind: workspace.editor.viewKind,
        document: stateA,
        reason: 'http state A',
      }),
    });
    assert.equal(response.status, 200);
    const stateB = structuredClone(stateA);
    stateB.metadata.checkoutMarker = 'http-b';
    response = await fetch(`${base}/api/project/document`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        modelId: workspace.editor.modelId,
        pageId: workspace.editor.pageId,
        viewKind: workspace.editor.viewKind,
        document: stateB,
        reason: 'http state B',
      }),
    });
    assert.equal(response.status, 200);

    const commands = await (await fetch(`${base}/api/project/commands?limit=20`)).json();
    const entryA = commands.find((entry) => entry.payload.reason === 'http state A');
    assert.ok(entryA?.restorable);
    response = await fetch(`${base}/api/project/commands/${entryA.sequence}/restore`, { method: 'POST' });
    assert.equal(response.status, 200);
    const restored = await response.json();
    assert.equal(restored.workspace.editor.document.metadata.checkoutMarker, 'http-a');
    const latest = await (await fetch(`${base}/api/project/commands?limit=1`)).json();
    assert.equal(latest[0].payload.reason, `checkout command #${entryA.sequence}`);
  } finally {
    await new Promise((resolve) => running.server.close(resolve));
    service.close();
    rmSync(home, { recursive: true, force: true });
  }
});

test('loopback asset endpoints store and serve embedded product models', async () => {
  const home = mkdtempSync(join(tmpdir(), 'routecore-http-asset-test-'));
  const projectPath = join(home, 'asset-http.routecore');
  const service = new ProjectService({ home });
  service.createProject({ path: projectPath, name: 'Asset HTTP Test', template: 'sample' });
  const running = await createStudioServer(service, { host: '127.0.0.1', port: 0 });
  const base = `http://${running.host}:${running.port}`;
  try {
    const workspace = await (await fetch(`${base}/api/project/workspace`)).json();
    const modelId = workspace.editor.modelId;
    const glb = minimalGlb();
    const expectedDigest = createHash('sha256').update(glb).digest('hex');

    const upload = await fetch(`${base}/api/project/assets?modelId=${encodeURIComponent(modelId)}&filename=product.glb&role=spatial-product-model`, {
      method: 'POST',
      headers: { 'content-type': 'model/gltf-binary' },
      body: glb,
    });
    assert.equal(upload.status, 201);
    const asset = await upload.json();
    assert.equal(asset.sha256, expectedDigest);
    assert.equal(asset.byteLength, glb.length);
    assert.equal(asset.mediaType, 'model/gltf-binary');
    assert.equal(asset.originalFilename, 'product.glb');
    assert.equal(asset.entityId, modelId);
    assert.equal(asset.role, 'spatial-product-model');

    const download = await fetch(`${base}/api/project/assets/${encodeURIComponent(asset.id)}`);
    assert.equal(download.status, 200);
    assert.match(download.headers.get('content-type') || '', /model\/gltf-binary/);
    assert.equal(download.headers.get('content-length'), String(glb.length));
    const downloaded = Buffer.from(await download.arrayBuffer());
    assert.deepEqual(downloaded, glb);

    const missing = await fetch(`${base}/api/project/assets/asset-missing`);
    assert.notEqual(missing.status, 200);
  } finally {
    await new Promise((resolve) => running.server.close(resolve));
    service.close();
    rmSync(home, { recursive: true, force: true });
  }
});

test('an updated studio is never run from an old copy in the browser', async () => {
  const home = mkdtempSync(join(tmpdir(), 'routecore-cache-test-'));
  const service = new ProjectService({ home });
  service.createProject({ path: join(home, 'project.routecore'), name: 'Cache Test', template: 'blank' });
  const running = await createStudioServer(service, { host: '127.0.0.1', port: 0 });
  try {
    const url = `http://${running.host}:${running.port}/js/canvas-host.js`;
    const first = await fetch(url);
    assert.equal(first.headers.get('cache-control'), 'no-cache');
    const etag = first.headers.get('etag');
    assert.ok(etag && (await first.text()).length);
    const again = await fetch(url, { headers: { 'If-None-Match': etag }, cache: 'no-store' });
    assert.equal(again.status, 304);
    assert.equal(await again.text(), '');
    assert.equal((await fetch(url, { headers: { 'If-None-Match': '"old"' }, cache: 'no-store' })).status, 200);
  } finally {
    await new Promise((resolve) => running.server.close(resolve));
    service.close();
    rmSync(home, { recursive: true, force: true });
  }
});
