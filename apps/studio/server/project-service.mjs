import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { applyNetlist, createProjectFromNetlist } from './netlist.mjs';
import { AppDatabase } from './app-database.mjs';
import { ProjectDatabase } from './project-database.mjs';
import {
  APP_VERSION,
  APPLICATION_NAME,
  PROJECT_EXTENSION,
  appHome,
  defaultProjectPath,
  normalizeProjectPath,
} from './util.mjs';

export class ProjectService {
  constructor(options = {}) {
    this.appDatabase = new AppDatabase(options.home || appHome());
    this.project = null;
  }

  openInitial(projectPath = null) {
    if (projectPath) return this.openProject(projectPath);
    const recent = this.appDatabase.listRecentProjects().find((item) => !item.missing);
    if (recent) return this.openProject(recent.path);
    const demoPath = defaultProjectPath('RouteCore Demonstration');
    if (existsSync(demoPath)) return this.openProject(demoPath);
    return this.createProject({ path: demoPath, name: 'RouteCore Demonstration', template: 'sample' });
  }

  close() {
    this.project?.close();
    this.project = null;
    this.appDatabase.close();
  }

  requireProject() {
    if (!this.project) throw new Error('No project is open.');
    return this.project;
  }

  createProject(input = {}) {
    const path = normalizeProjectPath(input.path, input.name || 'Untitled Harness');
    const created = ProjectDatabase.create(path, {      // the open project stays when this fails
      name: input.name || 'Untitled Harness',
      description: input.description || '',
      organization: input.organization || '',
      template: input.template || 'blank',
    });
    this.project?.close();
    this.project = created;
    const meta = this.project.getMeta();
    this.appDatabase.recordRecentProject(meta, path);
    return this.project.getWorkspace();
  }

  /**
   * Commit a staged netlist as a whole: into a new project file (the default), or into the open model as one
   * saved change, which is one entry of the command history.
   */
  importNetlist(netlist, options = {}) {
    if (options.target === 'current') {
      const project = this.requireProject();
      const editor = project.loadEditorDocument({});
      const report = applyNetlist(editor.document, netlist);
      project.saveEditorDocument({ modelId: editor.modelId, pageId: editor.pageId, viewKind: editor.viewKind,
        document: editor.document, selectedEntities: [], reason: `import ${netlist.source || 'netlist'}` });
      return { path: project.path, target: 'current', ...report };
    }
    const path = normalizeProjectPath(options.path, netlist.name || 'Imported harness');
    if (this.project && resolve(this.project.path) === path) { this.project.close(); this.project = null; }
    const report = createProjectFromNetlist(netlist, path, { force: options.replace === true });
    this.openProject(path);
    return { target: 'new', ...report };
  }

  openProject(path) {
    const normalized = normalizeProjectPath(path);
    if (!existsSync(normalized)) throw new Error(`Project file does not exist: ${normalized}`);
    const opened = new ProjectDatabase(normalized);        // throws before the open project is given up
    this.project?.close();
    this.project = opened;
    const meta = this.project.getMeta();
    this.appDatabase.recordRecentProject(meta, normalized);
    return this.project.getWorkspace();
  }

  bootstrap() {
    const project = this.requireProject();
    return {
      application: {
        name: APPLICATION_NAME,
        version: APP_VERSION,
        offline: true,
        networkPolicy: 'loopback-only',
        projectFormat: `SQLite ${PROJECT_EXTENSION} (legacy .ohcad supported)`,
      },
      settings: this.appDatabase.getSettings(),
      recentProjects: this.appDatabase.listRecentProjects(),
      workspace: project.getWorkspace(),
      library: {
        components: this.appDatabase.listComponents(),
        cables: this.appDatabase.listCables(),
      },
    };
  }
}
