import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { ProjectDatabase } from '../apps/studio/server/project-database.mjs';
import { embedOrigins } from '../apps/studio/server/http-server.mjs';
import { createProjectFromNetlist } from '../scripts/import-netlist.mjs';

test('only loopback origins may frame the studio', () => {
  assert.deepEqual(embedOrigins(''), []);
  assert.deepEqual(embedOrigins(undefined), embedOrigins(process.env.ROUTECORE_EMBED_ORIGINS));
  assert.deepEqual(
    embedOrigins("http://127.0.0.1:8700, http://localhost:8700 http://[::1]:9 https://example.com http://10.0.0.2:80 'self' *"),
    ['http://127.0.0.1:8700', 'http://localhost:8700', 'http://[::1]:9'],
  );
  assert.deepEqual(embedOrigins('http://127.0.0.1:8700/path http://127.0.0.1.evil.example:80'), []);
});

test('a netlist becomes a project with components, pins and wires', () => {
  const home = mkdtempSync(join(tmpdir(), 'routecore-netlist-test-'));
  const path = join(home, 'imported.routecore');
  try {
    const netlist = {
      name: 'Imported',
      components: [
        { id: 'A1', title: 'Controller', kind: 'device', x: 100, y: 80, pins: [
          { id: 'out', function: 'PWM', side: 'east', class: 'signal-output' },
          { id: 'in', side: 'west', class: 'signal-input' }] },
        { id: 'M1', kind: 'passive', pins: [{ id: 'A', side: 'west' }] },
        { id: 'A1' },
      ],
      wires: [
        { from: { component: 'A1', pin: 'out' }, to: { component: 'M1', pin: 'A' }, label: 'pwm', color: '#123456' },
        { from: { component: 'A1', pin: 'nowhere' }, to: { component: 'M1', pin: 'A' } },
        { from: { component: 'A1', pin: 'out' }, to: { component: 'A1', pin: 'in' }, label: 'pwm' },
      ],
    };
    const report = createProjectFromNetlist(netlist, path);
    assert.equal(report.components, 2);
    assert.equal(report.wires, 2);
    assert.equal(report.warnings.length, 2);
    assert.throws(() => createProjectFromNetlist(netlist, path), /exists/);
    createProjectFromNetlist(netlist, path, { force: true });

    const project = new ProjectDatabase(path);
    try {
      const { document } = project.loadEditorDocument({});
      assert.deepEqual(document.componentOrder, ['A1', 'M1']);
      assert.equal(document.components.A1.position.x, 100);
      assert.deepEqual(Object.values(document.components.A1.ports).map((port) => port.id).sort(), ['A1:in', 'A1:out']);
      assert.equal(Object.values(document.components.A1.ports).find((port) => port.id === 'A1:out').connectionPolicy.maximumConnections, 2);
      const wire = document.wires.W1;
      assert.equal(wire.source.portId, 'A1:out');
      assert.equal(wire.target.portId, 'M1:A');
      assert.equal(wire.style.pattern.color, '#123456');
      assert.equal(project.integrityCheck().ok, true);
    } finally {
      project.close();
    }
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
