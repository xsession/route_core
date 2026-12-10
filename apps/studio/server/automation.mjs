// What the command line tool and the MCP server share: operations on project files without the HTTP server.
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { AppDatabase } from './app-database.mjs';
import { validateProject } from './design-rules.mjs';
import { availableExports, generateExport } from './exporters.mjs';
import { detectFormat, stageImport } from './importers.mjs';
import { applyNetlist, createProjectFromNetlist } from './netlist.mjs';
import { ProjectDatabase } from './project-database.mjs';
import { PROJECT_EXTENSIONS, appHome, hasSupportedProjectExtension, normalizeProjectPath, projectsDirectory } from './util.mjs';

/** Open a project file, hand it to fn, and close it whatever happens. */
export function withProject(path, fn) {
  const file = resolve(String(path));
  if (!existsSync(file)) throw Object.assign(new Error(`Project file does not exist: ${file}`), { code: 'NOT_FOUND' });
  const project = new ProjectDatabase(file);
  try { return fn(project); } finally { project.close(); }
}

export function listProjects(directory = projectsDirectory()) {
  const folder = resolve(directory);
  if (!existsSync(folder)) return [];
  return readdirSync(folder).filter((name) => hasSupportedProjectExtension(name)).sort().map((name) => {
    const path = join(folder, name);
    const stat = statSync(path);
    return { name: basename(name).replace(/\.[^.]+$/, ''), path, bytes: stat.size, modifiedAt: stat.mtime.toISOString() };
  });
}

export function createProject(path, input = {}) {
  const file = normalizeProjectPath(path, input.name || 'Untitled Harness');
  if (existsSync(file)) throw Object.assign(new Error(`${file} exists.`), { code: 'CONFLICT' });
  const project = ProjectDatabase.create(file, { name: input.name || basename(file).replace(/\.[^.]+$/, ''), description: input.description || '', organization: input.organization || '', template: input.template || 'blank' });
  try { return { path: file, ...project.getMeta() }; } finally { project.close(); }
}

export function projectSummary(project, modelId = undefined) {
  const meta = project.getMeta();
  const structure = project.listModelsAndPages();
  const editor = project.loadEditorDocument({ modelId });
  const report = validateProject(project, { modelId: editor.modelId });
  return {
    path: project.path, name: meta.name, description: meta.description || '', organization: meta.organization || '',
    models: structure.models.map((model) => ({ id: model.id, name: model.name, kind: model.kind })),
    activeModelId: editor.modelId,
    counts: { components: editor.document.componentOrder.length, conductors: editor.document.wireOrder.length, nets: report.nets.length, revisions: project.listRevisions(editor.modelId).length, bomItems: project.listBomItems(editor.modelId).length },
    validation: { passed: report.passed, ...report.summary },
  };
}

/** The model as an agent or a script wants it: components with pins, conductors with named ends, nets. */
export function modelState(project, modelId = undefined) {
  const editor = project.loadEditorDocument({ modelId });
  const document = editor.document;
  const end = (endpoint) => (endpoint.kind === 'port'
    ? { component: endpoint.componentId, pin: endpoint.portId }
    : { kind: endpoint.kind, reference: endpoint.reference || endpoint.junctionId || null });
  const report = validateProject(project, { modelId: editor.modelId });
  return {
    modelId: editor.modelId, pageId: editor.pageId, viewKind: editor.viewKind,
    components: document.componentOrder.map((id) => {
      const component = document.components[id];
      return { id, designator: component.designator, kind: component.kind, title: component.labels?.title || '', partNumber: component.labels?.partNumber || '',
        position: component.transform?.position || null,
        pins: component.ports.map((port) => ({ id: port.id, label: port.label, function: port.function || '', class: port.electricalClass, side: port.side })) };
    }),
    conductors: document.wireOrder.map((id) => {
      const wire = document.wires[id];
      return { id, label: wire.label || '', signal: wire.signal || '', kind: wire.kind, from: end(wire.source), to: end(wire.target), color: wire.style?.pattern?.color || '' };
    }),
    nets: report.nets.map((net) => ({ id: net.id, signals: net.signals, conductors: net.wireIds, pins: net.pins.map((pin) => `${pin.designator}.${pin.pin}`) })),
  };
}

export function exportTo(project, formats, directory, options = {}) {
  const known = new Set(availableExports().map((entry) => entry.id));
  const folder = resolve(directory);
  mkdirSync(folder, { recursive: true });
  return formats.map((format) => {
    if (!known.has(format)) throw Object.assign(new Error(`Unsupported export format: ${format}. Known: ${[...known].join(', ')}`), { code: 'USAGE' });
    const output = generateExport(project, format, options);
    const path = join(folder, basename(output.filename));
    writeFileSync(path, output.body);
    return { format, path, bytes: Buffer.byteLength(output.body), mediaType: output.mediaType };
  });
}

export function importFile(source, output, options = {}) {
  const text = readFileSync(resolve(source), 'utf8');
  const staged = stageImport(options.format || detectFormat(source, text), text, options);
  if (options.dryRun) return { committed: false, format: staged.format, summary: staged.summary, warnings: staged.warnings };
  if (options.into) {
    return withProject(options.into, (project) => {
      const editor = project.loadEditorDocument({});
      const report = applyNetlist(editor.document, staged.netlist);
      project.saveEditorDocument({ modelId: editor.modelId, pageId: editor.pageId, viewKind: editor.viewKind, document: editor.document, selectedEntities: [], reason: `import ${staged.format}` });
      return { committed: true, format: staged.format, path: project.path, components: report.components, wires: report.wires, warnings: [...staged.warnings, ...report.warnings] };
    });
  }
  const file = normalizeProjectPath(output, staged.netlist.name || 'Imported harness');
  if (existsSync(file) && !options.force) throw Object.assign(new Error(`${file} exists: pass --force to replace it`), { code: 'CONFLICT' });
  const report = createProjectFromNetlist(staged.netlist, file, { force: options.force === true });
  return { committed: true, format: staged.format, path: report.path, components: report.components, wires: report.wires, warnings: [...staged.warnings, ...report.warnings] };
}

export function searchParts(query = '', home = appHome()) {
  const library = new AppDatabase(home);
  try {
    return {
      components: library.listComponents(query).map((item) => ({ id: item.id, name: item.name, category: item.category, manufacturer: item.manufacturer, partNumber: item.partNumber, tags: item.tags })),
      cables: library.listCables(query).map((item) => ({ id: item.id, name: item.name, manufacturer: item.manufacturer, partNumber: item.partNumber })),
    };
  } finally { library.close(); }
}

/** What differs between two projects' active models, by entity id. */
export function diffProjects(pathA, pathB) {
  const load = (path) => withProject(path, (project) => modelState(project));
  const [a, b] = [load(pathA), load(pathB)];
  const compare = (listA, listB) => {
    const mapA = new Map(listA.map((item) => [item.id, JSON.stringify(item)]));
    const mapB = new Map(listB.map((item) => [item.id, JSON.stringify(item)]));
    return {
      added: [...mapB.keys()].filter((id) => !mapA.has(id)),
      removed: [...mapA.keys()].filter((id) => !mapB.has(id)),
      changed: [...mapA.keys()].filter((id) => mapB.has(id) && mapA.get(id) !== mapB.get(id)),
    };
  };
  const result = { components: compare(a.components, b.components), conductors: compare(a.conductors, b.conductors) };
  result.identical = Object.values(result).every((part) => !part.added.length && !part.removed.length && !part.changed.length);
  return result;
}

export { PROJECT_EXTENSIONS };
