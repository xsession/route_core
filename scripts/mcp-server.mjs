#!/usr/bin/env node
// A local MCP server for RouteCore over stdio (JSON-RPC 2.0, one message per line): focused tools on project
// files, no SQL and no free file access. It opens no network connection and calls no model.
//
//   node scripts/mcp-server.mjs [--root DIR] [--read-only]
//
// Projects are read and written only below the root (default: the "projects" folder of ROUTECORE_HOME);
// exports go to "<root>/exports/<project>". --read-only leaves out every tool that writes.
import { createInterface } from 'node:readline';
import { existsSync, mkdirSync, realpathSync } from 'node:fs';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { setWaiver, validateProject } from '../apps/studio/server/design-rules.mjs';
import { availableExports } from '../apps/studio/server/exporters.mjs';
import { IMPORT_FORMATS, stageImport } from '../apps/studio/server/importers.mjs';
import { applyNetlist, createProjectFromNetlist } from '../apps/studio/server/netlist.mjs';
import { exportTo, listProjects, modelState, projectSummary, searchParts, withProject } from '../apps/studio/server/automation.mjs';
import { APP_VERSION, hasSupportedProjectExtension, projectsDirectory, PROJECT_EXTENSION } from '../apps/studio/server/util.mjs';

const text = { type: 'string' };
const projectArg = { project: { type: 'string', description: 'Project file, a name or a path below the root.' } };
const modelArg = { modelId: { type: 'string', description: 'Model id; the active model when absent.' } };

export function createTools({ root, readOnly = false }) {
  const base = resolve(root);
  mkdirSync(base, { recursive: true });
  const realBase = realpathSync(base);
  const inside = (path) => {
    const parent = existsSync(path) ? realpathSync(path) : join(existsSync(dirname(path)) ? realpathSync(dirname(path)) : dirname(path), basename(path));
    const rel = relative(realBase, parent);
    if (rel.startsWith('..') || rel.split(sep).includes('..') || resolve(realBase, rel) !== parent) throw new Error('The path is outside the projects root.');
    return parent;
  };
  const projectPath = (name, mustExist = true) => {
    if (!name) throw new Error('Give the project.');
    let path = resolve(base, String(name));
    if (!hasSupportedProjectExtension(path)) path += PROJECT_EXTENSION;
    path = inside(path);
    if (mustExist && !existsSync(path)) throw new Error(`No project ${name} below the root. Use list_projects.`);
    return path;
  };
  const tools = [
    { name: 'list_projects', description: 'List the RouteCore project files below the root.', write: false,
      inputSchema: { type: 'object', properties: {} }, run: () => listProjects(base).map((item) => ({ ...item, path: relative(base, item.path) })) },
    { name: 'get_project_summary', description: 'Name, models, counts of components, conductors and nets, and the validation totals of a project.', write: false,
      inputSchema: { type: 'object', properties: { ...projectArg, ...modelArg }, required: ['project'] },
      run: (a) => withProject(projectPath(a.project), (project) => ({ ...projectSummary(project, a.modelId), path: relative(base, project.path) })) },
    { name: 'get_model_state', description: 'Components with pins, conductors with their ends, and derived nets of one model.', write: false,
      inputSchema: { type: 'object', properties: { ...projectArg, ...modelArg }, required: ['project'] },
      run: (a) => withProject(projectPath(a.project), (project) => modelState(project, a.modelId)) },
    { name: 'validate_design', description: 'Run the design rules and the editor checks; returns findings with rule id, severity, entities and fingerprint.', write: false,
      inputSchema: { type: 'object', properties: { ...projectArg, ...modelArg }, required: ['project'] },
      run: (a) => withProject(projectPath(a.project), (project) => { const report = validateProject(project, { modelId: a.modelId }); delete report.nets; return report; }) },
    { name: 'search_local_parts', description: 'Search the local component and cable libraries.', write: false,
      inputSchema: { type: 'object', properties: { query: text } }, run: (a) => searchParts(a.query || '') },
    { name: 'list_formats', description: 'The export and import formats.', write: false,
      inputSchema: { type: 'object', properties: {} }, run: () => ({ exports: availableExports().map((entry) => ({ id: entry.id, label: entry.label })), imports: IMPORT_FORMATS }) },
    { name: 'preview_import', description: 'Parse a wiring schedule (csv), KiCad netlist (kicad), WireViz file (wireviz) or neutral netlist without writing anything.', write: false,
      inputSchema: { type: 'object', properties: { format: { type: 'string', enum: IMPORT_FORMATS.map((entry) => entry.id) }, text, name: text }, required: ['format', 'text'] },
      run: (a) => { const staged = stageImport(a.format, a.text, { name: a.name }); return { summary: staged.summary, warnings: staged.warnings, name: staged.netlist.name }; } },
    { name: 'import_design', description: 'Commit an import as a whole: into a new project, or into an existing one as a single change (one history entry).', write: true,
      inputSchema: { type: 'object', properties: { format: { type: 'string', enum: IMPORT_FORMATS.map((entry) => entry.id) }, text, name: text, project: { type: 'string', description: 'New project name, or the existing project when "into" is true.' }, into: { type: 'boolean' } }, required: ['format', 'text', 'project'] },
      run: (a) => {
        const staged = stageImport(a.format, a.text, { name: a.name });
        if (a.into) {
          return withProject(projectPath(a.project), (project) => {
            const editor = project.loadEditorDocument({});
            const report = applyNetlist(editor.document, staged.netlist);
            project.saveEditorDocument({ modelId: editor.modelId, pageId: editor.pageId, viewKind: editor.viewKind, document: editor.document, selectedEntities: [], reason: `import ${a.format}` });
            return { ...report, warnings: [...staged.warnings, ...report.warnings], path: relative(base, project.path) };
          });
        }
        const path = projectPath(a.project, false);
        if (existsSync(path)) throw new Error(`Project ${a.project} exists; choose another name.`);
        const report = createProjectFromNetlist(staged.netlist, path);
        return { ...report, warnings: [...staged.warnings, ...report.warnings], path: relative(base, report.path) };
      } },
    { name: 'export_documents', description: 'Write exports of a project to "exports/<project>" below the root; returns the files.', write: true,
      inputSchema: { type: 'object', properties: { ...projectArg, ...modelArg, formats: { type: 'array', items: { type: 'string' }, description: 'Export format ids; see list_formats.' } }, required: ['project', 'formats'] },
      run: (a) => { const path = projectPath(a.project); return withProject(path, (project) => exportTo(project, a.formats || [], join(base, 'exports', basename(path).replace(/\.[^.]+$/, '')), { modelId: a.modelId }).map((item) => ({ ...item, path: relative(base, item.path) }))); } },
    { name: 'generate_assembly', description: 'Generate an assembly model from components and conductors of a model (all of them when none are named).', write: true,
      inputSchema: { type: 'object', properties: { ...projectArg, ...modelArg, name: text, componentIds: { type: 'array', items: text }, wireIds: { type: 'array', items: text } }, required: ['project', 'name'] },
      run: (a) => withProject(projectPath(a.project), (project) => {
        const source = project.loadEditorDocument({ modelId: a.modelId });
        const result = project.generateAssembly({ name: a.name, sourceModelId: source.modelId, componentIds: a.componentIds?.length ? a.componentIds : source.document.componentOrder, wireIds: a.wireIds?.length ? a.wireIds : source.document.wireOrder });
        return { models: project.listModelsAndPages().models.map((model) => ({ id: model.id, name: model.name, kind: model.kind })), generated: result?.modelId || result?.activeModelId || null };
      }) },
    { name: 'preview_assembly_sync', description: 'What a synchronisation of an assembly with its plan would change; nothing is applied.', write: false,
      inputSchema: { type: 'object', properties: { ...projectArg, assemblyModelId: text }, required: ['project'] },
      run: (a) => withProject(projectPath(a.project), (project) => project.previewAssemblySync(a.assemblyModelId || null)) },
    { name: 'create_revision', description: 'Record a named, immutable revision of a model.', write: true,
      inputSchema: { type: 'object', properties: { ...projectArg, ...modelArg, name: text, message: text }, required: ['project', 'name'] },
      run: (a) => withProject(projectPath(a.project), (project) => project.createRevision({ modelId: a.modelId, name: a.name, message: a.message || '' })) },
    { name: 'undo_batch', description: 'Go back to the state before a command of the history (non-destructive: it adds a history entry). Without a sequence number it lists the recent commands.', write: true,
      inputSchema: { type: 'object', properties: { ...projectArg, commandSequence: { type: 'integer' } }, required: ['project'] },
      run: (a) => withProject(projectPath(a.project), (project) => (Number.isInteger(a.commandSequence) ? project.restoreCommand(a.commandSequence) && { restored: a.commandSequence } : project.getCommandLog(20))) },
    { name: 'set_waiver', description: 'Waive a finding by its fingerprint with a reason, or remove the waiver.', write: true,
      inputSchema: { type: 'object', properties: { ...projectArg, fingerprint: text, reason: text, remove: { type: 'boolean' } }, required: ['project', 'fingerprint'] },
      run: (a) => withProject(projectPath(a.project), (project) => setWaiver(project, a.fingerprint, a.remove ? null : String(a.reason || ''))) },
  ];
  return tools.filter((tool) => !readOnly || !tool.write);
}

/** Answer one JSON-RPC message; returns the reply, or null for a notification. */
export function handleMessage(message, tools) {
  const reply = (result) => ({ jsonrpc: '2.0', id: message.id, result });
  const fail = (code, text_) => ({ jsonrpc: '2.0', id: message.id ?? null, error: { code, message: text_ } });
  if (!message || message.jsonrpc !== '2.0' || typeof message.method !== 'string') return fail(-32600, 'Invalid request');
  if (message.id === undefined) return null;
  if (message.method === 'initialize') {
    return reply({ protocolVersion: message.params?.protocolVersion || '2025-06-18', capabilities: { tools: {} },
      serverInfo: { name: 'routecore', version: APP_VERSION }, instructions: 'Local RouteCore harness projects. Read with get_model_state, check with validate_design, import with preview_import then import_design.' });
  }
  if (message.method === 'ping') return reply({});
  if (message.method === 'tools/list') return reply({ tools: tools.map(({ name, description, inputSchema }) => ({ name, description, inputSchema })) });
  if (message.method === 'tools/call') {
    const tool = tools.find((candidate) => candidate.name === message.params?.name);
    if (!tool) return fail(-32602, `Unknown tool: ${message.params?.name}`);
    try {
      const value = tool.run(message.params.arguments || {});
      return reply({ content: [{ type: 'text', text: JSON.stringify(value, null, 2) }], isError: false });
    } catch (error) {
      return reply({ content: [{ type: 'text', text: error.message }], isError: true });
    }
  }
  return fail(-32601, `Method not found: ${message.method}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const args = process.argv.slice(2);
  const root = args.includes('--root') ? args[args.indexOf('--root') + 1] : projectsDirectory();
  const tools = createTools({ root, readOnly: args.includes('--read-only') });
  const lines = createInterface({ input: process.stdin, crlfDelay: Infinity });
  lines.on('line', (line) => {
    if (!line.trim()) return;
    let reply;
    try { reply = handleMessage(JSON.parse(line), tools); } catch { reply = { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }; }
    if (reply) process.stdout.write(`${JSON.stringify(reply)}\n`);
  });
}
