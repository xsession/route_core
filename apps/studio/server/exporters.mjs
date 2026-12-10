import {
  DEFAULT_EDITOR_THEME,
  deriveEditorScene,
  renderEditorSvg,
} from '../../../packages/harness-editor-core/dist/index.js';
import { buildFormboardPdf } from './pdf.mjs';
import { deriveNets, validateProject } from './design-rules.mjs';
import { WIREVIZ_CODES, parseCsv } from './importers.mjs';
import { buildWorkbook } from './xlsx.mjs';

function csvCell(value) {
  const text = value == null ? '' : String(value);
  if (/[",\n\r]/.test(text)) return `"${text.replaceAll('"', '""')}"`;
  return text;
}

function csv(rows) {
  return `${rows.map((row) => row.map(csvCell).join(',')).join('\r\n')}\r\n`;
}

function endpointName(document, endpoint) {
  if (endpoint.kind === 'port') {
    const component = document.components[endpoint.componentId];
    const port = component?.ports.find((candidate) => candidate.id === endpoint.portId);
    const componentName = component?.designator || endpoint.componentId;
    const portName = port?.label || endpoint.portId;
    const fn = port?.function ? ` (${port.function})` : '';
    return `${componentName}.${portName}${fn}`;
  }
  if (endpoint.kind === 'off-page') return `OFF-PAGE:${endpoint.reference}`;
  if (endpoint.kind === 'junction') return `JUNCTION:${endpoint.junctionId}`;
  return `FREE:${endpoint.point.x},${endpoint.point.y}`;
}

function wireLength(wire) {
  const points = wire.route?.points || [];
  let length = 0;
  for (let index = 1; index < points.length; index += 1) {
    length += Math.hypot(points[index].x - points[index - 1].x, points[index].y - points[index - 1].y);
  }
  return length;
}

function autoBomRows(document, explicitItems) {
  const assigned = new Map(explicitItems.map((item) => [`${item.entityKind}:${item.entityId}:${item.role}`, item]));
  const rows = [];
  for (const componentId of document.componentOrder) {
    const component = document.components[componentId];
    if (!component) continue;
    const item = assigned.get(`component:${componentId}:primary`);
    rows.push({
      item: rows.length + 1,
      entityKind: 'component',
      entityId: componentId,
      designator: component.designator,
      manufacturer: item?.manufacturer || component.labels?.manufacturer || '',
      partNumber: item?.partNumber || component.labels?.partNumber || '',
      description: item?.description || component.labels?.description || component.labels?.title || component.kind,
      quantity: item?.quantity ?? 1,
      unit: item?.unit || 'each',
      supplier: item?.supplier || '',
      notes: item?.notes || '',
    });
  }
  for (const wireId of document.wireOrder) {
    const wire = document.wires[wireId];
    if (!wire) continue;
    const item = assigned.get(`conductor:${wireId}:primary`);
    rows.push({
      item: rows.length + 1,
      entityKind: 'conductor',
      entityId: wireId,
      designator: wireId,
      manufacturer: item?.manufacturer || '',
      partNumber: item?.partNumber || '',
      description: item?.description || `${wire.label || wire.signal || wireId} wire`,
      quantity: item?.quantity ?? Number(wireLength(wire).toFixed(2)),
      unit: item?.unit || 'mm',
      supplier: item?.supplier || '',
      notes: item?.notes || '',
    });
  }
  for (const item of explicitItems) {
    const key = `${item.entityKind}:${item.entityId}:${item.role}`;
    if (assigned.get(key) !== item || item.role === 'primary') continue;
    rows.push({
      item: rows.length + 1,
      entityKind: item.entityKind,
      entityId: item.entityId,
      designator: item.entityId,
      manufacturer: item.manufacturer,
      partNumber: item.partNumber,
      description: item.description,
      quantity: item.quantity,
      unit: item.unit,
      supplier: item.supplier,
      notes: item.notes,
    });
  }
  return rows;
}

export function availableExports() {
  return [
    { id: 'editor-json', label: 'Editor document JSON', extension: 'json', mediaType: 'application/json' },
    { id: 'project-json', label: 'Complete project interchange JSON', extension: 'json', mediaType: 'application/json' },
    { id: 'svg', label: 'Vector drawing SVG (with tables)', extension: 'svg', mediaType: 'image/svg+xml' },
    { id: 'bom-csv', label: 'Bill of materials CSV', extension: 'csv', mediaType: 'text/csv' },
    { id: 'cut-list-csv', label: 'Wire cut list CSV (set lengths)', extension: 'csv', mediaType: 'text/csv' },
    { id: 'pinout-csv', label: 'Component pinout CSV', extension: 'csv', mediaType: 'text/csv' },
    { id: 'continuity-csv', label: 'Continuity schedule CSV', extension: 'csv', mediaType: 'text/csv' },
    { id: 'connection-table-csv', label: 'Connection table CSV', extension: 'csv', mediaType: 'text/csv' },
    { id: 'tools-csv', label: 'Tools and fixtures CSV', extension: 'csv', mediaType: 'text/csv' },
    { id: 'formboard-json', label: 'Digital formboard JSON (1:1 panels)', extension: 'json', mediaType: 'application/json' },
    { id: 'formboard-pdf', label: 'Formboard PDF (one page per panel)', extension: 'pdf', mediaType: 'application/pdf' },
    { id: 'netlist-json', label: 'Connectivity netlist JSON (with derived nets)', extension: 'json', mediaType: 'application/json' },
    { id: 'wire-list-csv', label: 'Wire list CSV', extension: 'csv', mediaType: 'text/csv' },
    { id: 'termination-schedule-csv', label: 'Termination schedule CSV', extension: 'csv', mediaType: 'text/csv' },
    { id: 'net-table-csv', label: 'Net table CSV (transitive continuity)', extension: 'csv', mediaType: 'text/csv' },
    { id: 'validation-csv', label: 'Design-rule findings CSV', extension: 'csv', mediaType: 'text/csv' },
    { id: 'validation-json', label: 'Design-rule findings JSON', extension: 'json', mediaType: 'application/json' },
    { id: 'bom-json', label: 'Bill of materials JSON', extension: 'json', mediaType: 'application/json' },
    { id: 'cut-list-json', label: 'Wire cut list JSON', extension: 'json', mediaType: 'application/json' },
    { id: 'workbook-xlsx', label: 'Manufacturing workbook XLSX (all tables)', extension: 'xlsx', mediaType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' },
    { id: 'wireviz-yaml', label: 'WireViz YAML harness', extension: 'yml', mediaType: 'application/yaml' },
  ];
}

export function generateExport(project, format, options = {}) {
  const editor = project.loadEditorDocument({
    modelId: options.modelId,
    pageId: options.pageId,
    viewKind: options.viewKind,
  });
  const document = editor.document;
  const meta = project.getMeta();
  const safeName = meta.name.replace(/[^a-z0-9_-]+/gi, '-').replace(/^-+|-+$/g, '') || 'routecore-project';

  if (format === 'editor-json') {
    return {
      filename: `${safeName}-${editor.viewKind}.json`,
      mediaType: 'application/json; charset=utf-8',
      body: `${JSON.stringify(document, null, 2)}\n`,
    };
  }

  if (format === 'project-json') {
    const payload = {
      schema: 'routecore-project-interchange/1',
      exportedAt: new Date().toISOString(),
      meta,
      modelsAndPages: project.listModelsAndPages(),
      documents: project.listEditorDocuments(),
      bom: project.listBomItems(),
      partConfigurations: project.listPartConfigurations(),
      toolFixtures: project.listToolFixtures(),
      formboard: { config: project.getFormboardConfig() },
      projectSettings: ['formboard', 'designation', 'manufacturing'].map((key) => ({ key, value: project.getProjectSetting(key, null) })),
      revisions: project.listRevisions(),
      commandLog: project.getCommandLog(250),
    };
    return {
      filename: `${safeName}.routecore.json`,
      mediaType: 'application/json; charset=utf-8',
      body: `${JSON.stringify(payload, null, 2)}\n`,
    };
  }

  if (format === 'svg') {
    const scene = deriveEditorScene(document, { autoRoute: true, validate: true, contentPadding: 60 });
    const drawingElements = project.listDrawingElements(editor.modelId, editor.pageId);
    const svg = renderEditorSvg(scene.document, {
      geometries: scene.componentGeometries,
      labelPlacements: scene.labelPlacementList,
      selection: { items: [] },
      theme: DEFAULT_EDITOR_THEME,
      drawingElements,
      options: {
        viewport: scene.contentBounds,
        showGrid: options.showGrid === true,
        showRouteHandles: false,
        showDiagnostics: options.showDiagnostics === true,
        includeAccessibility: true,
      },
    });
    return {
      filename: `${safeName}-${editor.viewKind}.svg`,
      mediaType: 'image/svg+xml; charset=utf-8',
      body: svg,
    };
  }

  if (format === 'bom-csv') {
    const rows = autoBomRows(document, project.listBomItems(editor.modelId));
    return {
      filename: `${safeName}-bom.csv`,
      mediaType: 'text/csv; charset=utf-8',
      body: csv([
        ['Item', 'Entity type', 'Entity ID', 'Designator', 'Manufacturer', 'Part number', 'Description', 'Quantity', 'Unit', 'Supplier', 'Notes'],
        ...rows.map((row) => [row.item, row.entityKind, row.entityId, row.designator, row.manufacturer, row.partNumber, row.description, row.quantity, row.unit, row.supplier, row.notes]),
      ]),
    };
  }

  if (format === 'cut-list-csv') {
    const formboard = project.getFormboard(editor.modelId);
    const byId = new Map(formboard.wires.map((wire) => [wire.wireId, wire]));
    const rows = document.wireOrder.map((wireId, index) => {
      const wire = document.wires[wireId];
      const detail = byId.get(wireId) || {};
      return [
        index + 1,
        wireId,
        wire.label || '',
        wire.signal || '',
        wire.kind,
        endpointName(document, wire.source),
        endpointName(document, wire.target),
        Number(detail.routedLengthMm ?? wireLength(wire)).toFixed(2),
        detail.setLengthMm ?? Math.ceil(wireLength(wire) / formboard.config.setLengthStepMm) * formboard.config.setLengthStepMm,
        detail.bendCount ?? wire.route?.bends ?? 0,
        detail.status || 'unrouted',
        document.metadata?.units || 'mm',
        wire.style?.pattern?.kind || 'solid',
        wire.routing?.pattern || 'orthogonal',
        wire.route?.status || 'unrouted',
      ];
    });
    return {
      filename: `${safeName}-cut-list.csv`,
      mediaType: 'text/csv; charset=utf-8',
      body: csv([
        ['Item', 'Wire ID', 'Label', 'Signal', 'Kind', 'From', 'To', 'Routed length', 'Cut/set length', 'Bends', 'Formboard state', 'Unit', 'Color pattern', 'Routing pattern', 'Route status'],
        ...rows,
      ]),
    };
  }

  if (format === 'connection-table-csv') {
    const destination = (componentId, portId) => {
      for (const wireId of document.wireOrder) {
        const wire = document.wires[wireId];
        const at = (endpoint) => endpoint.kind === 'port' && endpoint.componentId === componentId && endpoint.portId === portId;
        if (at(wire.source) || at(wire.target)) {
          const other = at(wire.source) ? wire.target : wire.source;
          if (other.kind === 'port') {
            const component = document.components[other.componentId];
            return `${component?.designator || other.componentId}.${component?.ports.find((port) => port.id === other.portId)?.label || other.portId}`;
          }
          return other.kind;
        }
      }
      return '';
    };
    const rows = [];
    for (const componentId of document.componentOrder) {
      const component = document.components[componentId];
      component.ports.forEach((port, index) => rows.push([
        component.designator,
        index + 1,
        port.label,
        port.function || '',
        destination(componentId, port.id),
      ]));
    }
    return {
      filename: `${safeName}-connection-table.csv`,
      mediaType: 'text/csv; charset=utf-8',
      body: csv([
        ['Component', 'Pin', 'Function', 'Destination', 'Wire'],
        ...rows,
      ]),
    };
  }

  if (format === 'tools-csv') {
    const tools = project.listToolFixtures(editor.modelId);
    return {
      filename: `${safeName}-tools.csv`,
      mediaType: 'text/csv; charset=utf-8',
      body: csv([
        ['Key', 'Name', 'Kind', 'Part number', 'Quantity', 'Location', 'Description'],
        ...tools.map((tool) => [tool.toolKey, tool.name, tool.kind, tool.partNumber, tool.quantity, tool.locationNote, tool.description]),
      ]),
    };
  }

  if (format === 'formboard-json') {
    const board = project.getFormboard(editor.modelId);
    const payload = {
      schema: 'routecore-formboard/1',
      exportedAt: new Date().toISOString(),
      project: meta.name,
      modelId: board.modelId,
      config: board.config,
      panel: board.panel,
      totals: board.totals,
      wires: board.wires.map((wire) => ({
        id: wire.wireId,
        label: wire.label,
        signal: wire.signal,
        from: wire.from,
        to: wire.to,
        routedLengthMm: wire.routedLengthMm,
        setLengthMm: wire.setLengthMm,
        bends: wire.bendCount,
        minimumBendRadiusMm: wire.minimumBendRadiusMm,
        status: wire.status,
        // Panel-local geometry: route points are in layout logical units (mm at
        // 1:1) relative to the panel origin, ready for projection onto 1:1
        // formboard panels.
        points: wire.points,
      })),
    };
    return {
      filename: `${safeName}-formboard.json`,
      mediaType: 'application/json; charset=utf-8',
      body: `${JSON.stringify(payload, null, 2)}\n`,
    };
  }

  if (format === 'formboard-pdf') {
    const board = project.getFormboard(editor.modelId);
    const modelName = project.listModelsAndPages().models.find((entry) => entry.id === board.modelId)?.name || '';
    return {
      filename: `${safeName}-formboard.pdf`,
      mediaType: 'application/pdf',
      encoding: 'binary',
      body: Buffer.from(buildFormboardPdf(board, { project: meta.name, modelName, exportedAt: new Date().toISOString() }), 'utf8'),
    };
  }

  if (format === 'pinout-csv') {
    const rows = [];
    for (const componentId of document.componentOrder) {
      const component = document.components[componentId];
      component.ports.forEach((port, index) => rows.push([
        component.designator,
        component.labels?.title || '',
        component.kind,
        index + 1,
        port.label,
        port.function || '',
        port.detail || '',
        port.electricalClass,
        port.side,
        port.visible,
        port.connectionPolicy?.maximumConnections ?? 1,
      ]));
    }
    return {
      filename: `${safeName}-pinout.csv`,
      mediaType: 'text/csv; charset=utf-8',
      body: csv([
        ['Component', 'Name', 'Kind', 'Index', 'Pin', 'Function', 'Detail', 'Electrical class', 'Side', 'Visible', 'Maximum connections'],
        ...rows,
      ]),
    };
  }

  if (format === 'continuity-csv') {
    const rows = document.wireOrder.map((wireId, index) => {
      const wire = document.wires[wireId];
      return [
        index + 1,
        wireId,
        wire.signal || wire.label || '',
        endpointName(document, wire.source),
        endpointName(document, wire.target),
        'OPEN/CLOSED',
        '',
      ];
    });
    return {
      filename: `${safeName}-continuity.csv`,
      mediaType: 'text/csv; charset=utf-8',
      body: csv([
        ['Test', 'Wire ID', 'Signal', 'Point A', 'Point B', 'Expected', 'Measured/result'],
        ...rows,
      ]),
    };
  }

  if (format === 'netlist-json') {
    const payload = {
      schema: 'routecore-netlist/1',
      project: meta.name,
      modelId: editor.modelId,
      viewKind: editor.viewKind,
      components: document.componentOrder.map((id) => {
        const component = document.components[id];
        return {
          id,
          designator: component.designator,
          name: component.labels?.title || '',
          kind: component.kind,
          ports: component.ports.map((port) => ({ id: port.id, label: port.label, function: port.function || '', electricalClass: port.electricalClass })),
        };
      }),
      conductors: document.wireOrder.map((id) => {
        const wire = document.wires[id];
        return {
          id,
          label: wire.label || '',
          signal: wire.signal || '',
          kind: wire.kind,
          source: wire.source,
          target: wire.target,
        };
      }),
      nets: deriveNets(document).map((net) => ({ id: net.id, signals: net.signals, conductors: net.wireIds, pins: net.pins })),
    };
    return {
      filename: `${safeName}-netlist.json`,
      mediaType: 'application/json; charset=utf-8',
      body: `${JSON.stringify(payload, null, 2)}\n`,
    };
  }

  const json = (suffix, payload) => ({ filename: `${safeName}-${suffix}.json`, mediaType: 'application/json; charset=utf-8', body: `${JSON.stringify(payload, null, 2)}\n` });
  const table = (suffix, rows) => ({ filename: `${safeName}-${suffix}.csv`, mediaType: 'text/csv; charset=utf-8', body: csv(rows) });
  const end = (endpoint) => {
    if (endpoint.kind !== 'port') return [endpointName(document, endpoint), '', ''];
    const component = document.components[endpoint.componentId];
    const port = component?.ports.find((candidate) => candidate.id === endpoint.portId);
    return [component?.designator || endpoint.componentId, port?.label || endpoint.portId, port?.function || ''];
  };
  const colourOf = (wire) => {
    const pattern = wire.style?.pattern || {};
    return [pattern.color, pattern.secondaryColor || pattern.stripeColor || pattern.tracerColor].filter(Boolean).join('/');
  };

  if (format === 'wire-list-csv') {
    const formboard = project.getFormboard(editor.modelId);
    const lengths = new Map(formboard.wires.map((wire) => [wire.wireId, wire]));
    const netOf = new Map();
    for (const net of deriveNets(document)) for (const id of net.wireIds) netOf.set(id, net.id);
    return table('wire-list', [
      ['Item', 'Wire ID', 'Label', 'Signal', 'Net', 'Kind', 'From', 'From pin', 'From function', 'To', 'To pin', 'To function', 'Colour', 'Pattern', 'Routed length', 'Set length', 'Unit'],
      ...document.wireOrder.map((id, index) => {
        const wire = document.wires[id];
        return [index + 1, id, wire.label || '', wire.signal || '', netOf.get(id) || '', wire.kind, ...end(wire.source), ...end(wire.target),
          colourOf(wire), wire.style?.pattern?.kind || 'solid', lengths.get(id)?.routedLengthMm ?? '', lengths.get(id)?.setLengthMm ?? '', document.metadata?.units || 'mm'];
      }),
    ]);
  }

  if (format === 'termination-schedule-csv') {
    const accessories = new Map();
    for (const item of project.listBomItems(editor.modelId)) {
      if (item.entityKind === 'conductor' && item.role !== 'primary') accessories.set(`${item.entityId}:${item.role}`, item);
    }
    const rows = [];
    for (const componentId of document.componentOrder) {
      const component = document.components[componentId];
      for (const port of component.ports) {
        for (const id of document.wireOrder) {
          const wire = document.wires[id];
          for (const [side, endpoint] of [['source', wire.source], ['target', wire.target]]) {
            if (endpoint.kind !== 'port' || endpoint.componentId !== componentId || endpoint.portId !== port.id) continue;
            const part = accessories.get(`${id}:${side}-terminal`) || accessories.get(`${id}:terminal`) || accessories.get(`${id}:contact`);
            rows.push([component.designator, port.label, port.function || '', port.electricalClass, id, wire.label || '', wire.signal || '', colourOf(wire),
              side === 'source' ? 'A' : 'B', part?.partNumber || '', part?.description || '', '']);
          }
        }
      }
    }
    return table('termination-schedule', [
      ['Component', 'Pin', 'Function', 'Electrical class', 'Wire ID', 'Wire label', 'Signal', 'Colour', 'Wire end', 'Contact part number', 'Contact', 'Done'],
      ...rows,
    ]);
  }

  if (format === 'net-table-csv') {
    return table('net-table', [
      ['Net', 'Signals', 'Pins', 'Conductors', 'Pin list', 'Conductor list'],
      ...deriveNets(document).map((net) => [net.id, net.signals.join(' | '), net.pins.length, net.wireIds.length,
        net.pins.map((pin) => `${pin.designator}.${pin.pin}`).join(' '), net.wireIds.join(' ')]),
    ]);
  }

  if (format === 'validation-csv' || format === 'validation-json') {
    const report = validateProject(project, { modelId: editor.modelId, pageId: editor.pageId, viewKind: editor.viewKind });
    if (format === 'validation-json') return json('validation', { ...report, nets: undefined });
    return table('validation', [
      ['Severity', 'Rule', 'Group', 'Title', 'Message', 'Entities', 'Waived', 'Waiver reason', 'Fingerprint'],
      ...report.findings.map((finding) => [finding.severity, finding.ruleId, finding.group, finding.title, finding.message,
        finding.entities.map((entity) => `${entity.kind}:${entity.id}`).join(' '), finding.waived ? 'yes' : '', finding.waiverReason || '', finding.fingerprint]),
    ]);
  }

  if (format === 'bom-json') {
    return json('bom', { schema: 'routecore-bom/1', project: meta.name, modelId: editor.modelId, items: autoBomRows(document, project.listBomItems(editor.modelId)) });
  }

  if (format === 'cut-list-json') {
    const formboard = project.getFormboard(editor.modelId);
    return json('cut-list', {
      schema: 'routecore-cut-list/1', project: meta.name, modelId: editor.modelId, units: 'mm', setLengthStepMm: formboard.config.setLengthStepMm,
      totals: formboard.totals,
      wires: formboard.wires.map((wire) => ({ wireId: wire.wireId, label: wire.label, signal: wire.signal, from: wire.from, to: wire.to,
        routedLengthMm: wire.routedLengthMm, setLengthMm: wire.setLengthMm, bendCount: wire.bendCount, status: wire.status })),
    });
  }

  if (format === 'workbook-xlsx') {
    const sheets = [
      ['BOM', 'bom-csv'], ['Connection Table', 'connection-table-csv'], ['Wire List', 'wire-list-csv'], ['Cut List', 'cut-list-csv'],
      ['Termination Schedule', 'termination-schedule-csv'], ['Pinout', 'pinout-csv'], ['Net Table', 'net-table-csv'],
      ['Continuity', 'continuity-csv'], ['Tools', 'tools-csv'], ['Validation', 'validation-csv'],
    ].map(([name, id]) => ({
      name,
      rows: parseCsv(generateExport(project, id, options).body, ',').map((row, index) => (index === 0 ? row : row.map((cell) => (/^-?\d+(\.\d+)?$/.test(cell) && !/^0\d/.test(cell) ? Number(cell) : cell)))),
    }));
    const revisions = project.listRevisions(editor.modelId);
    sheets.push({ name: 'Revision Summary', rows: [['Revision', 'Message', 'State', 'Created', 'Released', 'Errors', 'Warnings'], ...revisions.map((revision) => [revision.name || revision.id, revision.message || '', revision.lifecycleState || '', revision.createdAt || '', revision.releasedAt || '', revision.validation?.error ?? '', revision.validation?.warning ?? ''])] });
    return { filename: `${safeName}-workbook.xlsx`, mediaType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', encoding: 'binary', body: buildWorkbook(sheets) };
  }

  if (format === 'wireviz-yaml') {
    // WireViz knows connectors, cables and connection sets. Each component becomes a connector; the conductors
    // between one pair of components become one bundle. Routing, styles beyond the base colour, labels and
    // parts do not fit the format and are left out.
    const quote = (value) => JSON.stringify(String(value ?? ''));
    const names = new Map();
    const taken = new Set();
    for (const id of document.componentOrder) {
      const wanted = String(document.components[id].designator || id).replace(/[^A-Za-z0-9_.-]+/g, '_') || 'X';
      let name = wanted;
      for (let n = 2; taken.has(name); n += 1) name = `${wanted}_${n}`;
      taken.add(name);
      names.set(id, name);
    }
    const lines = ['# WireViz harness written by RouteCore', 'metadata:', `  title: ${quote(meta.name)}`, 'connectors:'];
    for (const id of document.componentOrder) {
      const component = document.components[id];
      lines.push(`  ${names.get(id)}:`);
      if (component.labels?.title) lines.push(`    type: ${quote(component.labels.title)}`);
      if (component.labels?.partNumber) lines.push(`    pn: ${quote(component.labels.partNumber)}`);
      lines.push(`    pincount: ${Math.max(1, component.ports.length)}`);
      if (component.ports.length) lines.push(`    pinlabels: [${component.ports.map((port) => quote(port.function ? `${port.label} ${port.function}` : port.label)).join(', ')}]`);
    }
    const groups = new Map();
    const loose = [];
    for (const id of document.wireOrder) {
      const wire = document.wires[id];
      if (wire.source.kind !== 'port' || wire.target.kind !== 'port') { loose.push(id); continue; }
      const key = `${wire.source.componentId}\u0000${wire.target.componentId}`;
      groups.set(key, [...(groups.get(key) || []), wire]);
    }
    const formboard = project.getFormboard(editor.modelId);
    const lengths = new Map(formboard.wires.map((wire) => [wire.wireId, wire.setLengthMm]));
    const pinNumber = (endpoint) => document.components[endpoint.componentId].ports.findIndex((port) => port.id === endpoint.portId) + 1;
    const code = (hex) => {
      const value = String(hex || '').toLowerCase();
      if (WIREVIZ_CODES[value]) return WIREVIZ_CODES[value];
      if (!/^#[0-9a-f]{6}$/.test(value)) return 'GY';
      const rgb = (text) => [1, 3, 5].map((at) => parseInt(text.slice(at, at + 2), 16));
      const [r, g, b] = rgb(value);
      return Object.entries(WIREVIZ_CODES).map(([known, name]) => { const [x, y, z] = rgb(known); return [name, (r - x) ** 2 + (g - y) ** 2 + (b - z) ** 2]; }).sort((a, c) => a[1] - c[1])[0][0];
    };
    const sets = [];
    lines.push('cables:');
    let index = 0;
    for (const wires of groups.values()) {
      index += 1;
      const name = `W${index}`;
      const length = Math.max(0, ...wires.map((wire) => lengths.get(wire.id) || 0));
      lines.push(`  ${name}:`, '    category: bundle', `    wirecount: ${wires.length}`);
      if (length) lines.push(`    length: ${Number((length / 1000).toFixed(3))}`);
      lines.push(`    colors: [${wires.map((wire) => code(wire.style?.pattern?.color)).join(', ')}]`,
        `    wirelabels: [${wires.map((wire) => quote(wire.label || wire.signal || wire.id)).join(', ')}]`);
      sets.push(['  -', `    - ${names.get(wires[0].source.componentId)}: [${wires.map((wire) => pinNumber(wire.source)).join(', ')}]`,
        `    - ${name}: [${wires.map((_, at) => at + 1).join(', ')}]`,
        `    - ${names.get(wires[0].target.componentId)}: [${wires.map((wire) => pinNumber(wire.target)).join(', ')}]`]);
    }
    if (!groups.size) lines.push('  {}');
    lines.push('connections:', ...(sets.length ? sets.flat() : ['  []']));
    if (loose.length) lines.push(`# Left out, an end is not on a pin: ${loose.join(', ')}`);
    return { filename: `${safeName}-wireviz.yml`, mediaType: 'application/yaml; charset=utf-8', body: `${lines.join('\n')}\n` };
  }

  throw new Error(`Unsupported export format: ${format}`);
}
