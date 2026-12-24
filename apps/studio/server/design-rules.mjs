// Design-rule checking over one editor document (specification section 22).
// Rules are pure functions over the document; each finding carries a rule id, a severity, the entities it is
// about, a message and a fingerprint that stays the same while the cause stays the same (the key for waivers).
import { HarnessEditorEngine } from '../../../packages/harness-editor-core/dist/index.js';
import { cablingConfig, computeCabling, mm2ToAwg, sizeText, suggestSize } from '../public/js/cabling.js';
import { plantOf, tagOf } from '../public/js/plant.js';
import { catalogueParts } from './catalogue.mjs';
import { sha256 } from './util.mjs';

export const RULES = Object.freeze([
  { id: 'RC-STR-001', group: 'structural', severity: 'error', title: 'Duplicate designator' },
  { id: 'RC-STR-002', group: 'structural', severity: 'warning', title: 'Pin without label' },
  { id: 'RC-STR-003', group: 'structural', severity: 'warning', title: 'Duplicate pin label on one component' },
  { id: 'RC-STR-004', group: 'structural', severity: 'warning', title: 'Dangling conductor endpoint' },
  { id: 'RC-STR-005', group: 'structural', severity: 'error', title: 'Conductor endpoint refers to a missing pin' },
  { id: 'RC-STR-006', group: 'structural', severity: 'error', title: 'Conductor starts and ends on the same pin' },
  { id: 'RC-STR-007', group: 'structural', severity: 'info', title: 'Component without any connection' },
  { id: 'RC-ELE-001', group: 'electrical', severity: 'error', title: 'Conflicting signals on one net' },
  { id: 'RC-ELE-002', group: 'electrical', severity: 'error', title: 'Short between incompatible electrical classes' },
  { id: 'RC-ELE-003', group: 'electrical', severity: 'warning', title: 'Unconnected required pin' },
  { id: 'RC-ELE-004', group: 'electrical', severity: 'error', title: 'Connection count exceeds the pin rule' },
  { id: 'RC-ELE-005', group: 'electrical', severity: 'warning', title: 'Net without a driver' },
  { id: 'RC-MFG-001', group: 'manufacturing', severity: 'warning', title: 'Conductor has no routed length' },
  { id: 'RC-MFG-002', group: 'manufacturing', severity: 'warning', title: 'Duplicate conductor label' },
  { id: 'RC-BOM-001', group: 'data', severity: 'info', title: 'Component without a part number' },
  { id: 'RC-CAB-001', group: 'cabling', severity: 'info', title: 'Conductors without a wire size' },
  { id: 'RC-CAB-002', group: 'cabling', severity: 'error', title: 'Current above what the conductor carries' },
  { id: 'RC-CAB-003', group: 'cabling', severity: 'warning', title: 'Voltage drop above the limit' },
  { id: 'RC-CAB-004', group: 'cabling', severity: 'error', title: 'Wire size does not fit the contact' },
  { id: 'RC-CAB-005', group: 'cabling', severity: 'error', title: 'Current above the rating of the contact' },
  { id: 'RC-CAB-006', group: 'cabling', severity: 'error', title: 'Voltage above the rating of the connector' },
  { id: 'RC-CAB-007', group: 'cabling', severity: 'info', title: 'Conductors without an entered length' },
  { id: 'RC-CAB-008', group: 'cabling', severity: 'error', title: 'Fuse does not protect the conductor' },
  { id: 'RC-CAB-009', group: 'cabling', severity: 'info', title: 'Conductors without a current' },
  { id: 'RC-DOC-001', group: 'documentation', severity: 'info', title: 'Conductor without label or signal' },
]);
const RULE = new Map(RULES.map((rule) => [rule.id, rule]));
export const SEVERITIES = Object.freeze(['info', 'warning', 'error', 'blocker']);

const DRIVERS = new Set(['power-output', 'signal-output']);
const REQUIRED = new Set(['power-input', 'ground']);

function portOf(document, endpoint) {
  if (endpoint?.kind !== 'port') return null;
  return document.components[endpoint.componentId]?.ports.find((port) => port.id === endpoint.portId) || null;
}

/** Several of these may carry one name: they are drawn in parts. */
const SHARED = new Set(['part', 'terminal', 'plc', 'link']);

function nodeKey(endpoint) {
  if (endpoint?.kind === 'port') return `port:${endpoint.componentId}:${endpoint.portId}`;
  if (endpoint?.kind === 'junction') return `junction:${endpoint.junctionId}`;
  if (endpoint?.kind === 'off-page') return `off-page:${endpoint.reference}`;
  return null;
}

function routedLength(wire) {
  const points = wire.route?.points || [];
  let length = 0;
  for (let index = 1; index < points.length; index += 1) {
    length += Math.hypot(points[index].x - points[index - 1].x, points[index].y - points[index - 1].y);
  }
  return length;
}

/** Nets by continuity: conductors joined at pins, junctions and off-page references (transitive closure). */
export function deriveNets(document) {
  const parent = new Map();
  const find = (key) => {
    let root = key;
    while (parent.get(root) !== root) root = parent.get(root);
    let walk = key;
    while (parent.get(walk) !== root) { const next = parent.get(walk); parent.set(walk, root); walk = next; }
    return root;
  };
  const add = (key) => { if (!parent.has(key)) parent.set(key, key); return key; };
  const wires = document.wireOrder.map((id) => document.wires[id]).filter(Boolean);
  for (const wire of wires) {
    const a = nodeKey(wire.source);
    const b = nodeKey(wire.target);
    if (a) add(a);
    if (b) add(b);
    if (a && b) parent.set(find(a), find(b));
  }
  // the two sides of a terminal and bridged terminals are one; interruption points of one name too
  const named = new Map();
  const same = (key, name) => { if (!parent.has(key)) return; if (named.has(name)) parent.set(find(key), find(named.get(name))); else named.set(name, key); };
  for (const id of document.componentOrder) {
    const component = document.components[id];
    if (!component) continue;
    const { role, jumpers } = plantOf(component);
    if (role !== 'terminal' && role !== 'link') continue;
    const tag = tagOf(component, document);
    for (const port of component.ports) {
      const key = `port:${id}:${port.id}`;
      if (role === 'link') same(key, `~${component.designator}`);
      else { same(key, `${tag}:${port.label || port.id}`); jumpers.forEach((group, index) => { if (group.includes(port.label)) same(key, `${id} bridge ${index}`); }); }
    }
  }
  const groups = new Map();
  for (const wire of wires) {
    const key = nodeKey(wire.source) || nodeKey(wire.target);
    const root = key ? find(key) : `wire:${wire.id}`;
    if (!groups.has(root)) groups.set(root, { wires: [], nodes: new Set() });
    const group = groups.get(root);
    group.wires.push(wire);
    for (const endpoint of [wire.source, wire.target]) {
      const node = nodeKey(endpoint);
      if (node) group.nodes.add(node);
    }
  }
  const nets = [];
  for (const group of groups.values()) {
    const signals = [...new Set(group.wires.map((wire) => (wire.signal || '').trim()).filter(Boolean))].sort();
    const labels = [...new Set(group.wires.map((wire) => (wire.label || '').trim()).filter(Boolean))].sort();
    const pins = [];
    for (const node of [...group.nodes].sort()) {
      if (!node.startsWith('port:')) continue;
      const [, componentId, ...rest] = node.split(':');
      const portId = rest.join(':');
      const component = document.components[componentId];
      const port = component?.ports.find((candidate) => candidate.id === portId);
      pins.push({
        componentId, portId,
        designator: component?.designator || componentId,
        pin: port?.label || portId,
        function: port?.function || '',
        electricalClass: port?.electricalClass || 'unknown',
      });
    }
    nets.push({ name: signals[0] || labels[0] || group.wires[0].id, signals, wireIds: group.wires.map((wire) => wire.id), pins });
  }
  nets.sort((a, b) => a.name.localeCompare(b.name) || a.wireIds[0].localeCompare(b.wireIds[0]));
  const seen = new Map();
  for (const net of nets) {
    const count = (seen.get(net.name) || 0) + 1;
    seen.set(net.name, count);
    net.id = count === 1 ? net.name : `${net.name}#${count}`;
  }
  return nets;
}

let catalogue = null;
/** The catalogue part with this number: connectors and contacts carry ratings and the wire sizes they take. */
function catalogued(mpn) {
  catalogue ||= new Map(catalogueParts().filter((part) => part.kind === 'connector' || part.kind === 'contact').map((part) => [part.mpn, part]));
  return catalogue.get(String(mpn || '').trim()) || null;
}

/** The electrical side of the wiring: sizes against current, drop, fuse, contacts and connector ratings. */
function checkCabling(document, config, emit) {
  const { conductors } = computeCabling(document, config);
  const name = (id) => document.wires[id].label || id;
  const amps = (value) => `${Number(value.toPrecision(3))} A`;
  const without = conductors.filter((entry) => !entry.sizeMm2);
  if (without.length) emit('RC-CAB-001', without.map((entry) => ({ kind: 'wire', id: entry.wireId })), `${without.length} of ${conductors.length} conductors have no wire size: their current, voltage drop and contacts are not checked.`, { count: without.length });
  const idle = conductors.filter((entry) => entry.sizeMm2 && !entry.currentA);     // those without a size are in RC-CAB-001 already
  if (idle.length) emit('RC-CAB-009', idle.map((entry) => ({ kind: 'wire', id: entry.wireId })), `${idle.length} of ${conductors.length} conductors have no current: load, voltage drop and contact rating are not checked for them.`, { count: idle.length });
  const drawn = conductors.filter((entry) => entry.lengthFrom !== 'entered');
  if (drawn.length) emit('RC-CAB-007', drawn.map((entry) => ({ kind: 'wire', id: entry.wireId })), `${drawn.length} of ${conductors.length} conductors have no entered length: they would be cut to the drawing (${config.mmPerUnit} mm per unit).`, { count: drawn.length });
  const estimated = conductors.filter((entry) => entry.lengthFrom === 'entered' && document.wires[entry.wireId].metadata?.estimatedLengthMm === entry.lengthMm);
  if (estimated.length) emit('RC-CAB-007', estimated.map((entry) => ({ kind: 'wire', id: entry.wireId })), `${estimated.length} of ${conductors.length} conductors have an estimated length, from where the boards were put on the 3D bench at first. Move them to their places there and set the needed lengths, or enter them.`, { count: estimated.length });
  const onPin = new Map();
  for (const entry of conductors) {
    const wire = document.wires[entry.wireId];
    const entity = [{ kind: 'wire', id: entry.wireId }];
    const better = suggestSize(entry, config);
    const advice = better && better > (entry.sizeMm2 || 0) ? ` Use ${sizeText(better)} or more.` : '';
    if (entry.capacityA !== null && entry.currentA > entry.capacityA) {
      emit('RC-CAB-002', entity, `Conductor ${name(entry.wireId)}: ${amps(entry.currentA)} on ${sizeText(entry.sizeMm2)}, which carries about ${amps(entry.capacityA)} at ${config.ambientC} °C with ${entry.loadedInBundle} loaded in the bundle.${advice}`, { currentA: entry.currentA, capacityA: entry.capacityA });
    }
    if (entry.capacityA !== null && entry.fuseA > entry.capacityA) {
      emit('RC-CAB-008', entity, `Conductor ${name(entry.wireId)}: a ${amps(entry.fuseA)} fuse on ${sizeText(entry.sizeMm2)}, which carries about ${amps(entry.capacityA)}.${advice}`, { fuseA: entry.fuseA, capacityA: entry.capacityA });
    }
    if (entry.dropPercent !== null && entry.dropPercent > config.maximumDropPercent) {
      emit('RC-CAB-003', entity, `Conductor ${name(entry.wireId)}: ${entry.dropV.toFixed(2)} V (${entry.dropPercent.toFixed(1)} %) is lost there and back; the limit is ${config.maximumDropPercent} %.${advice}`, { dropV: entry.dropV, dropPercent: entry.dropPercent });
    }
    for (const endpoint of [wire.source, wire.target]) {
      const port = portOf(document, endpoint);
      if (!port) continue;
      const component = document.components[endpoint.componentId];
      const housing = catalogued(component.labels?.partNumber);
      const contact = catalogued(component.metadata?.contact) || catalogued(housing?.contacts?.[0]);
      const key = `${endpoint.componentId}\u0000${endpoint.portId}`;
      const pin = onPin.get(key) || { component, port, housing, currentA: 0, wireIds: [] };
      pin.currentA += entry.currentA || 0;
      pin.wireIds.push(entry.wireId);
      onPin.set(key, pin);
      const takes = contact?.specs || housing?.specs;
      if (entry.sizeMm2 && takes?.awgMin != null && takes?.awgMax != null) {
        const awg = mm2ToAwg(entry.sizeMm2);
        if (awg > takes.awgMin + 0.6 || awg < takes.awgMax - 0.6) {
          emit('RC-CAB-004', [...entity, { kind: 'port', id: port.id }, { kind: 'component', id: component.id }], `Conductor ${name(entry.wireId)} (${sizeText(entry.sizeMm2)}, AWG ${awg.toFixed(1)}) does not fit ${component.designator}.${port.label || port.id}: ${(contact || housing).mpn} takes AWG ${takes.awgMin} to ${takes.awgMax}.`);
        }
      }
      if (entry.voltageV && housing?.specs?.ratedVoltageV && entry.voltageV > housing.specs.ratedVoltageV) {
        emit('RC-CAB-006', [...entity, { kind: 'port', id: port.id }, { kind: 'component', id: component.id }], `${component.designator}.${port.label || port.id}: ${entry.voltageV} V on ${housing.mpn}, rated ${housing.specs.ratedVoltageV} V.`);
      }
    }
  }
  for (const { component, port, housing, currentA, wireIds } of onPin.values()) {
    const rated = housing?.specs?.ratedCurrentA;
    if (rated && currentA > rated) {
      emit('RC-CAB-005', [{ kind: 'port', id: port.id }, { kind: 'component', id: component.id }], `${component.designator}.${port.label || port.id}: ${amps(currentA)} in ${wireIds.length} conductor${wireIds.length === 1 ? '' : 's'}; ${housing.mpn} is rated ${rated} A a contact.`, { currentA, ratedA: rated });
    }
  }
}

/** Run the built-in rules. options.bomItems: the project's BOM assignments; options.severity: { ruleId: severity | 'off' }. */
export function runDesignRules(document, options = {}) {
  const findings = [];
  const policy = options.severity || {};
  const emit = (ruleId, entities, message, parameters = {}) => {
    const severity = policy[ruleId] || RULE.get(ruleId).severity;
    if (severity === 'off') return;
    const fingerprint = sha256(`${ruleId}|${entities.map((entity) => `${entity.kind}:${entity.id}`).sort().join('|')}`).slice(0, 16);
    findings.push({ ruleId, group: RULE.get(ruleId).group, severity, title: RULE.get(ruleId).title, message, entities, parameters, fingerprint });
  };
  const components = document.componentOrder.map((id) => document.components[id]).filter(Boolean);
  const wires = document.wireOrder.map((id) => document.wires[id]).filter(Boolean);

  const byDesignator = new Map();
  for (const component of components) {
    if (!(component.designator || '').trim() || SHARED.has(plantOf(component).role)) continue;
    const key = tagOf(component, document).replace(/^-/, '');
    byDesignator.set(key, [...(byDesignator.get(key) || []), component.id]);
  }
  for (const [designator, ids] of byDesignator) {
    if (ids.length > 1) emit('RC-STR-001', ids.map((id) => ({ kind: 'component', id })), `Designator ${designator} is used by ${ids.length} components.`, { designator });
  }

  const usage = new Map();
  const connected = new Set();
  for (const wire of wires) {
    for (const endpoint of [wire.source, wire.target]) {
      if (endpoint?.kind !== 'port') continue;
      const key = `${endpoint.componentId}:${endpoint.portId}`;
      usage.set(key, (usage.get(key) || 0) + 1);
      connected.add(endpoint.componentId);
    }
  }

  const assigned = new Set((options.bomItems || []).filter((item) => item.entityKind === 'component' && item.partNumber).map((item) => item.entityId));
  for (const component of components) {
    const labels = new Map();
    for (const port of component.ports) {
      const label = (port.label || '').trim();
      if (!label) emit('RC-STR-002', [{ kind: 'port', id: port.id }, { kind: 'component', id: component.id }], `${component.designator}: pin ${port.id} has no label.`);
      else labels.set(label, [...(labels.get(label) || []), port.id]);
      const count = usage.get(`${component.id}:${port.id}`) || 0;
      const maximum = port.connectionPolicy?.maximumConnections;
      if (Number.isFinite(maximum) && count > maximum) {
        emit('RC-ELE-004', [{ kind: 'port', id: port.id }, { kind: 'component', id: component.id }], `${component.designator}.${port.label || port.id} carries ${count} conductors; its rule allows ${maximum}.`, { count, maximum });
      }
      if (!count && REQUIRED.has(port.electricalClass)) {
        emit('RC-ELE-003', [{ kind: 'port', id: port.id }, { kind: 'component', id: component.id }], `${component.designator}.${port.label || port.id} (${port.electricalClass}) is not connected.`, { electricalClass: port.electricalClass });
      }
    }
    for (const [label, ids] of labels) {
      if (ids.length > 1 && plantOf(component).role !== 'terminal') emit('RC-STR-003', [{ kind: 'component', id: component.id }, ...ids.map((id) => ({ kind: 'port', id }))], `${component.designator}: pin label ${label} is used ${ids.length} times.`, { label });
    }
    if (component.ports.length && !connected.has(component.id)) emit('RC-STR-007', [{ kind: 'component', id: component.id }], `${component.designator} has no conductor on any pin.`);
    // a contact is bought with its relay, and an interruption point is only drawn
    if (component.kind !== 'branch-point' && !['part', 'link'].includes(plantOf(component).role) && !assigned.has(component.id) && !(component.labels?.partNumber || '').trim()) {
      emit('RC-BOM-001', [{ kind: 'component', id: component.id }], `${component.designator} has no part number.`);
    }
  }

  const byLabel = new Map();
  for (const wire of wires) {
    const entity = [{ kind: 'wire', id: wire.id }];
    for (const [side, endpoint] of [['source', wire.source], ['target', wire.target]]) {
      if (!endpoint || endpoint.kind === 'free') emit('RC-STR-004', entity, `Conductor ${wire.label || wire.id}: the ${side} end is not connected.`, { side });
      else if (endpoint.kind === 'port' && !portOf(document, endpoint)) {
        emit('RC-STR-005', entity, `Conductor ${wire.label || wire.id}: the ${side} end refers to ${endpoint.componentId}.${endpoint.portId}, which does not exist.`, { side });
      }
    }
    if (wire.source?.kind === 'port' && wire.target?.kind === 'port'
      && wire.source.componentId === wire.target.componentId && wire.source.portId === wire.target.portId) {
      emit('RC-STR-006', entity, `Conductor ${wire.label || wire.id} starts and ends on the same pin.`);
    }
    if (wire.route && !(routedLength(wire) > 0)) emit('RC-MFG-001', entity, `Conductor ${wire.label || wire.id} has no routed length, so no cut length.`);
    const label = (wire.label || '').trim();
    if (!label && !(wire.signal || '').trim()) emit('RC-DOC-001', entity, `Conductor ${wire.id} has neither a label nor a signal.`);
    if (label && label !== (wire.signal || '').trim()) byLabel.set(label, [...(byLabel.get(label) || []), wire.id]);
  }
  // one number for one potential is how many control drawings are numbered: that is no mistake
  const netOfWire = new Map(deriveNets(document).flatMap((net) => net.wireIds.map((id) => [id, net.id])));
  for (const [label, ids] of byLabel) {
    if (new Set(ids.map((id) => netOfWire.get(id))).size > 1) emit('RC-MFG-002', ids.map((id) => ({ kind: 'wire', id })), `Conductor label ${label} is used ${ids.length} times.`, { label });
  }

  checkCabling(document, cablingConfig(options.cabling), emit);

  const nets = deriveNets(document);
  for (const net of nets) {
    const entities = net.wireIds.map((id) => ({ kind: 'wire', id }));
    if (net.signals.length > 1) emit('RC-ELE-001', entities, `Signals ${net.signals.join(', ')} are joined on one net.`, { signals: net.signals });
    const classes = net.pins.map((pin) => pin.electricalClass);
    const drivers = net.pins.filter((pin) => DRIVERS.has(pin.electricalClass));
    const name = (pin) => `${pin.designator}.${pin.pin}`;
    if (drivers.length > 1) emit('RC-ELE-002', entities, `Net ${net.id}: outputs ${drivers.map(name).join(', ')} drive each other.`, { pins: drivers.map(name) });
    else if (classes.includes('power-output') && classes.includes('ground')) {
      emit('RC-ELE-002', entities, `Net ${net.id}: a power output is tied to ground.`, { pins: net.pins.filter((pin) => pin.electricalClass === 'power-output' || pin.electricalClass === 'ground').map(name) });
    }
    const inputs = net.pins.filter((pin) => pin.electricalClass === 'power-input' || pin.electricalClass === 'signal-input');
    if (inputs.length && inputs.length === net.pins.length) emit('RC-ELE-005', entities, `Net ${net.id}: only inputs (${inputs.map(name).join(', ')}), nothing drives it.`, { pins: inputs.map(name) });
  }

  const rank = (severity) => SEVERITIES.indexOf(severity);
  findings.sort((a, b) => rank(b.severity) - rank(a.severity) || a.ruleId.localeCompare(b.ruleId) || a.message.localeCompare(b.message));
  const summary = { info: 0, warning: 0, error: 0, blocker: 0, total: findings.length };
  for (const finding of findings) summary[finding.severity] += 1;
  return { findings, summary, nets };
}

/**
 * Validate one model of a project: the editor's geometry and routing issues plus the design rules, with the
 * project's policy applied. The policy is the project setting "designRules":
 *   { "severity": { "RC-BOM-001": "off" }, "waivers": [ { "fingerprint": "...", "reason": "..." } ] }
 * A waived finding stays in the report, marked, and does not count.
 */
export function validateProject(project, options = {}) {
  const editor = project.loadEditorDocument({ modelId: options.modelId, pageId: options.pageId, viewKind: options.viewKind });
  const policy = project.getProjectSetting('designRules', {}) || {};
  const result = runDesignRules(editor.document, { bomItems: project.listBomItems(editor.modelId), severity: policy.severity || {}, cabling: project.getCablingConfig() });
  const findings = [...result.findings];
  const engine = new HarnessEditorEngine(structuredClone(editor.document), { autoRoute: true, validateOnChange: true });
  for (const issue of engine.validationIssues) {
    const ruleId = `EDITOR-${issue.code}`;
    const severity = (policy.severity || {})[ruleId] || issue.severity;
    if (severity === 'off') continue;
    const entities = issue.entityIds.map((id) => ({ kind: editor.document.wires[id] ? 'wire' : editor.document.components[id] ? 'component' : 'entity', id }));
    findings.push({
      ruleId, group: 'geometry', severity, title: issue.code, message: issue.message, entities,
      parameters: issue.suggestedAction ? { suggestedAction: issue.suggestedAction } : {},
      fingerprint: sha256(`${ruleId}|${[...issue.entityIds].sort().join('|')}`).slice(0, 16),
    });
  }
  const waivers = new Map((Array.isArray(policy.waivers) ? policy.waivers : []).map((waiver) => [waiver.fingerprint, waiver]));
  const summary = { info: 0, warning: 0, error: 0, blocker: 0, waived: 0, total: findings.length };
  for (const finding of findings) {
    const waiver = waivers.get(finding.fingerprint);
    if (waiver) { finding.waived = true; finding.waiverReason = waiver.reason || ''; summary.waived += 1; } else summary[finding.severity] += 1;
  }
  const rank = (finding) => (finding.waived ? -1 : SEVERITIES.indexOf(finding.severity));
  findings.sort((a, b) => rank(b) - rank(a) || a.ruleId.localeCompare(b.ruleId) || a.message.localeCompare(b.message));
  return {
    schema: 'routecore-validation/1', project: project.getMeta().name, modelId: editor.modelId, viewKind: editor.viewKind,
    passed: summary.error + summary.blocker === 0, summary, findings, nets: result.nets,
  };
}

/** Add or remove a waiver for a finding fingerprint in the project's policy. */
export function setWaiver(project, fingerprint, reason = null) {
  const policy = project.getProjectSetting('designRules', {}) || {};
  const waivers = (Array.isArray(policy.waivers) ? policy.waivers : []).filter((waiver) => waiver.fingerprint !== fingerprint);
  if (reason !== null) waivers.push({ fingerprint: String(fingerprint), reason: String(reason), createdAt: new Date().toISOString() });
  return project.setProjectSetting('designRules', { ...policy, waivers });
}
