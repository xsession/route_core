#!/usr/bin/env node
// RouteCore from the command line: project files without the studio's window or server.
//
//   routecore project create  <file> [--name N] [--template blank|sample]
//   routecore project summary <file>
//   routecore project validate <file> [--model ID] [--fail-on error|warning|info]
//   routecore project export  <file> --format F[,F…]|all [--output DIR] [--model ID]
//   routecore project diff    <a> <b>
//   routecore project list    [DIR]
//   routecore import <source> --output <file> [--format csv|kicad|wireviz|netlist] [--name N] [--refs REGEX]
//                    [--into <file>] [--dry-run] [--force]
//   routecore parts search [text]
//   routecore assembly generate <file> --name N [--components A,B] [--wires W1,W2]
//   routecore revision create <file> --name N [--message M]
//   routecore exports | imports | rules
//
// Output: text, or JSON with --json, or one JSON object per line with --jsonl.
// Exit codes: 0 done, 1 validation findings at or above --fail-on, 2 wrong usage or a file that cannot be
// read or parsed, 3 a conflict (the target exists), 70 an internal failure.
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { RULES, SEVERITIES, validateProject } from '../apps/studio/server/design-rules.mjs';
import { availableExports } from '../apps/studio/server/exporters.mjs';
import { IMPORT_FORMATS } from '../apps/studio/server/importers.mjs';
import { createProject, diffProjects, exportTo, importFile, listProjects, projectSummary, searchParts, withProject } from '../apps/studio/server/automation.mjs';

const VALUE_FLAGS = new Set(['name', 'template', 'model', 'fail-on', 'format', 'output', 'refs', 'into', 'components', 'wires', 'message', 'description', 'organization']);

function parse(argv) {
  const positional = [];
  const flags = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (!arg.startsWith('--')) { positional.push(arg); continue; }
    const [name, inline] = arg.slice(2).split(/=(.*)/s);
    if (VALUE_FLAGS.has(name)) {
      const value = inline ?? argv[++i];
      if (value === undefined) throw usage(`--${name} needs a value`);
      flags[name] = value;
    } else flags[name] = true;
  }
  return { positional, flags };
}

function usage(message) { return Object.assign(new Error(message), { code: 'USAGE' }); }
function need(value, what) { if (!value) throw usage(`Missing ${what}.`); return value; }
const list = (value) => (value ? String(value).split(',').map((item) => item.trim()).filter(Boolean) : []);

export function run(argv) {
  const { positional, flags } = parse(argv);
  const [group, action, ...rest] = positional;
  if (!group || flags.help) return { text: HELP, value: { help: HELP } };

  if (group === 'exports') return { rows: availableExports(), text: availableExports().map((entry) => `${entry.id.padEnd(26)} ${entry.label}`).join('\n') };
  if (group === 'imports') return { rows: IMPORT_FORMATS, text: IMPORT_FORMATS.map((entry) => `${entry.id.padEnd(10)} ${entry.label} (${entry.extensions.join(', ')})`).join('\n') };
  if (group === 'rules') return { rows: RULES, text: RULES.map((rule) => `${rule.id}  ${rule.severity.padEnd(8)} ${rule.group.padEnd(14)} ${rule.title}`).join('\n') };

  if (group === 'import') {
    const source = need(action, 'the file to import');
    if (!flags.output && !flags.into && !flags['dry-run']) throw usage('Give --output <file>, --into <file> or --dry-run.');
    const value = importFile(source, flags.output, { format: flags.format, name: flags.name, refs: flags.refs, into: flags.into, dryRun: flags['dry-run'] === true, force: flags.force === true });
    const counts = value.committed ? `${value.components} components, ${value.wires} conductors -> ${value.path}` : `${value.summary.components} components, ${value.summary.wires} conductors (not written)`;
    return { value, text: [`${value.format}: ${counts}`, ...value.warnings.map((warning) => `  warning: ${warning}`)].join('\n') };
  }

  if (group === 'parts' && action === 'search') {
    const value = searchParts(rest.join(' '));
    const rows = [...value.components.map((item) => ({ type: 'component', ...item })), ...value.cables.map((item) => ({ type: 'cable', ...item }))];
    return { value, rows, text: rows.map((row) => `${row.type.padEnd(10)} ${String(row.name).padEnd(36)} ${row.manufacturer || ''} ${row.partNumber || ''}`).join('\n') || 'No parts.' };
  }

  if (group === 'assembly' && action === 'generate') {
    const value = withProject(need(rest[0], 'the project file'), (project) => {
      const source = project.loadEditorDocument({ modelId: flags.model });
      const componentIds = flags.components ? list(flags.components) : source.document.componentOrder;
      const wireIds = flags.wires ? list(flags.wires) : source.document.wireOrder;
      return project.generateAssembly({ name: need(flags.name, '--name'), sourceModelId: source.modelId, componentIds, wireIds });
    });
    return { value, text: `Assembly ${flags.name} generated.` };
  }

  if (group === 'revision' && action === 'create') {
    const value = withProject(need(rest[0], 'the project file'), (project) => project.createRevision({ modelId: flags.model, name: need(flags.name, '--name'), message: flags.message || '' }));
    return { value, text: `Revision ${value?.name || flags.name} created.` };
  }

  if (group !== 'project') throw usage(`Unknown command: ${positional.join(' ')}`);

  if (action === 'list') {
    const rows = listProjects(rest[0]);
    return { rows, text: rows.map((row) => `${row.modifiedAt}  ${row.path}`).join('\n') || 'No projects.' };
  }
  if (action === 'create') {
    const value = createProject(need(rest[0], 'the project file'), { name: flags.name, template: flags.template, description: flags.description, organization: flags.organization });
    return { value, text: `Created ${value.path}` };
  }
  if (action === 'diff') {
    const value = diffProjects(need(rest[0], 'the first project'), need(rest[1], 'the second project'));
    const lines = [];
    for (const kind of ['components', 'conductors']) for (const change of ['added', 'removed', 'changed']) for (const id of value[kind][change]) lines.push(`${change.padEnd(8)} ${kind.slice(0, -1)} ${id}`);
    return { value, rows: lines.map((line) => { const [change, kind, id] = line.split(/\s+/); return { change, kind, id }; }), text: lines.join('\n') || 'No difference.', exitCode: 0 };
  }
  const file = need(rest[0], 'the project file');
  if (action === 'summary') {
    const value = withProject(file, (project) => projectSummary(project, flags.model));
    return { value, text: [`${value.name}  (${value.path})`, `models: ${value.models.map((model) => `${model.name} [${model.kind}]`).join(', ')}`,
      `components ${value.counts.components}, conductors ${value.counts.conductors}, nets ${value.counts.nets}, revisions ${value.counts.revisions}`,
      `validation: ${value.validation.error} errors, ${value.validation.warning} warnings, ${value.validation.info} notes`].join('\n') };
  }
  if (action === 'validate') {
    const threshold = flags['fail-on'] || 'error';
    if (!SEVERITIES.includes(threshold)) throw usage(`--fail-on takes one of ${SEVERITIES.join(', ')}.`);
    const value = withProject(file, (project) => validateProject(project, { modelId: flags.model }));
    delete value.nets;
    const failing = value.findings.filter((finding) => !finding.waived && SEVERITIES.indexOf(finding.severity) >= SEVERITIES.indexOf(threshold));
    const lines = value.findings.map((finding) => `${(finding.waived ? 'waived' : finding.severity).padEnd(8)} ${finding.ruleId.padEnd(34)} ${finding.message}`);
    lines.push(`${value.summary.error + value.summary.blocker} errors, ${value.summary.warning} warnings, ${value.summary.info} notes, ${value.summary.waived} waived`);
    return { value, rows: value.findings, text: lines.join('\n'), exitCode: failing.length ? 1 : 0 };
  }
  if (action === 'export') {
    const wanted = need(flags.format, '--format');
    const formats = wanted === 'all' ? availableExports().map((entry) => entry.id) : list(wanted);
    const rows = withProject(file, (project) => exportTo(project, formats, flags.output || '.', { modelId: flags.model }));
    return { rows, text: rows.map((row) => `${row.format.padEnd(26)} ${row.path}`).join('\n') };
  }
  throw usage(`Unknown command: ${positional.join(' ')}`);
}

const HELP = `RouteCore command line

  project create <file> [--name N] [--template blank|sample]
  project summary <file>
  project validate <file> [--model ID] [--fail-on error|warning|info]
  project export <file> --format F[,F...]|all [--output DIR] [--model ID]
  project diff <a> <b>
  project list [DIR]
  import <source> --output <file> | --into <file> | --dry-run   [--format csv|kicad|wireviz|netlist] [--name N] [--refs REGEX] [--force]
  parts search [text]
  assembly generate <file> --name N [--components A,B] [--wires W1,W2]
  revision create <file> --name N [--message M]
  exports | imports | rules

  --json one JSON document, --jsonl one JSON object per line
  exit codes: 0 done, 1 findings, 2 usage or unreadable input, 3 conflict, 70 internal failure`;

export function main(argv, out = process.stdout, err = process.stderr) {
  const json = argv.includes('--json');
  const jsonl = argv.includes('--jsonl');
  try {
    const result = run(argv.filter((arg) => arg !== '--json' && arg !== '--jsonl'));
    if (jsonl) out.write(`${(result.rows || [result.value]).map((row) => JSON.stringify(row)).join('\n')}\n`);
    else if (json) out.write(`${JSON.stringify(result.value ?? result.rows, null, 2)}\n`);
    else out.write(`${result.text}\n`);
    return result.exitCode || 0;
  } catch (error) {
    const code = error.code === 'USAGE' || error.code === 'NOT_FOUND' || error.code === 'ENOENT' || error instanceof SyntaxError ? 2
      : error.code === 'CONFLICT' || / exists/.test(error.message) ? 3
        : /^(This is not|The (schedule|netlist|file) |Unsupported|YAML|Select at least)/.test(error.message) ? 2 : 70;
    if (json || jsonl) out.write(`${JSON.stringify({ error: error.message, exitCode: code })}\n`);
    else err.write(`routecore: ${error.message}\n`);
    return code;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) process.exitCode = main(process.argv.slice(2));
