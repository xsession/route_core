import { DEFAULT_DARK_THEME, DEFAULT_LIGHT_THEME, HarnessEditorEngine, contrastingText, createEmptyDocument, createSpatialHarnessDocument, renderEditorSvg, } from '../vendor/editor-core/index.js';
import { ApiError, StudioApi } from './api.js';
import { CABLING_DEFAULTS, bundleOf, cablingConfig, computeCabling, parseSize, sizeText, suggestSize } from './cabling.js';
import { CanvasHost } from './canvas-host.js';
import { buildCustomLibraryComponent, createFreeLabel, duplicateComponent, instantiateLibraryComponent, } from './component-factory.js';
import { byId, checked, clamp, createId, debounce, escapeAttribute, escapeHtml, fieldRow, formatDate, formatNumber, isTextEntryTarget, query, queryOptional, selectControl, selected, textControl, } from './dom.js';
import { ModalManager, toast } from './modal.js';
import { emptyProposal, importDialog } from './part-import.js';
import { ConnectorHalves, halfOf, modelUrl, partDialog, partPicture, partTable, watchPictures, wireDialog } from './part-library.js';
import { attachPathBrowser } from './path-browser.js';
import { isPlantSheet } from './plant.js';
import { PlantView } from './plant-view.js';
import { WorkbenchView } from './workbench-view.js';
import { installSelects } from './select-list.js';
import { benchCables } from './workbench.js';
import { SpatialHarnessEditor } from './spatial-editor.js';
const APPLICATION_NAME = 'RouteCore Offline Studio';
const PROJECT_EXTENSION = '.routecore';
const STORAGE_NAMESPACE = 'routecore';
const LEGACY_STORAGE_NAMESPACE = 'ohcad';
function readLocalSetting(name) {
    const key = `${STORAGE_NAMESPACE}.${name}`;
    const current = localStorage.getItem(key);
    if (current !== null)
        return current;
    const legacy = localStorage.getItem(`${LEGACY_STORAGE_NAMESPACE}.${name}`);
    if (legacy !== null)
        localStorage.setItem(key, legacy);
    return legacy;
}
function writeLocalSetting(name, value) {
    localStorage.setItem(`${STORAGE_NAMESPACE}.${name}`, value);
}
const ROUTE_PATTERNS = [
    'direct',
    'orthogonal',
    'horizontal-first',
    'vertical-first',
    'dogleg-horizontal',
    'dogleg-vertical',
    'trunk-horizontal',
    'trunk-vertical',
    'manual',
];
const ELECTRICAL_CLASSES = [
    'unknown',
    'passive',
    'power-input',
    'power-output',
    'signal-input',
    'signal-output',
    'bidirectional',
    'ground',
    'shield',
];
const SIDES = ['west', 'east', 'north', 'south'];
const COMPONENT_KINDS = ['connector', 'device', 'inline-device', 'passive', 'branch-point', 'termination', 'terminal-point', 'custom'];
const WIRE_KINDS = ['discrete', 'cable-core', 'shield', 'drain', 'bundle', 'mate', 'annotation'];
const CABLE_COLOR_SEQUENCES = {
    iec: ['#22c55e', '#2563eb', '#92400e', '#111827', '#6b7280', '#f97316', '#a855f7', '#ffffff'],
    din: ['#ffffff', '#92400e', '#22c55e', '#facc15', '#6b7280', '#ec4899', '#2563eb', '#dc2626', '#111827', '#a855f7'],
    sae: ['#111827', '#92400e', '#dc2626', '#f97316', '#facc15', '#22c55e', '#2563eb', '#a855f7', '#6b7280', '#ffffff'],
};
function errorMessage(error) {
    return error instanceof Error ? error.message : String(error);
}
function primaryPatternColor(pattern) {
    switch (pattern.kind) {
        case 'solid': return pattern.color;
        case 'stripe': return pattern.base;
        case 'tracer': return pattern.base;
        case 'dual': return pattern.primary;
        case 'shield': return pattern.core || pattern.sheath;
        case 'custom': return pattern.layers[0]?.color || '#64748b';
    }
}
function secondaryPatternColor(pattern) {
    switch (pattern.kind) {
        case 'stripe': return pattern.stripe;
        case 'tracer': return pattern.tracer;
        case 'dual': return pattern.secondary;
        case 'shield': return pattern.sheath;
        case 'custom': return pattern.layers[1]?.color || '#ffffff';
        default: return '#ffffff';
    }
}
function makePattern(kind, primary, secondary) {
    switch (kind) {
        case 'solid': return { kind, color: primary };
        case 'stripe': return { kind, base: primary, stripe: secondary, stripeWidth: 1.4, repeat: 14 };
        case 'tracer': return { kind, base: primary, tracer: secondary, repeat: 16, tracerLength: 5 };
        case 'dual': return { kind, primary, secondary, ratio: 0.55 };
        case 'shield': return { kind, sheath: secondary, core: primary };
        case 'custom': return { kind, layers: [{ color: primary, width: 4 }, { color: secondary, width: 1.4, dash: [5, 8] }] };
    }
}
function endpointLabel(wire, end, document) {
    const endpoint = wire[end];
    if (endpoint.kind === 'port') {
        const component = document.components[endpoint.componentId];
        const port = component?.ports.find((value) => value.id === endpoint.portId);
        return `${component?.designator || endpoint.componentId}.${port?.label || endpoint.portId}`;
    }
    if (endpoint.kind === 'off-page')
        return `OFFPAGE:${endpoint.reference}`;
    if (endpoint.kind === 'junction')
        return `JUNCTION:${endpoint.junctionId}`;
    return `FREE(${formatNumber(endpoint.point.x)}, ${formatNumber(endpoint.point.y)})`;
}
function entityRefForId(document, id) {
    if (document.components[id])
        return { kind: 'component', id };
    if (document.wires[id])
        return { kind: 'wire', id };
    if (document.labels[id])
        return { kind: 'label', id };
    for (const componentId of document.componentOrder) {
        if (document.components[componentId]?.ports.some((port) => port.id === id))
            return { kind: 'port', id: componentId, subId: id };
    }
    return undefined;
}
function selectionDescription(selection) {
    if (!selection.items.length)
        return 'No selection';
    const counts = new Map();
    for (const item of selection.items)
        counts.set(item.kind, (counts.get(item.kind) || 0) + 1);
    return [...counts].map(([kind, count]) => `${count} ${kind}${count === 1 ? '' : 's'}`).join(', ');
}
function pageForView(workspace, modelId, viewKind) {
    return workspace.pages.find((page) => page.modelId === modelId && page.viewKind === viewKind)
        || workspace.pages.find((page) => page.modelId === modelId);
}
installSelects();
class StudioApplication {
    api = new StudioApi();
    modal = new ModalManager();
    halves = new ConnectorHalves({ get: (path) => this.api.get(path) });
    smallParts = null;
    libraryKind = 'all';
    libraryFamily = '';
    bootstrap;
    workspace;
    components = [];
    cables = [];
    host;
    activeLeftTab = 'explorer';
    activeRightTab = 'properties';
    activeBottomTab = 'problems';
    plant = new PlantView({
        api: this.api, modal: this.modal,
        engine: () => this.host.engine, workspace: () => this.workspace, cables: () => this.cables,
        save: () => this.saveNow(true),
        adopt: (workspace, message) => this.adoptWorkspace(workspace, message),
        open: (page) => this.switchView(page.modelId, page.id, page.viewKind),
        select: (items) => this.host.select(items), center: () => this.host.centerOnSelection(), middle: () => this.host.middle(),
        notes: (notes) => this.host.setNotes(notes),
        status: (message, kind) => this.setStatus(message, kind),
        download: (format) => this.downloadExport(format),
        changed: () => this.plantChanged(),
    });
    designRuleFindings = [];
    cabling = { ...CABLING_DEFAULTS };
    saveConflict = false;
    bottomOpen = true;
    theme = 'dark';
    libraryQuery = '';
    pendingPlacementId = null;
    commandLog = [];
    exports = [];
    outputLines = [];
    saveRevision = 0;
    savedRevision = 0;
    saveChain = Promise.resolve();
    lastSaveReason = 'loaded';
    currentViewport;
    menuOpen = null;
    splitDrag = null;
    spatialEditor;
    /** A 3D view is shown instead of the drawing: the product fit, or the bench. */
    spatialMode = false;
    benchMode = false;
    benchView;
    spatialSelection = { cableId: null, pointIndex: null };
    queueSave = debounce(() => void this.saveNow(), 420);
    async start() {
        try {
            this.setStatus('Opening local project database…');
            this.bootstrap = await this.api.get('/api/bootstrap');
            this.workspace = this.bootstrap.workspace;
            this.components = this.bootstrap.library.components;
            this.cables = this.bootstrap.library.cables;
            this.theme = this.resolveTheme(this.bootstrap.settings.theme);
            this.applyTheme();
            this.applyPanelSettings();
            this.host = new CanvasHost(byId('canvas-shell'), byId('canvas'), byId('canvas-empty'), byId('canvas-coordinates'), byId('connection-hint'), this.workspace.editor.document, this.workspace.workspace.viewportState, {
                onDocumentChanged: (document, reason) => this.onDocumentChanged(document, reason),
                onSelectionChanged: (selection) => this.onSelectionChanged(selection),
                onValidationChanged: () => this.onValidationChanged(),
                onStatus: (message, kind) => this.setStatus(message, kind),
                onViewportChanged: (viewport) => this.onViewportChanged(viewport),
                onCoordinates: () => undefined,
                onNote: (id, index) => { const to = this.plant.partners(id)[index]; if (to)
                    void this.plant.goTo(to); },
                onContextMenu: (screen, world, hit) => this.openContextMenu(screen, world, hit),
                onPlaceRequested: (point) => this.placePendingComponent(point),
                onLabelRequested: (point) => this.placeLabel(point),
            });
            this.host.setTheme(this.theme === 'dark');
            this.host.setDrawingElements(this.workspace.drawingElements || []);
            this.currentViewport = this.host.viewport;
            this.bindStaticUi();
            this.renderAll();
            void this.plant.refresh();
            if (!Number(this.workspace.workspace.viewportState.zoom))
                requestAnimationFrame(() => this.host.fit());
            const wanted = new URLSearchParams(window.location.search).get('select'); // ?select=component:J1 (a host's link)
            if (wanted)
                requestAnimationFrame(() => this.selectFromLink(wanted));
            await this.loadCabling();
            this.exports = await this.api.get('/api/exports');
            this.log('success', `Opened ${this.workspace.meta.name} from ${this.workspace.path}`);
            this.setStatus('Ready. All project data is stored locally.', 'success');
            document.title = `${this.workspace.meta.name} — ${APPLICATION_NAME}`;
        }
        catch (error) {
            this.renderFatal(errorMessage(error));
        }
    }
    resolveTheme(value) {
        // a host that frames the studio (the embeddyn Lab) gives its own theme: it wins over the saved one
        const given = new URLSearchParams(window.location.search).get('theme');
        if (given === 'dark' || given === 'light')
            return given;
        const local = readLocalSetting('theme');
        if (local === 'dark' || local === 'light')
            return local;
        if (value === 'dark' || value === 'light')
            return value;
        return matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
    }
    applyTheme() {
        byId('app').dataset.theme = this.theme;
        writeLocalSetting('theme', this.theme);
        this.host?.setTheme(this.theme === 'dark');
    }
    applyPanelSettings() {
        const left = Number(this.bootstrap.settings.leftPanelWidth || readLocalSetting('left-width'));
        const right = Number(this.bootstrap.settings.rightPanelWidth || readLocalSetting('right-width'));
        const bottom = Number(this.bootstrap.settings.bottomPanelHeight || readLocalSetting('bottom-height'));
        if (Number.isFinite(left) && left >= 180)
            document.documentElement.style.setProperty('--left-width', `${left}px`);
        if (Number.isFinite(right) && right >= 230)
            document.documentElement.style.setProperty('--right-width', `${right}px`);
        if (Number.isFinite(bottom) && bottom >= 90)
            document.documentElement.style.setProperty('--bottom-height', `${bottom}px`);
    }
    bindStaticUi() {
        const spatialHost = byId('spatial-host');
        // Moves and releases must reach the page: the 3D views' camera listens for them there. The drawing below ignores all input meanwhile.
        for (const host of [byId('bench-host'), spatialHost])
            for (const eventName of ['wheel', 'dblclick'])
                host.addEventListener(eventName, (event) => event.stopPropagation());
        spatialHost.addEventListener('contextmenu', (event) => {
            event.preventDefault();
            event.stopPropagation();
            // Right-click cancels an in-flight 3D handle drag.
            if (this.spatialEditor?.transformDragging) {
                this.spatialEditor.cancelHandleDrag();
                this.setStatus('Cancelled 3D point move.');
            }
        });
        byId('new-project').addEventListener('click', () => void this.newProjectDialog());
        byId('open-project').addEventListener('click', () => void this.openProjectDialog());
        byId('checkpoint-project').addEventListener('click', () => void this.checkpoint());
        byId('undo').addEventListener('click', () => this.host.undo());
        byId('redo').addEventListener('click', () => this.host.redo());
        byId('add-component').addEventListener('click', () => this.activateLibraryPlacement());
        byId('empty-add-component').addEventListener('click', () => this.activateLibraryPlacement());
        byId('component-creator').addEventListener('click', () => void this.componentCreatorDialog());
        byId('add-label').addEventListener('click', () => this.setTool('label'));
        byId('cable-creator').addEventListener('click', () => void this.cableCreatorDialog());
        byId('auto-route').addEventListener('click', () => this.host.autoRouteSelection());
        byId('rotate-selection').addEventListener('click', () => this.host.rotateSelection());
        byId('generate-assembly').addEventListener('click', () => void this.generateAssemblyDialog());
        byId('zoom-out').addEventListener('click', () => this.host.zoomAtCenter(1 / 1.2));
        byId('zoom-in').addEventListener('click', () => this.host.zoomAtCenter(1.2));
        byId('zoom-readout').addEventListener('click', () => this.host.resetZoom());
        byId('fit-view').addEventListener('click', () => this.benchMode ? this.benchView?.fit() : this.spatialMode ? this.spatialEditor?.fit() : this.host.fit());
        byId('toggle-theme').addEventListener('click', () => void this.toggleTheme());
        window.addEventListener('message', (event) => {
            const data = event.data;
            if (event.source === window.parent && data?.type === 'embeddyn:theme' && (data.theme === 'dark' || data.theme === 'light')) {
                this.theme = data.theme;
                this.applyTheme();
            }
            const select = event.data;
            if (event.source === window.parent && select?.type === 'embeddyn:select' && typeof select.select === 'string')
                this.selectFromLink(select.select);
        });
        byId('toggle-grid').addEventListener('click', () => {
            const value = this.host.toggleGrid();
            byId('toggle-grid').classList.toggle('active', value);
        });
        byId('toggle-snap').addEventListener('click', () => {
            const value = this.host.toggleSnap();
            byId('toggle-snap').classList.toggle('active', value);
        });
        byId('toggle-harness').addEventListener('click', () => {
            this.host.setHarnessView(!this.host.harnessView);
            byId('toggle-harness').classList.toggle('active', this.host.harnessView);
        });
        byId('toggle-bottom').addEventListener('click', () => this.setBottomOpen(!this.bottomOpen));
        byId('close-bottom').addEventListener('click', () => this.setBottomOpen(false));
        byId('tool-route').addEventListener('click', () => this.host.autoRouteSelection());
        byId('tool-delete').addEventListener('click', () => this.host.deleteSelection(true));
        byId('tool-rail').addEventListener('click', (event) => {
            const button = event.target.closest('[data-tool]');
            if (button)
                this.setTool(button.dataset.tool);
        });
        document.querySelectorAll('[data-left-tab]').forEach((button) => button.addEventListener('click', () => {
            this.activeLeftTab = button.dataset.leftTab || 'explorer';
            this.updateTabButtons('[data-left-tab]', this.activeLeftTab, 'leftTab');
            this.renderLeftPanel();
        }));
        document.querySelectorAll('[data-right-tab]').forEach((button) => button.addEventListener('click', () => {
            this.activeRightTab = button.dataset.rightTab || 'properties';
            this.updateTabButtons('[data-right-tab]', this.activeRightTab, 'rightTab');
            this.renderInspector();
        }));
        document.querySelectorAll('[data-bottom-tab]').forEach((button) => button.addEventListener('click', () => {
            this.activeBottomTab = button.dataset.bottomTab || 'problems';
            this.updateTabButtons('[data-bottom-tab]', this.activeBottomTab, 'bottomTab');
            this.setBottomOpen(true);
            void this.renderBottomPanel();
        }));
        byId('model-tabs').addEventListener('click', (event) => {
            const button = event.target.closest('[data-model-id]');
            if (button)
                void this.switchModel(button.dataset.modelId);
        });
        byId('surface-nav').addEventListener('click', (event) => {
            const button = event.target.closest('[data-surface]');
            if (button)
                void this.openAuthoringSurface(button.dataset.surface);
        });
        byId('view-tabs').addEventListener('click', (event) => {
            const spatial = event.target.closest('[data-spatial-view]');
            if (spatial) {
                void (spatial.dataset.spatialView === 'bench' ? this.openBench() : this.openSpatialView());
                return;
            }
            const button = event.target.closest('[data-page-id]');
            if (button)
                void this.switchView(button.dataset.modelId, button.dataset.pageId, button.dataset.viewKind);
            if (event.target.closest('[data-sheet-add]'))
                void this.plant.newSheet();
        });
        byId('view-tabs').addEventListener('wheel', (event) => { byId('view-tabs').scrollLeft += event.deltaY || event.deltaX; event.preventDefault(); }, { passive: false });
        byId('view-tabs').addEventListener('contextmenu', (event) => {
            const id = event.target.closest('[data-page-id]')?.dataset.pageId;
            const page = this.workspace.pages.find((item) => item.id === id);
            if (!page)
                return;
            event.preventDefault();
            this.showContextMenu(event.clientX, event.clientY, this.plant.tabMenu(page));
        });
        byId('left-content').addEventListener('click', (event) => this.handleLeftPanelClick(event));
        byId('left-content').addEventListener('input', (event) => {
            const input = event.target;
            if (input.id === 'library-search') {
                this.libraryQuery = input.value;
                this.renderLibraryResults();
            }
        });
        byId('left-content').addEventListener('change', (event) => {
            const select = event.target;
            if (select.id === 'library-file') {
                const input = event.target, file = input.files?.[0];
                input.value = '';
                if (file)
                    void this.readDocument(file);
                return;
            }
            if (select.id === 'library-kind')
                this.libraryKind = select.value;
            else if (select.id === 'library-family')
                this.libraryFamily = select.value;
            else
                return;
            this.renderLibraryResults();
        });
        watchPictures(byId('left-content'));
        watchPictures(byId('right-content'));
        byId('right-content').addEventListener('click', (event) => { const part = event.target.closest('[data-open-part]'); if (part)
            void this.openPart(part.dataset.openPart); });
        byId('right-content').addEventListener('change', (event) => this.handleInspectorChange(event));
        byId('right-content').addEventListener('click', (event) => {
            const go = event.target.closest('[data-plant-go]')?.dataset.plantGo;
            const target = go === undefined ? undefined : this.plant.partners(this.host.engine.selection.primary?.id || '')[Number(go)];
            if (target)
                void this.plant.goTo(target);
        });
        byId('right-content').addEventListener('click', (event) => void this.handleInspectorClick(event));
        byId('bottom-content').addEventListener('click', (event) => void this.handleBottomClick(event));
        byId('bottom-content').addEventListener('change', (event) => this.handleBottomChange(event));
        byId('bottom-content').addEventListener('keydown', (event) => this.handleBottomKey(event));
        byId('main-menu').addEventListener('click', (event) => {
            const trigger = event.target.closest('[data-menu]');
            if (trigger)
                this.toggleMenu(trigger.dataset.menu, trigger);
        });
        document.addEventListener('pointerdown', (event) => {
            if (!event.target.closest('.menu-popup, .menu-trigger'))
                this.closeMenus();
            if (!event.target.closest('.context-menu'))
                this.closeContextMenu();
        }, true); // before the canvas gets the press: that may open a new menu
        document.addEventListener('keydown', (event) => this.handleGlobalKeyDown(event), true);
        window.addEventListener('blur', () => this.closeContextMenu());
        byId('left-content').addEventListener('contextmenu', (event) => {
            const row = event.target.closest('[data-tree-kind]');
            const id = row?.dataset.treeId;
            if (!row || !id || this.spatialMode)
                return;
            event.preventDefault();
            const kind = row.dataset.treeKind;
            if (!this.host.engine.selection.items.some((item) => item.kind === kind && item.id === id))
                this.host.select([{ kind, id }]);
            this.showContextMenu(event.clientX, event.clientY, this.selectionMenu());
        });
        window.addEventListener('beforeunload', (event) => {
            if (this.saveRevision !== this.savedRevision)
                event.preventDefault();
        });
        document.querySelectorAll('[data-splitter]').forEach((splitter) => {
            splitter.addEventListener('pointerdown', (event) => this.beginSplitDrag(event, splitter.dataset.splitter));
        });
        window.addEventListener('pointermove', (event) => this.continueSplitDrag(event));
        window.addEventListener('pointerup', () => this.endSplitDrag());
    }
    updateTabButtons(selector, active, datasetKey) {
        document.querySelectorAll(selector).forEach((button) => {
            const value = button.dataset[datasetKey];
            button.classList.toggle('active', value === active);
        });
    }
    onDocumentChanged(document, reason) {
        this.workspace.editor.document = document;
        this.lastSaveReason = reason;
        if (this.benchMode)
            this.feedBench();
        else if (this.spatialMode)
            this.feedSpatialHarnessData();
        if (!reason.startsWith('preview:') && !reason.startsWith('cancel:')) {
            this.saveRevision += 1;
            this.setSaveIndicator('dirty');
            this.queueSave();
            this.renderExplorer();
            this.renderInspector();
            void this.renderBottomPanel();
            this.updateCommandStates();
            // The 3-D view is offered once the model has a wire: redraw the tab row when that changes.
            if (Boolean(document.wireOrder.length) !== Boolean(byId('view-tabs').querySelector('[data-spatial-view]')))
                this.renderViewTabs();
        }
        this.updateDocumentStatus();
    }
    onSelectionChanged(selection) {
        byId('selection-status').textContent = selectionDescription(selection);
        this.renderExplorer();
        this.renderInspector();
        if (this.activeBottomTab === 'cabling')
            void this.renderBottomPanel();
        this.updateCommandStates();
    }
    onValidationChanged() {
        const count = this.host.engine.validationIssues.length;
        const badge = byId('problem-count');
        badge.textContent = String(count);
        badge.classList.toggle('error', this.host.engine.validationIssues.some((issue) => issue.severity === 'error'));
        byId('route-status').textContent = count ? `${count} issue${count === 1 ? '' : 's'}` : 'Router ready';
        if (this.activeBottomTab === 'problems')
            void this.renderBottomPanel();
    }
    onViewportChanged(viewport) {
        this.currentViewport = { pan: { ...viewport.pan }, zoom: viewport.zoom, width: viewport.width, height: viewport.height };
        byId('zoom-readout').textContent = `${Math.round(viewport.zoom * 100)}%`;
    }
    renderAll() {
        this.renderSurfaceNavigation();
        this.renderModelTabs();
        this.renderViewTabs();
        this.renderBreadcrumb();
        this.renderLeftPanel();
        this.renderInspector();
        void this.renderBottomPanel();
        this.updateDocumentStatus();
        this.updateCommandStates();
        byId('toggle-grid').classList.toggle('active', this.workspace.editor.document.settings.grid.visible);
        byId('toggle-snap').classList.toggle('active', this.workspace.editor.document.settings.grid.snap);
        this.setBottomOpen(this.bottomOpen);
    }
    renderModelTabs() {
        const root = byId('model-tabs');
        root.innerHTML = this.workspace.models.map((model) => `
      <button class="model-tab${model.id === this.workspace.workspace.activeModelId ? ' active' : ''}" data-model-id="${escapeAttribute(model.id)}" title="${escapeAttribute(model.description || model.name)}">
        <span class="model-tab-kind">${escapeHtml(model.kind === 'assembly' ? 'ASM' : 'PLAN')}</span>
        <span class="model-tab-name">${escapeHtml(model.name)}</span>
      </button>`).join('');
    }
    renderSurfaceNavigation() {
        const model = this.workspace.models.find((value) => value.id === this.workspace.workspace.activeModelId);
        const active = model?.kind === 'assembly' ? 'assembly' : 'project';
        document.querySelectorAll('[data-surface]').forEach((button) => {
            const selected = button.dataset.surface === active;
            button.classList.toggle('active', selected);
            if (selected)
                button.setAttribute('aria-current', 'page');
            else
                button.removeAttribute('aria-current');
        });
    }
    async openAuthoringSurface(surface) {
        if (surface === 'component') {
            await this.componentCreatorDialog();
            return;
        }
        if (surface === 'cable') {
            await this.cableCreatorDialog();
            return;
        }
        const modelKind = surface === 'project' ? 'plan' : surface;
        const model = this.workspace.models.find((value) => value.kind === modelKind);
        if (model) {
            await this.switchModel(model.id);
            return;
        }
        if (surface === 'assembly') {
            const plan = this.workspace.models.find((value) => value.kind === 'plan');
            if (plan && plan.id !== this.workspace.workspace.activeModelId)
                await this.switchModel(plan.id);
            await this.generateAssemblyDialog();
        }
    }
    renderViewTabs() {
        const root = byId('view-tabs');
        const pages = this.workspace.pages.filter((page) => page.modelId === this.workspace.workspace.activeModelId);
        const model = this.workspace.models.find((value) => value.id === this.workspace.workspace.activeModelId);
        root.innerHTML = pages.map((page) => `
      <button class="view-tab${!this.spatialMode && page.id === this.workspace.workspace.activePageId && page.viewKind === this.workspace.workspace.activeViewKind ? ' active' : ''}"
        data-model-id="${escapeAttribute(page.modelId)}" data-page-id="${escapeAttribute(page.id)}" data-view-kind="${escapeAttribute(page.viewKind)}">
        <span class="view-tab-icon" aria-hidden="true">${page.viewKind === 'schematic' ? '⌁' : '⌑'}</span>${escapeHtml(this.plant.tabName(page, page.viewKind === 'schematic' ? 'Schematic' : 'Layout'))}
        ${pages.length > 2 ? '' : `<span class="view-tab-purpose">${page.viewKind === 'schematic' ? 'pin-level' : model?.kind === 'assembly' ? 'drawing' : 'topology'}</span>`}
      </button>`).join('') + (model?.kind === 'plan' ? '<button class="view-tab view-tab-add" data-sheet-add title="New sheet" aria-label="New sheet">＋</button>' : '') + (model && this.host.engine.document.wireOrder.length ? `<button class="view-tab${this.spatialMode && !this.benchMode ? ' active' : ''}" data-spatial-view="true"><span class="view-tab-icon" aria-hidden="true">3D</span>Product fit<span class="view-tab-purpose">spatial harness</span></button><button class="view-tab${this.benchMode ? ' active' : ''}" data-spatial-view="bench" title="Lay the cables at their real length between real panels, boards and models"><span class="view-tab-icon" aria-hidden="true">3D</span>Bench<span class="view-tab-purpose">panels and cable lengths</span></button>` : '');
        const open = root.querySelector('.view-tab.active');
        if (open)
            root.scrollLeft = Math.max(0, open.offsetLeft - root.offsetLeft - (root.clientWidth - open.offsetWidth) / 2);
    }
    /** The lists over all sheets were read again. */
    plantChanged() {
        if (this.activeBottomTab === 'lists' && this.bottomOpen)
            this.plant.render(byId('bottom-content'));
        const primary = this.host.engine.selection.primary;
        const typing = byId('right-content').contains(document.activeElement);
        if (primary?.kind === 'component' && this.activeRightTab === 'properties' && !typing)
            this.renderInspector();
    }
    renderBreadcrumb() {
        const model = this.workspace.models.find((value) => value.id === this.workspace.workspace.activeModelId);
        const page = this.workspace.pages.find((value) => value.id === this.workspace.workspace.activePageId);
        const surface = model?.kind === 'assembly' ? 'Assembly Builder' : 'Project Builder';
        byId('breadcrumb').innerHTML = `<strong>${surface}</strong> · ${escapeHtml(this.workspace.meta.name)} / ${escapeHtml(model?.name || 'Model')} / ${escapeHtml(this.benchMode ? '3D bench' : this.spatialMode ? 'Product fit 3D' : page?.name || this.workspace.workspace.activeViewKind)}`;
    }
    renderLeftPanel() {
        if (this.activeLeftTab === 'explorer')
            this.renderExplorer();
        else if (this.activeLeftTab === 'library')
            this.renderLibrary();
        else
            this.renderBom();
    }
    renderExplorer() {
        if (this.activeLeftTab !== 'explorer')
            return;
        const document = this.host?.engine.document || this.workspace.editor.document;
        const selection = this.host?.engine.selection || { items: [] };
        const selectedKey = new Set(selection.items.map((item) => `${item.kind}:${item.id}:${item.subId ?? ''}`));
        const modelRows = this.workspace.models.map((model) => `
      <div class="tree-row${model.id === this.workspace.workspace.activeModelId ? ' selected' : ''}" data-tree-model="${escapeAttribute(model.id)}">
        <span class="tree-indent"></span><span class="tree-icon">${model.kind === 'assembly' ? '◇' : '◆'}</span><span class="tree-label">${escapeHtml(model.name)}</span><span class="tree-meta">${escapeHtml(model.kind)}</span>
      </div>`).join('');
        const componentRows = document.componentOrder.map((id) => {
            const component = document.components[id];
            return `<div class="tree-row${selectedKey.has(`component:${id}:`) ? ' selected' : ''}" data-tree-kind="component" data-tree-id="${escapeAttribute(id)}">
        <span class="tree-indent"></span><span class="tree-icon">▣</span><span class="tree-label">${escapeHtml(component.designator)} · ${escapeHtml(component.labels.subtitle || component.kind)}</span><span class="tree-meta">${component.ports.length}P</span>
      </div>`;
        }).join('');
        const wireRows = document.wireOrder.map((id) => {
            const wire = document.wires[id];
            return `<div class="tree-row${selectedKey.has(`wire:${id}:`) ? ' selected' : ''}" data-tree-kind="wire" data-tree-id="${escapeAttribute(id)}">
        <span class="tree-indent"></span><span class="wire-swatch" style="background:${escapeAttribute(primaryPatternColor(wire.style.pattern))}"></span><span class="tree-label">${escapeHtml(wire.label || wire.signal || id)}</span><span class="tree-meta">${formatNumber(wire.route?.length || 0)} lu</span>
      </div>`;
        }).join('');
        const labelRows = document.labelOrder.map((id) => {
            const label = document.labels[id];
            return `<div class="tree-row${selectedKey.has(`label:${id}:`) ? ' selected' : ''}" data-tree-kind="label" data-tree-id="${escapeAttribute(id)}">
        <span class="tree-indent"></span><span class="tree-icon">T</span><span class="tree-label">${escapeHtml(label.text)}</span><span class="tree-meta">${escapeHtml(label.mode)}</span>
      </div>`;
        }).join('');
        byId('left-content').innerHTML = `
      <section class="panel-section"><div class="panel-section-header">Models <span class="count">${this.workspace.models.length}</span></div><div class="tree">${modelRows}</div></section>
      <section class="panel-section"><div class="panel-section-header">Components <span class="count">${document.componentOrder.length}</span></div><div class="tree">${componentRows || '<div class="panel-empty">No components.</div>'}</div></section>
      <section class="panel-section"><div class="panel-section-header">Conductors <span class="count">${document.wireOrder.length}</span></div><div class="tree">${wireRows || '<div class="panel-empty">No wires.</div>'}</div></section>
      <section class="panel-section"><div class="panel-section-header">Annotations <span class="count">${document.labelOrder.length}</span></div><div class="tree">${labelRows || '<div class="panel-empty">No labels.</div>'}</div></section>`;
    }
    renderLibrary() {
        if (this.activeLeftTab !== 'library')
            return;
        const families = [...new Set(this.components.map((item) => item.component.labels.subtitle || '').filter(Boolean))].sort((a, b) => a.localeCompare(b));
        const kinds = [['all', 'Everything'], ['connector', 'Connectors'], ['cable', 'Cables'], ['small', 'Contacts, ferrules, wires'], ['mine', 'My own parts']];
        byId('left-content').innerHTML = `
      <div class="search-box"><input id="library-search" class="search-input" type="search" placeholder="Part number, family, pins, cores…" value="${escapeAttribute(this.libraryQuery)}" />
        <div class="library-filter"><select id="library-kind" class="form-control" aria-label="Kind">${kinds.map(([id, label]) => `<option value="${id}"${id === this.libraryKind ? ' selected' : ''}>${label}</option>`).join('')}</select>
        <select id="library-family" class="form-control" aria-label="Family"><option value="">All families</option>${families.map((name) => `<option${name === this.libraryFamily ? ' selected' : ''}>${escapeHtml(name)}</option>`).join('')}</select></div>
        <div class="library-filter"><button type="button" class="primary-button" data-library-read title="A connector's or cable's PDF: its part numbers, sizes and ratings are read for you to check">Read a data sheet…</button>
        <button type="button" class="secondary-button" data-library-new title="Type a connector or a cable in by hand">New part…</button></div></div>
      <input id="library-file" type="file" accept=".pdf,application/pdf" aria-label="Data sheet to read" hidden />
      <div id="library-results"></div>`;
        this.renderLibraryResults();
        if (!this.smallParts) {
            this.smallParts = [];
            void this.api.get('/api/parts?kind=contact,terminal,wire&limit=2000').then((parts) => { this.smallParts = parts; this.renderLibraryResults(); }).catch(() => { this.smallParts = null; });
        }
    }
    renderLibraryResults() {
        const root = queryOptional('#library-results', byId('left-content'));
        if (!root)
            return;
        const words = this.libraryQuery.trim().toLowerCase().split(/\s+/).filter(Boolean), kind = this.libraryKind, family = this.libraryFamily;
        const has = (text, ...exact) => { const low = text.toLowerCase(); return words.every((word) => (/^\d+$/.test(word) ? exact.map(String).includes(word) || low.includes(word) : low.includes(word))); };
        const own = (tags) => !tags.includes('catalogue');
        const components = !['all', 'connector', 'mine'].includes(kind) ? [] : this.components.filter((item) => (kind !== 'mine' || own(item.tags)) && (kind !== 'connector' || item.category === 'connector') && (!family || item.component.labels.subtitle === family)
            && has(`${item.name} ${item.category} ${item.manufacturer} ${item.partNumber} ${item.tags.join(' ')} ${item.component.labels.description || ''}`, item.component.ports.length));
        const cables = family || !['all', 'cable', 'mine'].includes(kind) ? [] : this.cables.filter((item) => (kind !== 'mine' || own(item.tags)) && has(`${item.name} ${item.manufacturer} ${item.partNumber} ${item.tags.join(' ')}`, item.definition.cores.length));
        const small = !['all', 'small', 'mine'].includes(kind) ? [] : (this.smallParts || []).filter((part) => (kind !== 'mine' || part.source !== 'routecore-catalogue') && (!family || part.specs.family === family) && has(`${part.name} ${part.mpn} ${part.manufacturer} ${part.description} ${part.specs.family || ''} ${part.kind}`));
        const info = (part) => (part ? `<button type="button" class="library-info" data-open-part="${escapeAttribute(part)}" title="Pictures, both halves, sizes and the 3D model">Details</button>` : '');
        const section = (title, count, cards) => (count ? `<section class="panel-section"><div class="panel-section-header">${title} <span class="count">${count}</span></div><div class="library-grid">${cards.join('')}</div></section>` : '');
        const html = section('Components', components.length, components.map((item) => `
          <article class="library-card pictured${this.pendingPlacementId === item.id ? ' selected-card' : ''}" data-library-component="${escapeAttribute(item.id)}" tabindex="0" title="Click, then click the canvas to place it">
            ${partPicture(item.category === 'connector' ? item.partNumber : '')}
            <div><div class="library-card-title"><span>${escapeHtml(item.partNumber || item.name)}</span></div>
            <div class="library-card-meta">${escapeHtml([item.manufacturer || 'Local', item.component.labels.subtitle, `${item.component.ports.length} pins`].filter(Boolean).join(' · '))}</div>
            <div class="library-card-meta">${escapeHtml(item.component.labels.description || item.name)}</div></div>${item.category === 'connector' ? info(item.partNumber) : ''}
          </article>`))
            + section('Cables', cables.length, cables.map((item) => `
          <article class="library-card pictured" data-library-cable="${escapeAttribute(item.id)}" tabindex="0">
            ${partPicture(item.partNumber)}
            <div><div class="library-card-title"><span>${escapeHtml(item.name)}</span></div>
            <div class="library-card-meta">${escapeHtml(item.manufacturer || 'Local')} · ${escapeHtml(item.definition.kind)} · ${item.definition.cores.length} core${item.definition.cores.length === 1 ? '' : 's'}</div>
            <div class="core-swatches">${item.definition.cores.slice(0, 16).map((core) => `<span title="${escapeAttribute(core.label)}" style="background:${escapeAttribute(core.color)}"></span>`).join('')}</div></div>${info(item.partNumber)}
          </article>`))
            + section('Contacts, ferrules, wires', small.length, small.map((part) => `
          <article class="library-card pictured" data-open-part="${escapeAttribute(part.id)}" tabindex="0">
            ${partPicture(part.id)}
            <div><div class="library-card-title"><span>${escapeHtml(part.mpn)}</span></div>
            <div class="library-card-meta">${escapeHtml([part.manufacturer, part.kind, part.specs.family].filter(Boolean).join(' · '))}</div>
            <div class="library-card-meta">${escapeHtml(part.description)}</div></div>
          </article>`));
        root.innerHTML = html || `<div class="panel-empty">Nothing in the library matches${kind === 'mine' ? ' yet: read a data sheet or add a part of your own' : ''}.</div>`;
    }
    /** A part of the store: its pictures, both halves, contacts, sizes and 3D model. */
    async openPart(idOrMpn) {
        let part;
        try {
            part = await this.api.get(`/api/parts/${encodeURIComponent(idOrMpn)}`);
        }
        catch {
            this.setStatus(`${idOrMpn} is not in the parts store, so there is nothing more to show.`, 'warning');
            return;
        }
        const component = this.components.find((item) => item.partNumber === part.mpn && item.category === 'connector');
        let next = '';
        await this.modal.open({
            title: [part.manufacturer, part.mpn].filter(Boolean).join(' '), subtitle: part.name === part.mpn ? String(part.specs.family || '') : part.name, size: 'large', hideFooter: true,
            body: partDialog(part, { place: Boolean(component) && !this.spatialMode, bench: Boolean(this.benchMode && this.benchView) }),
            onMount: ({ root, close }) => {
                wireDialog(root, part);
                root.addEventListener('click', (event) => {
                    const target = event.target, other = target.closest('[data-open-part]'), action = target.closest('[data-part-do]')?.dataset.partDo;
                    if (other) {
                        next = other.dataset.openPart;
                        close();
                    }
                    else if (action === 'place' && component) {
                        close();
                        this.startPlacing(component.id);
                    }
                    else if (action === 'bench') {
                        close();
                        void this.benchPart(part);
                    }
                    else if (action === 'delete') {
                        close();
                        void this.deletePart(part);
                    }
                });
            },
        });
        if (next)
            await this.openPart(next);
    }
    startPlacing(id) {
        this.pendingPlacementId = id;
        this.setTool('component');
        this.renderLibraryResults();
        this.setStatus(`Click the canvas to place ${this.components.find((value) => value.id === id)?.name || 'the component'}.`);
    }
    async benchPart(part) {
        try {
            const answer = await fetch(modelUrl(part));
            if (!answer.ok)
                throw new Error(`${part.mpn} has no 3D model.`);
            await this.benchView?.addModel(await answer.arrayBuffer(), `${part.mpn.replace(/[\\/:*?"<>|]+/g, '-')}.glb`);
            this.setStatus(`${part.mpn} stands on the bench.`, 'success');
        }
        catch (error) {
            this.setStatus(errorMessage(error), 'error');
        }
    }
    async deletePart(part) {
        const sure = await this.modal.open({ title: `Delete ${part.mpn}?`, body: '<p>The part leaves your library. Drawings that use it keep what they have.</p>', size: 'small', confirmLabel: 'Delete', destructive: true, onConfirm: () => true });
        if (!sure)
            return;
        try {
            const library = await this.api.delete(`/api/parts/${encodeURIComponent(part.id)}`);
            this.takeLibrary(library.library);
            this.setStatus(`${part.mpn} was deleted from the library.`, 'success');
        }
        catch (error) {
            this.setStatus(errorMessage(error), 'error');
        }
    }
    readDataSheet() { query('#library-file', byId('left-content')).click(); }
    /** Reads a connector's or cable's data sheet and shows what was found, to check and add. */
    async readDocument(file) {
        this.setStatus(`Reading ${file.name}…`);
        try {
            const answer = await fetch(`/api/parts/read?name=${encodeURIComponent(file.name)}`, { method: 'POST', headers: { 'Content-Type': 'application/pdf' }, body: file });
            const proposal = await answer.json();
            if (!answer.ok)
                throw new Error((typeof proposal.error === 'string' ? proposal.error : proposal.error?.message) || 'The document could not be read.');
            if (proposal.kind === 'cable' && !proposal.cables.length)
                proposal.cables = emptyProposal('cable').cables;
            if (proposal.kind === 'connector' && !proposal.groups.length)
                proposal.groups = emptyProposal('connector').groups;
            this.setStatus(`${file.name}: check what was read.`);
            await this.addParts(proposal, file.name);
        }
        catch (error) {
            this.setStatus(errorMessage(error), 'error');
            toast('The data sheet was not read', errorMessage(error), 'error');
        }
    }
    async newPart() {
        const kind = await this.modal.open({ title: 'New part', size: 'small', hideFooter: true, body: '<p>What do you want to add?</p><div class="button-row"><button type="button" class="primary-button" data-new="connector">A connector</button><button type="button" class="primary-button" data-new="cable">A cable</button></div>',
            onMount: ({ body, close }) => body.addEventListener('click', (event) => { const one = event.target.closest('[data-new]'); if (one)
                close(one.dataset.new); }) });
        if (kind)
            await this.addParts(emptyProposal(kind), '');
    }
    async addParts(proposal, name) {
        const saved = await importDialog(this.modal, proposal, name, (parts) => this.api.post('/api/parts/library', { parts }));
        if (!saved)
            return;
        this.libraryKind = 'mine';
        this.libraryFamily = '';
        this.libraryQuery = '';
        this.takeLibrary(saved.library);
        this.setStatus(`${saved.parts.length} part${saved.parts.length === 1 ? ' is' : 's are'} in the library.`, 'success');
    }
    /** The library changed on the server. */
    takeLibrary(library) {
        this.components = library.components;
        this.cables = library.cables;
        this.smallParts = null;
        this.halves.forget();
        this.renderLibrary();
        if (this.benchMode)
            this.feedBench();
    }
    renderBom() {
        if (this.activeLeftTab !== 'bom')
            return;
        const rows = this.workspace.bom.map((item) => `
      <tr data-bom-id="${escapeAttribute(item.id)}"><td>${escapeHtml(item.entityKind)}</td><td class="mono">${escapeHtml(item.entityId)}</td><td>${escapeHtml(item.partNumber || '—')}</td><td>${formatNumber(item.quantity, 2)} ${escapeHtml(item.unit)}</td></tr>`).join('');
        byId('left-content').innerHTML = `
      <div class="panel-toolbar"><button class="primary-button" data-bom-add>Add for selection</button><button class="secondary-button" data-bom-export>Export CSV</button></div>
      <table class="data-table"><thead><tr><th>Type</th><th>Entity</th><th>Part</th><th>Qty</th></tr></thead><tbody>${rows || '<tr><td colspan="4" class="panel-empty">No BOM assignments yet.</td></tr>'}</tbody></table>`;
    }
    renderInspector() {
        const root = byId('right-content');
        if (this.benchMode)
            return; // the bench keeps this panel itself
        if (this.spatialMode) {
            this.renderSpatialInspector(root);
            return;
        }
        if (this.activeRightTab === 'drawing') {
            this.renderDrawingInspector(root);
            return;
        }
        const primary = this.host?.engine.selection.primary;
        if (!primary) {
            this.renderDocumentInspector(root);
            return;
        }
        if (primary.kind === 'component')
            this.renderComponentInspector(root, this.host.engine.document.components[primary.id]);
        else if (primary.kind === 'wire')
            this.renderWireInspector(root, this.host.engine.document.wires[primary.id]);
        else if (primary.kind === 'label')
            this.renderLabelInspector(root, this.host.engine.document.labels[primary.id]);
        else if (primary.kind === 'port' && typeof primary.subId === 'string') {
            const component = this.host.engine.document.components[primary.id];
            this.renderPortInspector(root, component, component?.ports.find((port) => port.id === primary.subId));
        }
        else
            root.innerHTML = '<div class="inspector-empty">The selected handle has no editable properties.</div>';
    }
    renderDrawingInspector(root) {
        const model = this.workspace.models.find((value) => value.id === this.workspace.workspace.activeModelId);
        const isAssemblyLayout = model?.kind === 'assembly' && this.workspace.workspace.activeViewKind === 'layout';
        if (!isAssemblyLayout) {
            root.innerHTML = '<div class="inspector-empty">Manufacturing drawing elements are available on an assembly Layout view. The schematic remains an electrical projection.</div>';
            return;
        }
        const elements = this.workspace.drawingElements || [];
        const labels = { dimension: 'Linked dimension', 'leader-note': 'Leader note', 'title-block': 'Title block', 'bom-table': 'Live BOM', 'wire-schedule': 'Wire schedule', 'cut-list': 'Cut list', 'connection-table': 'Connection table', 'continuity-table': 'Continuity table', 'revision-table': 'Revision table', 'tools-table': 'Tools & fixtures' };
        root.innerHTML = `
      <section class="panel-section"><div class="panel-section-header">Manufacturing drawing</div><div class="panel-section-body">
        <div class="drawing-tool-grid">${Object.entries(labels).map(([kind, label]) => `<button class="secondary-button" data-action="drawing-add" data-drawing-kind="${kind}">${label}</button>`).join('')}</div>
        <div class="callout">Tables are query-backed and refresh from the current BOM and conductor data. Dimensions can remain linked to two selected components.</div>
      </div></section>
      <section class="panel-section"><div class="panel-section-header">Elements <span class="count">${elements.length}</span></div><div class="panel-section-body drawing-element-list">
        ${elements.map((element) => { const kindLabel = labels[element.kind] || (element.content?.title === 'TOOLS & FIXTURES' ? 'Tools & fixtures' : element.kind); return `<div class="drawing-element-row"><span><strong>${escapeHtml(kindLabel)}</strong><small>${formatNumber(element.x)}, ${formatNumber(element.y)} · ${formatNumber(element.width)} × ${formatNumber(element.height)}</small></span>${element.kind === 'revision-table' ? `<button class="secondary-button" data-action="revision-visibility" data-drawing-id="${escapeAttribute(element.id)}" title="Choose which revisions appear in this table">Edit rows…</button>` : ''}<button class="row-delete" data-action="drawing-delete" data-drawing-id="${escapeAttribute(element.id)}" title="Delete drawing element">×</button></div>`; }).join('') || '<div class="panel-empty">No drawing elements.</div>'}
      </div></section>
      <section class="panel-section"><div class="panel-section-header">Plan synchronization</div><div class="panel-section-body"><button class="primary-button" data-action="assembly-sync-review">Review changes before apply</button></div></section>`;
    }
    renderSpatialInspector(root) {
        const state = this.spatialEditor?.state;
        if (!state) {
            root.innerHTML = '<div class="inspector-empty">Opening the 3D harness editor…</div>';
            return;
        }
        const cableId = this.spatialSelection.cableId || state.cableOrder[0] || '';
        const cable = state.cables[cableId];
        const analysis = this.spatialEditor?.analysis(cableId);
        const collisions = this.spatialEditor?.collisionCount(cableId) || 0;
        root.innerHTML = `
      <section class="panel-section"><div class="panel-section-header">Product model</div><div class="panel-section-body form-grid">
        ${fieldRow('Model', `<div class="readout">${escapeHtml(state.productModel?.name || 'Built-in fit-check fixture')}</div>`)}
        <input id="spatial-product-file" type="file" accept=".glb,model/gltf-binary" hidden />
        <div class="button-row start"><button class="primary-button" data-action="spatial-import">Import GLB</button><button class="secondary-button" data-action="spatial-fit">Fit all</button></div>
        <div class="button-row start"><button class="secondary-button${this.spatialEditor?.harnessMode ? ' active' : ''}" data-action="spatial-harness-mode">${this.spatialEditor?.harnessMode ? '◉' : '○'} Harness mode${this.spatialEditor?.harnessMode ? '' : ' (cable sheath + connectors)'}</button></div>
        ${state.productModel ? fieldRow('Source unit in mm', textControl('spatial-source-scale', state.productModel.sourceUnitScaleMm, { type: 'number', min: 0.000001, step: 0.1 })) : ''}
        ${fieldRow('Product opacity', textControl('spatial-opacity', state.productModel?.opacity ?? 0.42, { type: 'number', min: 0.05, max: 1, step: 0.05 }))}
        ${fieldRow('Section plane', selectControl('spatial-section-axis', 'none', ['none', 'x', 'y', 'z']))}
        ${fieldRow('Section offset mm', textControl('spatial-section-offset', 0, { type: 'number', step: 10 }))}
      </div></section>
      <section class="panel-section"><div class="panel-section-header">Cable path <span class="count">${state.cableOrder.length}</span></div><div class="panel-section-body form-grid">
        ${fieldRow('Cable', `<select id="spatial-cable" class="form-control">${state.cableOrder.map((id) => `<option value="${escapeAttribute(id)}"${selected(id, cableId)}>${escapeHtml(state.cables[id]?.label || id)}</option>`).join('')}</select>`)}
        ${cable ? fieldRow('Routing mode', selectControl('spatial-surface-mode', cable.surfaceMode, ['free', 'on-surface', 'inside-product'])) : ''}
        ${cable ? `<div class="inline-fields">${fieldRow('Diameter mm', textControl('spatial-diameter', cable.diameterMm, { type: 'number', min: 0.1, step: 0.1 }))}${fieldRow('Min bend mm', textControl('spatial-bend-radius', cable.minimumBendRadiusMm, { type: 'number', min: 0.1, step: 0.5 }))}</div>` : ''}
        ${analysis ? `<div class="spatial-metrics"><div><strong>${formatNumber(analysis.lengthMm, 1)}</strong><span>length mm</span></div><div class="${analysis.valid ? 'valid' : 'invalid'}"><strong>${analysis.minimumObservedBendRadiusMm == null ? '—' : formatNumber(analysis.minimumObservedBendRadiusMm, 1)}</strong><span>minimum bend</span></div><div class="${analysis.valid ? 'valid' : 'invalid'}"><strong>${analysis.bendViolations.length}</strong><span>bend issues</span></div><div class="${collisions ? 'invalid' : 'valid'}"><strong>${collisions}</strong><span>clashes</span></div></div>` : ''}
        <div class="button-row start"><button class="secondary-button" data-action="spatial-add-point"${cable ? '' : ' disabled'}>Add control point</button><button class="secondary-button" data-action="spatial-delete-point"${this.spatialSelection.pointIndex == null ? ' disabled' : ''}>Delete point</button></div>
        ${fieldRow('Route clearance mm', textControl('spatial-clearance', 0, { type: 'number', min: 0, step: 1 }))}
        <div class="button-row start"><button class="primary-button" data-action="spatial-autoroute"${cable ? '' : ' disabled'}>Auto route cable</button><button class="primary-button" data-action="spatial-autoroute-bundle"${state.cableOrder.length >= 2 ? '' : ' disabled'}>Auto route bundle</button></div>
        <div class="callout${analysis?.valid ? ' success' : ' warning'}">${this.spatialSelection.pointIndex == null ? 'Auto route runs bend-aware A* around the product keep-out volume; bundle route shares trunk segments between cables. Endpoints remain attached.' : `Editing control point ${this.spatialSelection.pointIndex + 1}. Red cable geometry marks a minimum-bend-radius violation.`}</div>
      </div></section>
      <section class="panel-section"><div class="panel-section-header">Documentation viewpoints</div><div class="panel-section-body viewpoint-list">
        ${state.viewpoints.map((viewpoint) => `<button class="secondary-button" data-action="spatial-viewpoint" data-viewpoint-id="${escapeAttribute(viewpoint.id)}">${escapeHtml(viewpoint.name)}</button>`).join('') || '<div class="panel-empty">No saved viewpoints.</div>'}
        <div class="button-row start"><button class="primary-button" data-action="spatial-capture-view">Capture view</button><button class="secondary-button" data-action="spatial-screenshot">PNG snapshot</button></div>
      </div></section>`;
    }
    renderDocumentInspector(root) {
        const document = this.host?.engine.document || this.workspace.editor.document;
        const model = this.workspace.models.find((value) => value.id === this.workspace.workspace.activeModelId);
        if (this.activeRightTab === 'properties') {
            root.innerHTML = `
        <div class="inspector-title"><div class="inspector-title-row"><span class="inspector-entity-icon">◆</span><div class="inspector-name"><strong>${escapeHtml(model?.name || this.workspace.meta.name)}</strong><span>${escapeHtml(model?.kind || 'project model')}</span></div></div></div>
        <section class="panel-section"><div class="panel-section-header">Project</div><div class="panel-section-body form-grid">
          ${fieldRow('Name', textControl('project-name-inline', this.workspace.meta.name))}
          ${fieldRow('Organization', textControl('project-org-inline', this.workspace.meta.organization || ''))}
          ${fieldRow('File', `<div class="readout path-field">${escapeHtml(this.workspace.path)}</div>`, { stacked: true })}
          <div class="button-row"><button class="secondary-button" data-action="project-properties">Project properties</button><button class="secondary-button" data-action="integrity-check">Check database</button></div>
        </div></section>
        ${this.plant.sheetSection()}
        <section class="panel-section"><div class="panel-section-header">Document summary</div><div class="panel-section-body metrics-grid">
          <div><strong>${document.componentOrder.length}</strong><span>Components</span></div><div><strong>${document.wireOrder.length}</strong><span>Wires</span></div><div><strong>${document.labelOrder.length}</strong><span>Labels</span></div><div><strong>${this.host?.engine.validationIssues.length || 0}</strong><span>Issues</span></div>
        </div></section>`;
        }
        else if (this.activeRightTab === 'style') {
            root.innerHTML = `
        <section class="panel-section"><div class="panel-section-header">Canvas appearance</div><div class="panel-section-body form-grid">
          ${fieldRow('Grid visible', `<input id="document-grid-visible" class="form-control" type="checkbox"${checked(document.settings.grid.visible)} />`)}
          ${fieldRow('Grid spacing', textControl('document-grid-spacing', document.settings.grid.spacing, { type: 'number', min: 1, step: 1 }))}
          ${fieldRow('Major every', textControl('document-grid-major', document.settings.grid.majorEvery, { type: 'number', min: 1, step: 1 }))}
          ${fieldRow('Grid opacity', textControl('document-grid-opacity', document.settings.grid.opacity, { type: 'number', min: 0, max: 1, step: 0.05 }))}
          ${fieldRow('Theme', selectControl('document-theme', this.theme, ['dark', 'light']))}
        </div></section>`;
        }
        else {
            const routing = document.settings.defaultRouting;
            root.innerHTML = `
        <section class="panel-section"><div class="panel-section-header">Default routing rules</div><div class="panel-section-body form-grid">
          ${fieldRow('Pattern', selectControl('document-route-pattern', routing.pattern, ROUTE_PATTERNS))}
          ${fieldRow('Clearance', textControl('document-route-clearance', routing.clearance, { type: 'number', min: 0, step: 1 }))}
          ${fieldRow('Lead-in', textControl('document-route-leadin', routing.leadIn, { type: 'number', min: 0, step: 1 }))}
          ${fieldRow('Bend radius', textControl('document-route-radius', routing.requestedRadius, { type: 'number', min: 0, step: 1 }))}
          ${fieldRow('Min. segment', textControl('document-route-min-segment', routing.minimumSegment, { type: 'number', min: 0, step: 1 }))}
          ${fieldRow('Crossings', `<input id="document-route-crossings" class="form-control" type="checkbox"${checked(routing.allowCrossings)} />`)}
          <div class="button-row"><button class="primary-button" data-action="route-all">Route complete view</button></div>
        </div></section>`;
        }
    }
    renderComponentInspector(root, component) {
        if (!component) {
            root.innerHTML = '<div class="inspector-empty">Component no longer exists.</div>';
            return;
        }
        if (this.activeRightTab === 'properties') {
            root.innerHTML = `
        ${this.inspectorHeader('▣', component.designator, `${component.kind} · ${component.ports.length} ports`)}
        <section class="panel-section"><div class="panel-section-header">Identity</div><div class="panel-section-body form-grid">
          ${fieldRow('Designator', textControl('component-designator', component.designator))}
          ${fieldRow('Title', textControl('component-title', component.labels.title))}
          ${fieldRow('Subtitle', textControl('component-subtitle', component.labels.subtitle || ''))}
          ${fieldRow('Manufacturer', textControl('component-manufacturer', component.labels.manufacturer || ''))}
          ${fieldRow('Part number', textControl('component-part-number', component.labels.partNumber || ''))}
          ${fieldRow('Description', `<textarea id="component-description" class="form-textarea">${escapeHtml(component.labels.description || '')}</textarea>`, { stacked: true })}
        </div></section>
        ${this.plant.deviceSection(component)}
        ${this.linksSection(component.metadata)}
        ${component.labels.partNumber ? `<section class="panel-section" id="part-section"><div class="panel-section-header">Part</div><div class="panel-section-body" id="part-body"><div class="hint">Looking up ${escapeHtml(component.labels.partNumber)}…</div></div></section>` : ''}
        <section class="panel-section"><div class="panel-section-header">Transform</div><div class="panel-section-body form-grid">
          <div class="inline-fields">${fieldRow('X', textControl('component-x', component.position.x, { type: 'number', step: 1 }))}${fieldRow('Y', textControl('component-y', component.position.y, { type: 'number', step: 1 }))}</div>
          ${fieldRow('Rotation', selectControl('component-rotation', String(component.rotation), ['0', '90', '180', '270']))}
          ${fieldRow('Locked', `<input id="component-locked" class="form-control" type="checkbox"${checked(component.locked)} />`)}
          ${fieldRow('Hidden', `<input id="component-hidden" class="form-control" type="checkbox"${checked(component.hidden)} />`)}
          <div class="button-row"><button class="secondary-button" data-action="component-rotate">Rotate 90°</button><button class="secondary-button" data-action="component-duplicate">Duplicate</button><button class="danger-button" data-action="component-delete">Delete</button></div>
        </div></section>
        <section class="panel-section"><div class="panel-section-header">Pins <span class="count">${component.ports.length}</span></div><div class="panel-section-body compact-table-wrap">
          <table class="data-table pin-list"><thead><tr><th>Pin</th><th>Function</th><th>Side</th></tr></thead><tbody>${component.ports.map((port) => `<tr data-action="select-port" data-port-id="${escapeAttribute(port.id)}"><td>${escapeHtml(port.label)}</td><td>${escapeHtml(port.function || '—')}</td><td>${escapeHtml(port.side)}</td></tr>`).join('')}</tbody></table>
          <div class="button-row"><button class="secondary-button" data-action="component-add-pin">Add pin</button><button class="secondary-button" data-action="component-edit-definition">Edit pin matrix</button></div>
        </div></section>`;
            if (component.labels.partNumber)
                void this.fillPartSection(component.labels.partNumber);
        }
        else if (this.activeRightTab === 'style') {
            const style = component.style || {};
            root.innerHTML = `
        ${this.inspectorHeader('▣', component.designator, 'Component appearance')}
        <section class="panel-section"><div class="panel-section-header">Body and rows</div><div class="panel-section-body form-grid">
          ${fieldRow('Body fill', textControl('component-body-fill', style.bodyFill || '#ffffff', { type: 'color' }))}
          ${fieldRow('Body stroke', textControl('component-body-stroke', style.bodyStroke || '#4b5563', { type: 'color' }))}
          ${fieldRow('Stroke width', textControl('component-body-stroke-width', style.bodyStrokeWidth ?? 1.5, { type: 'number', min: 0, step: 0.25 }))}
          ${fieldRow('Corner radius', textControl('component-body-radius', style.bodyRadius ?? 4, { type: 'number', min: 0, step: 1 }))}
          ${fieldRow('Header fill', textControl('component-header-fill', style.headerFill || '#f3f4f6', { type: 'color' }))}
          ${fieldRow('Row fill', textControl('component-row-fill', style.rowFill || '#ffffff', { type: 'color' }))}
          ${fieldRow('Alternate row', textControl('component-alt-row-fill', style.alternateRowFill || '#f9fafb', { type: 'color' }))}
          ${fieldRow('Pin dot', textControl('component-pin-fill', style.pinDotFill || '#111827', { type: 'color' }))}
        </div></section>
        <section class="panel-section"><div class="panel-section-header">Manual size</div><div class="panel-section-body form-grid">
          <div class="inline-fields">${fieldRow('Width', textControl('component-width', component.size?.width || component.layout.minimumSize.width, { type: 'number', min: 20 }))}${fieldRow('Height', textControl('component-height', component.size?.height || component.layout.minimumSize.height, { type: 'number', min: 20 }))}</div>
          ${fieldRow('Auto width', `<input id="component-auto-width" class="form-control" type="checkbox"${checked(component.layout.autoWidth)} />`)}
          ${fieldRow('Auto height', `<input id="component-auto-height" class="form-control" type="checkbox"${checked(component.layout.autoHeight)} />`)}
          <div class="button-row"><button class="secondary-button" data-action="component-fit-content">Fit to content</button></div>
        </div></section>`;
        }
        else {
            root.innerHTML = `
        ${this.inspectorHeader('▣', component.designator, 'Dynamic layout rules')}
        <section class="panel-section"><div class="panel-section-header">Geometry rules</div><div class="panel-section-body form-grid">
          ${fieldRow('Header height', textControl('component-header-height', component.layout.headerHeight, { type: 'number', min: 0, step: 1 }))}
          ${fieldRow('Row height', textControl('component-row-height', component.layout.rowHeight, { type: 'number', min: 8, step: 1 }))}
          ${fieldRow('Row gap', textControl('component-row-gap', component.layout.rowGap, { type: 'number', min: 0, step: 1 }))}
          ${fieldRow('Bank gap', textControl('component-bank-gap', component.layout.bankGap, { type: 'number', min: 0, step: 1 }))}
          ${fieldRow('Port lead-in', textControl('component-port-leadin', component.layout.portLeadIn, { type: 'number', min: 0, step: 1 }))}
          ${fieldRow('Obstacle padding', textControl('component-obstacle-padding', component.layout.obstaclePadding, { type: 'number', min: 0, step: 1 }))}
          ${fieldRow('Label gap', textControl('component-label-gap', component.layout.labelGap, { type: 'number', min: 0, step: 1 }))}
        </div></section>
        <section class="panel-section"><div class="panel-section-header">Pin banks <span class="count">${component.pinBanks.length}</span></div><div class="panel-section-body">${component.pinBanks.map((bank) => `
          <div class="bank-rule-card"><strong>${escapeHtml(bank.side)} bank</strong><span>${bank.portIds.length} pins · ${escapeHtml(bank.flow)}</span><label>Collapse empty <input type="checkbox" data-bank-collapse="${escapeAttribute(bank.id)}"${checked(bank.collapseEmpty)} /></label></div>`).join('') || '<div class="panel-empty">No explicit pin banks.</div>'}</div></section>`;
        }
    }
    renderPortInspector(root, component, port) {
        if (!component || !port) {
            root.innerHTML = '<div class="inspector-empty">Port no longer exists.</div>';
            return;
        }
        root.innerHTML = `
      ${this.inspectorHeader('●', `${component.designator}.${port.label}`, `${port.electricalClass} · ${port.side}`)}
      <section class="panel-section"><div class="panel-section-header">Port definition</div><div class="panel-section-body form-grid">
        ${fieldRow('Label', textControl('port-label', port.label))}
        ${fieldRow('Function', textControl('port-function', port.function || ''))}
        ${fieldRow('Detail', textControl('port-detail', port.detail || ''))}
        ${fieldRow('Side', selectControl('port-side', port.side, SIDES))}
        ${fieldRow('Electrical', selectControl('port-electrical', port.electricalClass, ELECTRICAL_CLASSES))}
        ${fieldRow('Max. connections', textControl('port-max-connections', port.connectionPolicy.maximumConnections, { type: 'number', min: 1, step: 1 }))}
        ${fieldRow('Visible', `<input id="port-visible" class="form-control" type="checkbox"${checked(port.visible)} />`)}
        ${fieldRow('Side fraction', textControl('port-side-fraction', port.sideFraction ?? '', { type: 'number', min: 0, max: 1, step: 0.05 }))}
        <div class="inline-fields">${fieldRow('Tangent offset', textControl('port-tangent-offset', port.tangentOffset || 0, { type: 'number', step: 1 }))}${fieldRow('Normal offset', textControl('port-normal-offset', port.normalOffset || 0, { type: 'number', step: 1 }))}</div>
        <div class="button-row"><button class="secondary-button" data-action="port-back">Back to component</button><button class="danger-button" data-action="port-delete">Delete pin</button></div>
      </div></section>`;
    }
    renderWireInspector(root, wire) {
        if (!wire) {
            root.innerHTML = '<div class="inspector-empty">Wire no longer exists.</div>';
            return;
        }
        if (this.activeRightTab === 'properties') {
            root.innerHTML = `
        ${this.inspectorHeader('⌁', wire.label || wire.id, `${wire.kind} · ${wire.route?.status || 'unrouted'}`)}
        <section class="panel-section"><div class="panel-section-header">Identity and endpoints</div><div class="panel-section-body form-grid">
          ${fieldRow('Label', textControl('wire-label', wire.label || ''))}
          ${fieldRow('Signal', textControl('wire-signal', wire.signal || ''))}
          ${fieldRow('Kind', selectControl('wire-kind', wire.kind, WIRE_KINDS))}
          ${fieldRow('Cable tag', textControl('wire-cable-tag', wire.metadata?.cableTag || '', { placeholder: 'e.g. W1' }))}
          ${fieldRow('Core', textControl('wire-cable-core', wire.metadata?.cableCoreLabel || '', { placeholder: 'number or colour' }))}
          ${fieldRow('Source', `<div class="readout">${escapeHtml(endpointLabel(wire, 'source', this.host.engine.document))}</div>`)}
          ${fieldRow('Target', `<div class="readout">${escapeHtml(endpointLabel(wire, 'target', this.host.engine.document))}</div>`)}
          <div class="button-row"><button class="secondary-button" data-action="wire-reconnect-source">Reconnect source…</button><button class="secondary-button" data-action="wire-reconnect-target">Reconnect target…</button></div>
          ${fieldRow('Locked', `<input id="wire-locked" class="form-control" type="checkbox"${checked(wire.locked)} />`)}
          ${fieldRow('Hidden', `<input id="wire-hidden" class="form-control" type="checkbox"${checked(wire.hidden)} />`)}
        </div></section>
        ${this.cablingSection(wire)}
        ${this.wirePartSection(wire.metadata)}
        ${this.linksSection(wire.metadata)}
        <section class="panel-section"><div class="panel-section-header">Route</div><div class="panel-section-body form-grid">
          ${fieldRow('Pattern', selectControl('wire-route-pattern', wire.routing.pattern, ROUTE_PATTERNS))}
          ${fieldRow('Length', `<div class="readout">${formatNumber(wire.route?.length || 0)} logical units</div>`)}
          ${fieldRow('Bends', `<div class="readout">${wire.route?.bends ?? 0}</div>`)}
          ${fieldRow('Crossings', `<div class="readout">${wire.route?.crossings ?? 0}</div>`)}
          <div class="button-row"><button class="primary-button" data-action="wire-route">Route now</button><button class="secondary-button" data-action="wire-label-add">Add route label</button><button class="danger-button" data-action="wire-delete">Delete</button></div>
        </div></section>`;
        }
        else if (this.activeRightTab === 'style') {
            root.innerHTML = `
        ${this.inspectorHeader('⌁', wire.label || wire.id, 'Electrical color and visual pattern')}
        <section class="panel-section"><div class="panel-section-header">Wire paint</div><div class="panel-section-body form-grid">
          ${fieldRow('Pattern', selectControl('wire-color-pattern', wire.style.pattern.kind, ['solid', 'stripe', 'tracer', 'dual', 'shield', 'custom']))}
          ${fieldRow('Primary', textControl('wire-primary-color', primaryPatternColor(wire.style.pattern), { type: 'color' }))}
          ${fieldRow('Secondary', textControl('wire-secondary-color', secondaryPatternColor(wire.style.pattern), { type: 'color' }))}
          ${fieldRow('Width', textControl('wire-width', wire.style.width, { type: 'number', min: 0.5, step: 0.5 }))}
          ${fieldRow('Outline', textControl('wire-outline', wire.style.outlineWidth, { type: 'number', min: 0, step: 0.5 }))}
          ${fieldRow('Opacity', textControl('wire-opacity', wire.style.opacity, { type: 'number', min: 0.05, max: 1, step: 0.05 }))}
          ${fieldRow('Line cap', selectControl('wire-line-cap', wire.style.lineCap, ['round', 'butt', 'square']))}
          <div class="wire-preview"><span style="--wire-primary:${escapeAttribute(primaryPatternColor(wire.style.pattern))};--wire-secondary:${escapeAttribute(secondaryPatternColor(wire.style.pattern))}"></span><small>${escapeHtml(wire.style.pattern.kind)}</small></div>
        </div></section>`;
        }
        else {
            root.innerHTML = `
        ${this.inspectorHeader('⌁', wire.label || wire.id, 'Routing constraints and bend rules')}
        <section class="panel-section"><div class="panel-section-header">Geometry</div><div class="panel-section-body form-grid">
          ${fieldRow('Clearance', textControl('wire-clearance', wire.routing.clearance, { type: 'number', min: 0, step: 1 }))}
          ${fieldRow('Lead-in', textControl('wire-leadin', wire.routing.leadIn, { type: 'number', min: 0, step: 1 }))}
          ${fieldRow('Bend radius', textControl('wire-radius', wire.routing.requestedRadius, { type: 'number', min: 0, step: 1 }))}
          ${fieldRow('Minimum segment', textControl('wire-min-segment', wire.routing.minimumSegment, { type: 'number', min: 0, step: 1 }))}
          ${fieldRow('Routing grid', textControl('wire-routing-grid', wire.routing.grid, { type: 'number', min: 1, step: 1 }))}
          ${fieldRow('Allow crossings', `<input id="wire-allow-crossings" class="form-control" type="checkbox"${checked(wire.routing.allowCrossings)} />`)}
          ${fieldRow('Shared channels', `<input id="wire-shared-channels" class="form-control" type="checkbox"${checked(wire.routing.preferSharedChannels)} />`)}
          ${fieldRow('Constraints', `<div class="readout">${wire.routing.constraints.length}</div>`)}
          <div class="button-row"><button class="primary-button" data-action="wire-route">Rebuild route</button><button class="secondary-button" data-action="wire-clear-constraints">Clear constraints</button></div>
        </div></section>
        ${wire.route?.diagnostics?.length ? `<section class="panel-section"><div class="panel-section-header">Router diagnostics</div><div class="panel-section-body diagnostic-list">${wire.route.diagnostics.map((message) => `<div>${escapeHtml(message)}</div>`).join('')}</div></section>` : ''}`;
        }
    }
    renderLabelInspector(root, label) {
        if (!label) {
            root.innerHTML = '<div class="inspector-empty">Label no longer exists.</div>';
            return;
        }
        if (this.activeRightTab === 'properties') {
            root.innerHTML = `
        ${this.inspectorHeader('T', label.text, `${label.mode} · ${label.anchor.ownerKind}`)}
        <section class="panel-section"><div class="panel-section-header">Content and placement</div><div class="panel-section-body form-grid">
          ${fieldRow('Text', `<textarea id="label-text" class="form-textarea">${escapeHtml(label.text)}</textarea>`, { stacked: true })}
          ${fieldRow('Secondary', textControl('label-secondary', label.secondaryText || ''))}
          ${fieldRow('Mode', selectControl('label-mode', label.mode, ['auto', 'owner-relative', 'world-pinned']))}
          ${fieldRow('Orientation', selectControl('label-orientation', label.orientation, ['horizontal', 'follow-segment', 'vertical']))}
          ${fieldRow('Locked', `<input id="label-locked" class="form-control" type="checkbox"${checked(label.locked)} />`)}
          ${fieldRow('Visible', `<input id="label-visible" class="form-control" type="checkbox"${checked(label.visible)} />`)}
          <div class="button-row"><button class="secondary-button" data-action="label-reset">Auto-place</button><button class="danger-button" data-action="label-delete">Delete</button></div>
        </div></section>`;
        }
        else if (this.activeRightTab === 'style') {
            const editorTheme = this.theme === 'dark' ? DEFAULT_DARK_THEME : DEFAULT_LIGHT_THEME;
            const labelBackground = label.style.background ?? editorTheme.labelBackground;
            const labelFill = label.style.fill ?? contrastingText(labelBackground, '#111827', '#f8fafc');
            root.innerHTML = `
        ${this.inspectorHeader('T', label.text, 'Label typography')}
        <section class="panel-section"><div class="panel-section-header">Text style</div><div class="panel-section-body form-grid">
          ${fieldRow('Font size', textControl('label-font-size', label.style.fontSize ?? 11, { type: 'number', min: 5, step: 0.5 }))}
          ${fieldRow('Font weight', textControl('label-font-weight', label.style.fontWeight ?? 500, { type: 'number', min: 100, max: 900, step: 100 }))}
          ${fieldRow('Text color', textControl('label-fill', labelFill, { type: 'color' }))}
          ${fieldRow('Background', textControl('label-background', labelBackground, { type: 'color' }))}
          ${fieldRow('Border color', textControl('label-border-color', label.style.borderColor ?? editorTheme.labelBorder, { type: 'color' }))}
          ${fieldRow('Border width', textControl('label-border-width', label.style.borderWidth ?? 0, { type: 'number', min: 0, step: 0.5 }))}
          ${fieldRow('Padding X', textControl('label-padding-x', label.style.paddingX ?? 4, { type: 'number', min: 0, step: 1 }))}
          ${fieldRow('Padding Y', textControl('label-padding-y', label.style.paddingY ?? 2, { type: 'number', min: 0, step: 1 }))}
          <div class="button-row"><button type="button" class="secondary-button" data-action="label-auto-contrast">Use automatic contrast</button></div>
        </div></section>`;
        }
        else {
            root.innerHTML = `
        ${this.inspectorHeader('T', label.text, 'Collision and ownership rules')}
        <section class="panel-section"><div class="panel-section-header">Placement solver</div><div class="panel-section-body form-grid">
          ${fieldRow('Priority', textControl('label-priority', label.priority, { type: 'number', min: -100, max: 100, step: 1 }))}
          ${fieldRow('Avoid wires', `<input id="label-avoid-wires" class="form-control" type="checkbox"${checked(label.avoidWires)} />`)}
          ${fieldRow('Avoid components', `<input id="label-avoid-components" class="form-control" type="checkbox"${checked(label.avoidComponents)} />`)}
          ${fieldRow('Allow leader', `<input id="label-allow-leader" class="form-control" type="checkbox"${checked(label.allowLeader)} />`)}
          <div class="inline-fields">${fieldRow('Offset X', textControl('label-offset-x', label.offset.x, { type: 'number', step: 1 }))}${fieldRow('Offset Y', textControl('label-offset-y', label.offset.y, { type: 'number', step: 1 }))}</div>
          <div class="button-row"><button class="primary-button" data-action="label-reset">Run placement solver</button></div>
        </div></section>`;
        }
    }
    /** Select what a host's link names: "component:J1", "wire:W3" or a bare component id; then show it. */
    selectFromLink(value) {
        if (value === 'bench' || value.startsWith('bench:')) { // the 3D bench, at one cable of it
            const show = () => { const key = value.slice(6); if (key && this.benchView?.bench.cables[key])
                this.benchView.select({ kind: 'cable', id: key }); };
            void this.openBench().then(show);
            return;
        }
        const [kind, ...rest] = value.includes(':') && /^(component|wire)$/.test(value.split(':')[0]) ? value.split(':') : ['component', value];
        const id = rest.join(':');
        const document = this.host.engine.document;
        const found = kind === 'wire' ? document.wires[id] : document.components[id]
            || Object.values(document.components).find((component) => component.designator === id);
        if (!found) {
            this.setStatus(`Nothing called ${id} in this project.`, 'warning');
            return;
        }
        this.host.select([{ kind: kind === 'wire' ? 'wire' : 'component', id: found.id }]);
        this.host.centerOnSelection();
    }
    /** Links back to where an entity comes from (the embeddyn Lab sets them): metadata.links. */
    linksSection(metadata) {
        const links = Array.isArray(metadata?.links) ? metadata.links : [];
        if (!links.length)
            return '';
        return `<section class="panel-section"><div class="panel-section-header">Links <span class="count">${links.length}</span></div><div class="panel-section-body"><div class="button-row">${links.map((link, index) => `<button class="secondary-button" data-action="open-link" data-link-index="${index}" title="${escapeAttribute(String(link.title || link.href || ''))}">${escapeHtml(String(link.label || 'Open'))}</button>`).join('')}</div></div></section>`;
    }
    cablingSection(wire) {
        const document = this.host.engine.document;
        const result = computeCabling(document, this.cabling).conductors.find((entry) => entry.wireId === wire.id);
        if (!result)
            return '';
        const names = { size: 'Wire size', length: 'Length mm', current: 'Current A', voltage: 'Voltage V', fuse: 'Fuse A', bundle: 'Bundle' };
        const status = this.cablingStatus(result);
        const facts = [result.capacityA === null ? '' : `carries about ${result.capacityA.toFixed(1)} A`, result.dropV === null ? '' : `drop ${result.dropV.toFixed(2)} V${result.dropPercent === null ? '' : ` (${result.dropPercent.toFixed(1)} %)`}`, result.cutLengthMm ? `cut ${result.cutLengthMm} mm` : ''].filter(Boolean).join(' · ');
        return `<section class="panel-section"><div class="panel-section-header">Cabling</div><div class="panel-section-body form-grid">
      ${this.cablingFields(wire.id, result, bundleOf(document, wire)).map(([field, value, hint]) => fieldRow(names[field], textControl(`cabling-${field}`, value, { placeholder: hint }))).join('')}
      ${fieldRow('Check', `<div class="readout cable-${status.kind}">${escapeHtml([status.text, facts].filter(Boolean).join(' · '))}</div>`, { stacked: true })}
    </div></section>`;
    }
    wirePartSection(metadata) {
        if (!metadata?.mpn)
            return '';
        return `<section class="panel-section"><div class="panel-section-header">Part</div><div class="panel-section-body form-grid">
      ${fieldRow('Wire', `<div class="readout">${escapeHtml([metadata.manufacturer, metadata.mpn].filter(Boolean).join(' ') || '—')}</div>`)}
      ${metadata.description ? fieldRow('Description', `<div class="readout">${escapeHtml(String(metadata.description))}</div>`) : ''}
    </div></section>`;
    }
    /** The parts store's record of a component's part number: family, mating parts, crimp contacts, datasheet, use. */
    async fillPartSection(mpn) {
        let part = null;
        try {
            part = await this.api.get(`/api/parts/${encodeURIComponent(mpn)}`);
        }
        catch {
            part = null;
        }
        const body = document.getElementById('part-body');
        if (!body)
            return;
        if (!part) {
            body.innerHTML = `<div class="hint">${escapeHtml(mpn)} is not in the parts store. Pick a catalogue part from the Library, or add it with PUT /api/parts.</div>`;
            return;
        }
        const chips = (list) => (list || []).map((p) => `<button type="button" class="part-chip" data-open-part="${escapeAttribute(p.mpn)}" title="${escapeAttribute(p.description)}">${escapeHtml(p.mpn)}</button>`).join(' ');
        body.innerHTML = `<button type="button" class="part-picture-button" data-open-part="${escapeAttribute(part.id)}" title="More views, both halves and the 3D model">${partPicture(part.id, 'iso', 200, 130)}</button>
      ${partTable(part)}
      <table class="data-table"><tbody>
      ${part.mateParts?.length ? `<tr><td>Mates with</td><td>${chips(part.mateParts)}</td></tr>` : ''}
      ${part.contactParts?.length ? `<tr><td>Contacts</td><td>${chips(part.contactParts)}</td></tr>` : ''}
      ${part.usedIn?.length ? `<tr><td>Used in</td><td>${escapeHtml([...new Set(part.usedIn.map((u) => u.assembly))].join(', '))}</td></tr>` : ''}
      </tbody></table>
      <div class="button-row"><button type="button" class="secondary-button" data-open-part="${escapeAttribute(part.id)}">Details</button>${part.datasheet ? `<a class="secondary-button" href="${escapeAttribute(part.datasheet)}" target="_blank" rel="noopener noreferrer">Data sheet</a>` : ''}</div>
      ${part.checked === 'scheme' ? '<div class="hint">Number built from the maker\'s scheme: check it in the datasheet before ordering.</div>' : ''}`;
    }
    /** A link from metadata.links: a framing host (the embeddyn Lab) opens it in place; alone, its href opens a tab. */
    openLink(link) {
        if (window.parent !== window) {
            window.parent.postMessage({ type: 'routecore:link', link }, '*');
            return;
        }
        if (typeof link.href === 'string' && /^https?:/.test(link.href))
            window.open(link.href, '_blank', 'noopener');
        else
            this.setStatus('This link opens from the embeddyn Lab (the Harness workspace).', 'warning');
    }
    inspectorHeader(icon, name, meta) {
        return `<div class="inspector-title"><div class="inspector-title-row"><span class="inspector-entity-icon">${escapeHtml(icon)}</span><div class="inspector-name"><strong>${escapeHtml(name)}</strong><span>${escapeHtml(meta)}</span></div></div></div>`;
    }
    async renderBottomPanel() {
        const root = byId('bottom-content');
        if (this.activeBottomTab === 'problems') {
            const issues = [...this.host.engine.validationIssues];
            root.innerHTML = issues.length ? `
        <table class="data-table"><thead><tr><th>Severity</th><th>Code</th><th>Message</th><th>Entities</th></tr></thead><tbody>${issues.map((issue) => `
          <tr class="problem-row" data-issue-id="${escapeAttribute(issue.id)}"><td class="severity-${escapeAttribute(issue.severity)}">${escapeHtml(issue.severity.toUpperCase())}</td><td class="mono">${escapeHtml(issue.code)}</td><td>${escapeHtml(issue.message)}</td><td class="mono">${escapeHtml(issue.entityIds.join(', '))}</td></tr>`).join('')}</tbody></table>`
                : '<div class="panel-empty success-panel">No validation issues. The current visual model is internally consistent.</div>';
            await this.renderDesignRuleFindings(root);
            return;
        }
        if (this.activeBottomTab === 'cabling') {
            this.renderCablingPanel(root);
            return;
        }
        if (this.activeBottomTab === 'lists') {
            this.plant.render(root);
            return;
        }
        if (this.activeBottomTab === 'nets') {
            const document = this.host.engine.document;
            const rows = document.wireOrder.map((id) => {
                const wire = document.wires[id];
                return `<tr data-net-wire="${escapeAttribute(id)}"><td><span class="wire-dot" style="background:${escapeAttribute(primaryPatternColor(wire.style.pattern))}"></span>${escapeHtml(wire.signal || wire.label || id)}</td><td>${escapeHtml(endpointLabel(wire, 'source', document))}</td><td>${escapeHtml(endpointLabel(wire, 'target', document))}</td><td>${formatNumber(wire.route?.length || 0)}</td><td>${escapeHtml(wire.route?.status || 'unrouted')}</td></tr>`;
            }).join('');
            root.innerHTML = `<table class="data-table"><thead><tr><th>Signal / net</th><th>Source</th><th>Target</th><th>Length</th><th>Status</th></tr></thead><tbody>${rows || '<tr><td colspan="5" class="panel-empty">No connectivity exists yet.</td></tr>'}</tbody></table>`;
            return;
        }
        if (this.activeBottomTab === 'history') {
            try {
                const modelId = this.workspace.workspace.activeModelId || '';
                this.commandLog = await this.api.get(`/api/project/commands?limit=500&modelId=${encodeURIComponent(modelId)}`);
            }
            catch (error) {
                this.log('error', `Could not load command history: ${errorMessage(error)}`);
            }
            const rows = this.commandLog.map((entry) => {
                const stateLabel = entry.current ? 'Current' : entry.restorable ? 'Restorable' : 'Snapshot pruned';
                const stateClass = entry.current ? 'current' : entry.restorable ? 'available' : 'unavailable';
                const checkout = entry.current
                    ? '<span class="history-current-marker">Active</span>'
                    : entry.restorable
                        ? `<button type="button" class="history-checkout" data-checkout-command="${entry.sequence}" title="Restore the document state immediately after command #${entry.sequence}">↺ Checkout</button>`
                        : '<span class="history-unavailable" title="The rolling recovery snapshot for this older command is no longer retained.">Unavailable</span>';
                return `<tr class="history-row${entry.current ? ' current' : ''}" data-command-sequence="${entry.sequence}"><td class="mono">${entry.sequence}</td><td><span class="history-state ${stateClass}">${stateLabel}</span></td><td>${escapeHtml(entry.type)}</td><td>${escapeHtml(String(entry.payload.reason || ''))}</td><td>${escapeHtml(formatDate(entry.committedAt))}</td><td class="mono">${escapeHtml((entry.documentContentHash || entry.contentHash).slice(0, 12))}</td><td>${checkout}</td></tr>`;
            }).join('');
            root.innerHTML = `
        <div class="history-toolbar"><span><strong>Persisted command states</strong> · checkout saves the current document first and appends a new history entry.</span><span>${this.commandLog.filter((entry) => entry.restorable).length} snapshots retained</span></div>
        <table class="data-table history-table"><thead><tr><th>Seq.</th><th>State</th><th>Command</th><th>Reason</th><th>Committed</th><th>Document hash</th><th></th></tr></thead><tbody>${rows || '<tr><td colspan="7" class="panel-empty">No persisted commands yet.</td></tr>'}</tbody></table>`;
            return;
        }
        root.innerHTML = `<div class="output-log">${this.outputLines.map((line) => `<div class="output-line ${escapeAttribute(line.kind)}"><span>${escapeHtml(line.time)}</span><strong>${escapeHtml(line.kind.toUpperCase())}</strong><div>${escapeHtml(line.message)}</div></div>`).join('') || '<div class="panel-empty">Application output is empty.</div>'}</div>`;
        root.scrollTop = root.scrollHeight;
    }
    handleLeftPanelClick(event) {
        const target = event.target;
        const modelRow = target.closest('[data-tree-model]');
        if (modelRow) {
            void this.switchModel(modelRow.dataset.treeModel);
            return;
        }
        const entityRow = target.closest('[data-tree-kind]');
        if (entityRow) {
            this.host.select([{ kind: entityRow.dataset.treeKind, id: entityRow.dataset.treeId }]);
            return;
        }
        const opened = target.closest('[data-open-part]');
        if (opened) {
            void this.openPart(opened.dataset.openPart);
            return;
        }
        if (target.closest('[data-library-read]')) {
            this.readDataSheet();
            return;
        }
        if (target.closest('[data-library-new]')) {
            void this.newPart();
            return;
        }
        const pictured = target.closest('.library-card')?.querySelector('.library-info');
        if (pictured && target.classList.contains('part-picture')) {
            void this.openPart(pictured.dataset.openPart);
            return;
        } // the picture opens the part, the text places it
        const componentCard = target.closest('[data-library-component]');
        if (componentCard) {
            this.startPlacing(componentCard.dataset.libraryComponent);
            return;
        }
        const cableCard = target.closest('[data-library-cable]');
        if (cableCard) {
            const cable = this.cables.find((value) => value.id === cableCard.dataset.libraryCable);
            if (cable)
                void this.cableDetailsDialog(cable);
            return;
        }
        if (target.closest('[data-bom-add]')) {
            void this.bomDialog();
            return;
        }
        if (target.closest('[data-bom-export]')) {
            this.downloadExport('bom-csv');
            return;
        }
        const bomRow = target.closest('[data-bom-id]');
        if (bomRow) {
            const item = this.workspace.bom.find((value) => value.id === bomRow.dataset.bomId);
            if (item)
                void this.bomDialog(item);
        }
    }
    handleInspectorChange(event) {
        const input = event.target;
        if (this.benchMode)
            return;
        if (this.spatialMode) {
            void this.handleSpatialInspectorChange(input);
            return;
        }
        const primary = this.host.engine.selection.primary;
        try {
            if (!primary) {
                this.handleDocumentInspectorChange(input);
                return;
            }
            if (primary.kind === 'component')
                this.handleComponentInspectorChange(primary.id, input);
            else if (primary.kind === 'wire')
                this.handleWireInspectorChange(primary.id, input);
            else if (primary.kind === 'label')
                this.handleLabelInspectorChange(primary.id, input);
            else if (primary.kind === 'port' && typeof primary.subId === 'string')
                this.handlePortInspectorChange(primary.id, primary.subId, input);
        }
        catch (error) {
            this.setStatus(errorMessage(error), 'error');
            toast('Edit was rejected', errorMessage(error), 'error');
            this.renderInspector();
        }
    }
    async handleSpatialInspectorChange(input) {
        if (!this.spatialEditor)
            return;
        if (input.id === 'spatial-product-file') {
            const file = input.files?.[0];
            if (!file)
                return;
            try {
                if (!file.name.toLowerCase().endsWith('.glb'))
                    throw new Error('Use a self-contained binary glTF (.glb) product model.');
                if (file.size > 16 * 1024 * 1024)
                    throw new Error('The GLB must be 16 MB or smaller. Decimate the review model before importing it.');
                const parameters = new URLSearchParams({
                    modelId: this.workspace.workspace.activeModelId || '',
                    filename: file.name,
                    role: 'spatial-product-model',
                });
                const asset = await this.api.request(`/api/project/assets?${parameters.toString()}`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'model/gltf-binary' },
                    body: file,
                });
                const productModel = {
                    assetId: asset.id,
                    contentHash: asset.sha256,
                    byteLength: asset.byteLength,
                    name: asset.originalFilename,
                    mediaType: 'model/gltf-binary',
                    sourceUnitScaleMm: 1000,
                    modelToHarnessTransform: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
                    opacity: 0.42,
                };
                this.spatialEditor.setProductModel(productModel);
                this.renderInspector();
                toast('3D product imported', `${file.name} is stored once in the project database for offline fit checks.`, 'success');
            }
            catch (error) {
                toast('3D import failed', errorMessage(error), 'error');
            }
            return;
        }
        if (input.id === 'spatial-cable') {
            this.spatialEditor.selectCable(input.value);
            return;
        }
        if (input.id === 'spatial-diameter')
            this.spatialEditor.updateSelectedCable({ diameterMm: Number(input.value) });
        if (input.id === 'spatial-bend-radius')
            this.spatialEditor.updateSelectedCable({ minimumBendRadiusMm: Number(input.value) });
        if (input.id === 'spatial-surface-mode')
            this.spatialEditor.updateSelectedCable({ surfaceMode: input.value });
        if (input.id === 'spatial-source-scale')
            this.spatialEditor.setProductUnitScale(Number(input.value));
        if (input.id === 'spatial-opacity')
            this.spatialEditor.setProductOpacity(Number(input.value));
        if (input.id === 'spatial-section-axis' || input.id === 'spatial-section-offset') {
            const root = byId('right-content');
            this.spatialEditor.setSection(query('#spatial-section-axis', root).value, Number(query('#spatial-section-offset', root).value));
        }
        this.renderInspector();
    }
    readSpatialClearanceMm() {
        return Math.max(0, Number(query('#spatial-clearance', byId('right-content'))?.value ?? 0) || 0);
    }
    handleDocumentInspectorChange(input) {
        if (this.plant.takeSheetField(input.id, input.value))
            return;
        if (input.id === 'project-name-inline' || input.id === 'project-org-inline') {
            void this.updateProjectMeta({
                name: query('#project-name-inline', byId('right-content')).value,
                organization: query('#project-org-inline', byId('right-content')).value,
            });
            return;
        }
        if (input.id === 'document-theme') {
            this.theme = input.value === 'light' ? 'light' : 'dark';
            void this.persistTheme();
            return;
        }
        this.host.engine.execute('Edit document settings', (draft) => {
            if (input.id === 'document-grid-visible')
                draft.settings.grid.visible = input.checked;
            if (input.id === 'document-grid-spacing')
                draft.settings.grid.spacing = Math.max(1, Number(input.value));
            if (input.id === 'document-grid-major')
                draft.settings.grid.majorEvery = Math.max(1, Number(input.value));
            if (input.id === 'document-grid-opacity')
                draft.settings.grid.opacity = clamp(Number(input.value), 0, 1);
            if (input.id === 'document-route-pattern')
                draft.settings.defaultRouting.pattern = input.value;
            if (input.id === 'document-route-clearance')
                draft.settings.defaultRouting.clearance = Math.max(0, Number(input.value));
            if (input.id === 'document-route-leadin')
                draft.settings.defaultRouting.leadIn = Math.max(0, Number(input.value));
            if (input.id === 'document-route-radius')
                draft.settings.defaultRouting.requestedRadius = Math.max(0, Number(input.value));
            if (input.id === 'document-route-min-segment')
                draft.settings.defaultRouting.minimumSegment = Math.max(0, Number(input.value));
            if (input.id === 'document-route-crossings')
                draft.settings.defaultRouting.allowCrossings = input.checked;
        });
    }
    handleComponentInspectorChange(componentId, input) {
        if (this.plant.takeDeviceField(componentId, input.id, input.value))
            return;
        if (input.dataset.bankCollapse) {
            this.host.engine.updateComponent(componentId, (component) => {
                const bank = component.pinBanks.find((value) => value.id === input.dataset.bankCollapse);
                if (bank)
                    bank.collapseEmpty = input.checked;
            }, { connectedPortRemoval: 'detach' });
            return;
        }
        this.host.engine.updateComponent(componentId, (component) => {
            switch (input.id) {
                case 'component-designator':
                    component.designator = input.value.trim() || component.designator;
                    break;
                case 'component-title':
                    component.labels.title = input.value;
                    break;
                case 'component-subtitle':
                    component.labels.subtitle = input.value;
                    break;
                case 'component-manufacturer':
                    component.labels.manufacturer = input.value;
                    break;
                case 'component-part-number':
                    component.labels.partNumber = input.value;
                    break;
                case 'component-description':
                    component.labels.description = input.value;
                    break;
                case 'component-x':
                    component.position.x = Number(input.value);
                    break;
                case 'component-y':
                    component.position.y = Number(input.value);
                    break;
                case 'component-rotation':
                    component.rotation = Number(input.value);
                    break;
                case 'component-locked':
                    component.locked = input.checked;
                    break;
                case 'component-hidden':
                    component.hidden = input.checked;
                    break;
                case 'component-body-fill':
                    component.style = { ...(component.style || {}), bodyFill: input.value };
                    break;
                case 'component-body-stroke':
                    component.style = { ...(component.style || {}), bodyStroke: input.value };
                    break;
                case 'component-body-stroke-width':
                    component.style = { ...(component.style || {}), bodyStrokeWidth: Math.max(0, Number(input.value)) };
                    break;
                case 'component-body-radius':
                    component.style = { ...(component.style || {}), bodyRadius: Math.max(0, Number(input.value)) };
                    break;
                case 'component-header-fill':
                    component.style = { ...(component.style || {}), headerFill: input.value };
                    break;
                case 'component-row-fill':
                    component.style = { ...(component.style || {}), rowFill: input.value };
                    break;
                case 'component-alt-row-fill':
                    component.style = { ...(component.style || {}), alternateRowFill: input.value };
                    break;
                case 'component-pin-fill':
                    component.style = { ...(component.style || {}), pinDotFill: input.value };
                    break;
                case 'component-width':
                    component.size = { width: Math.max(20, Number(input.value)), height: component.size?.height || component.layout.minimumSize.height };
                    component.layout.autoWidth = false;
                    break;
                case 'component-height':
                    component.size = { width: component.size?.width || component.layout.minimumSize.width, height: Math.max(20, Number(input.value)) };
                    component.layout.autoHeight = false;
                    break;
                case 'component-auto-width':
                    component.layout.autoWidth = input.checked;
                    break;
                case 'component-auto-height':
                    component.layout.autoHeight = input.checked;
                    break;
                case 'component-header-height':
                    component.layout.headerHeight = Math.max(0, Number(input.value));
                    break;
                case 'component-row-height':
                    component.layout.rowHeight = Math.max(8, Number(input.value));
                    break;
                case 'component-row-gap':
                    component.layout.rowGap = Math.max(0, Number(input.value));
                    break;
                case 'component-bank-gap':
                    component.layout.bankGap = Math.max(0, Number(input.value));
                    break;
                case 'component-port-leadin':
                    component.layout.portLeadIn = Math.max(0, Number(input.value));
                    break;
                case 'component-obstacle-padding':
                    component.layout.obstaclePadding = Math.max(0, Number(input.value));
                    break;
                case 'component-label-gap':
                    component.layout.labelGap = Math.max(0, Number(input.value));
                    break;
            }
        }, { connectedPortRemoval: 'detach' });
    }
    handlePortInspectorChange(componentId, portId, input) {
        this.host.engine.updateComponent(componentId, (component) => {
            const port = component.ports.find((value) => value.id === portId);
            if (!port)
                return;
            const oldSide = port.side;
            switch (input.id) {
                case 'port-label':
                    port.label = input.value;
                    break;
                case 'port-function':
                    port.function = input.value;
                    break;
                case 'port-detail':
                    port.detail = input.value;
                    break;
                case 'port-side':
                    port.side = input.value;
                    break;
                case 'port-electrical':
                    port.electricalClass = input.value;
                    break;
                case 'port-max-connections':
                    port.connectionPolicy.maximumConnections = Math.max(1, Number(input.value));
                    break;
                case 'port-visible':
                    port.visible = input.checked;
                    break;
                case 'port-side-fraction':
                    port.sideFraction = input.value === '' ? undefined : clamp(Number(input.value), 0, 1);
                    break;
                case 'port-tangent-offset':
                    port.tangentOffset = Number(input.value);
                    break;
                case 'port-normal-offset':
                    port.normalOffset = Number(input.value);
                    break;
            }
            if (port.side !== oldSide) {
                for (const bank of component.pinBanks)
                    bank.portIds = bank.portIds.filter((id) => id !== port.id);
                let bank = component.pinBanks.find((value) => value.side === port.side);
                if (!bank) {
                    bank = { id: `${component.id}:bank:${port.side}:${component.pinBanks.length + 1}`, side: port.side, portIds: [], flow: 'forward', rowGap: component.layout.rowGap, edgePadding: 12, collapseEmpty: false };
                    component.pinBanks.push(bank);
                }
                bank.portIds.push(port.id);
                port.bankId = bank.id;
                port.order = bank.portIds.length - 1;
            }
        }, { connectedPortRemoval: 'detach' });
    }
    handleWireInspectorChange(wireId, input) {
        if (input.id.startsWith('cabling-')) {
            const problem = this.setCabling([wireId], input.id.slice('cabling-'.length), input.value);
            if (problem) {
                toast('Not entered', problem, 'warning');
                this.renderInspector();
            }
            return;
        }
        this.host.engine.updateWire(wireId, (wire) => {
            switch (input.id) {
                case 'wire-label':
                    wire.label = input.value;
                    break;
                case 'wire-signal':
                    wire.signal = input.value;
                    break;
                case 'wire-cable-tag':
                    wire.metadata = { ...(wire.metadata || {}), cableTag: input.value.trim() };
                    break;
                case 'wire-cable-core':
                    wire.metadata = { ...(wire.metadata || {}), cableCoreLabel: input.value.trim() };
                    break;
                case 'wire-kind':
                    wire.kind = input.value;
                    break;
                case 'wire-locked':
                    wire.locked = input.checked;
                    break;
                case 'wire-hidden':
                    wire.hidden = input.checked;
                    break;
                case 'wire-route-pattern':
                    wire.routing.pattern = input.value;
                    if (wire.routing.pattern !== 'manual')
                        wire.routing.constraints = [];
                    break;
                case 'wire-color-pattern':
                    wire.style.pattern = makePattern(input.value, primaryPatternColor(wire.style.pattern), secondaryPatternColor(wire.style.pattern));
                    break;
                case 'wire-primary-color':
                    wire.style.pattern = makePattern(wire.style.pattern.kind, input.value, secondaryPatternColor(wire.style.pattern));
                    break;
                case 'wire-secondary-color':
                    wire.style.pattern = makePattern(wire.style.pattern.kind, primaryPatternColor(wire.style.pattern), input.value);
                    break;
                case 'wire-width':
                    wire.style.width = Math.max(0.5, Number(input.value));
                    break;
                case 'wire-outline':
                    wire.style.outlineWidth = Math.max(0, Number(input.value));
                    break;
                case 'wire-opacity':
                    wire.style.opacity = clamp(Number(input.value), 0.05, 1);
                    break;
                case 'wire-line-cap':
                    wire.style.lineCap = input.value;
                    break;
                case 'wire-clearance':
                    wire.routing.clearance = Math.max(0, Number(input.value));
                    break;
                case 'wire-leadin':
                    wire.routing.leadIn = Math.max(0, Number(input.value));
                    break;
                case 'wire-radius':
                    wire.routing.requestedRadius = Math.max(0, Number(input.value));
                    break;
                case 'wire-min-segment':
                    wire.routing.minimumSegment = Math.max(0, Number(input.value));
                    break;
                case 'wire-routing-grid':
                    wire.routing.grid = Math.max(1, Number(input.value));
                    break;
                case 'wire-allow-crossings':
                    wire.routing.allowCrossings = input.checked;
                    break;
                case 'wire-shared-channels':
                    wire.routing.preferSharedChannels = input.checked;
                    break;
            }
        });
    }
    handleLabelInspectorChange(labelId, input) {
        this.host.engine.updateLabel(labelId, (label) => {
            switch (input.id) {
                case 'label-text':
                    label.text = input.value;
                    break;
                case 'label-secondary':
                    label.secondaryText = input.value;
                    break;
                case 'label-mode':
                    label.mode = input.value;
                    break;
                case 'label-orientation':
                    label.orientation = input.value;
                    break;
                case 'label-locked':
                    label.locked = input.checked;
                    break;
                case 'label-visible':
                    label.visible = input.checked;
                    break;
                case 'label-font-size':
                    label.style.fontSize = Math.max(5, Number(input.value));
                    break;
                case 'label-font-weight':
                    label.style.fontWeight = Number(input.value);
                    break;
                case 'label-fill':
                    label.style.fill = input.value;
                    break;
                case 'label-background':
                    label.style.background = input.value;
                    break;
                case 'label-border-color':
                    label.style.borderColor = input.value;
                    break;
                case 'label-border-width':
                    label.style.borderWidth = Math.max(0, Number(input.value));
                    break;
                case 'label-padding-x':
                    label.style.paddingX = Math.max(0, Number(input.value));
                    break;
                case 'label-padding-y':
                    label.style.paddingY = Math.max(0, Number(input.value));
                    break;
                case 'label-priority':
                    label.priority = Number(input.value);
                    break;
                case 'label-avoid-wires':
                    label.avoidWires = input.checked;
                    break;
                case 'label-avoid-components':
                    label.avoidComponents = input.checked;
                    break;
                case 'label-allow-leader':
                    label.allowLeader = input.checked;
                    break;
                case 'label-offset-x':
                    label.offset.x = Number(input.value);
                    break;
                case 'label-offset-y':
                    label.offset.y = Number(input.value);
                    break;
            }
        });
    }
    async handleInspectorClick(event) {
        const target = event.target;
        const action = target.closest('[data-action]')?.dataset.action;
        if (!action)
            return;
        const primary = this.host.engine.selection.primary;
        try {
            switch (action) {
                case 'spatial-import':
                    query('#spatial-product-file', byId('right-content')).click();
                    break;
                case 'spatial-fit':
                    this.spatialEditor?.fit();
                    break;
                case 'spatial-harness-mode': {
                    if (!this.spatialEditor)
                        break;
                    const next = !this.spatialEditor.harnessMode;
                    this.spatialEditor.setHarnessMode(next);
                    this.renderInspector();
                    break;
                }
                case 'spatial-add-point':
                    this.spatialEditor?.addControlPoint();
                    break;
                case 'spatial-delete-point':
                    this.spatialEditor?.deleteControlPoint();
                    break;
                case 'spatial-autoroute': {
                    const cableId = this.spatialSelection.cableId;
                    if (!cableId)
                        break;
                    const result = this.spatialEditor?.autorouteCable(cableId, { clearanceMm: this.readSpatialClearanceMm() });
                    if (result?.success) {
                        toast('Cable auto routed', `${result.expansions} A* expansions, ${result.controlPoints.length} control points, minimum bend radius ${result.bendValid ? 'satisfied' : 'at grid limit'}.`, 'success');
                    }
                    else {
                        toast('Auto route failed', result?.reason ? `No feasible path (reason: ${result.reason}). Widen the clearance or adjust endpoints.` : 'Select a cable and load a product first.', 'error');
                    }
                    this.renderInspector();
                    break;
                }
                case 'spatial-autoroute-bundle': {
                    const results = this.spatialEditor?.autorouteBundle({ clearanceMm: this.readSpatialClearanceMm() }) ?? [];
                    const ok = results.filter((value) => value.success);
                    const shared = results.reduce((sum, value) => sum + value.sharedVoxelCount, 0);
                    if (results.length) {
                        toast(ok.length === results.length ? 'Bundle auto routed' : 'Bundle partially routed', `${ok.length}/${results.length} cables routed, ${shared} shared trunk voxels (branch points created where cables split).`, ok.length ? 'success' : 'error');
                    }
                    else {
                        toast('Bundle auto route unavailable', 'Load a product and add at least two cables first.', 'error');
                    }
                    this.renderInspector();
                    break;
                }
                case 'spatial-viewpoint': {
                    const id = target.closest('[data-viewpoint-id]')?.dataset.viewpointId;
                    const viewpoint = this.spatialEditor?.state.viewpoints.find((value) => value.id === id);
                    if (viewpoint)
                        this.spatialEditor?.applyViewpoint(viewpoint);
                    break;
                }
                case 'spatial-capture-view': {
                    const name = await this.modal.open({
                        title: 'Capture documentation viewpoint',
                        body: fieldRow('View name', textControl('spatial-view-name', `View ${Number(this.spatialEditor?.state.viewpoints.length || 0) + 1}`)),
                        confirmLabel: 'Capture',
                        onConfirm: ({ body }) => query('#spatial-view-name', body).value.trim() || 'View',
                    });
                    if (name) {
                        this.spatialEditor?.captureViewpoint(name);
                        this.renderInspector();
                    }
                    break;
                }
                case 'spatial-screenshot': {
                    if (!this.spatialEditor)
                        break;
                    const anchor = document.createElement('a');
                    anchor.href = this.spatialEditor.screenshot();
                    anchor.download = `${(this.workspace.models.find((value) => value.id === this.workspace.workspace.activeModelId)?.name || 'assembly').replace(/[^a-z0-9_-]+/gi, '-')}-3d.png`;
                    anchor.click();
                    break;
                }
                case 'drawing-add': {
                    const kind = target.closest('[data-drawing-kind]')?.dataset.drawingKind;
                    if (kind)
                        await this.addDrawingElement(kind);
                    break;
                }
                case 'drawing-delete': {
                    const id = target.closest('[data-drawing-id]')?.dataset.drawingId;
                    if (id) {
                        await this.api.delete(`/api/project/drawing-elements/${encodeURIComponent(id)}`);
                        this.workspace.drawingElements = this.workspace.drawingElements.filter((element) => element.id !== id);
                        this.host.setDrawingElements(this.workspace.drawingElements);
                        this.renderInspector();
                    }
                    break;
                }
                case 'revision-visibility': {
                    const id = target.closest('[data-drawing-id]')?.dataset.drawingId;
                    if (id)
                        await this.revisionVisibilityDialog(id);
                    break;
                }
                case 'assembly-sync-review':
                    await this.assemblySyncDialog();
                    break;
                case 'project-properties':
                    await this.projectPropertiesDialog();
                    break;
                case 'integrity-check':
                    await this.integrityDialog();
                    break;
                case 'route-all':
                    this.host.engine.autoRoute();
                    break;
                case 'component-rotate':
                    this.host.rotateSelection();
                    break;
                case 'component-duplicate': {
                    if (primary?.kind !== 'component')
                        break;
                    const component = this.host.engine.document.components[primary.id];
                    if (component) {
                        const copy = duplicateComponent(component, this.host.engine.document, undefined, this.plant.namesInUse());
                        this.host.engine.addComponent(copy);
                        this.host.select([{ kind: 'component', id: copy.id }]);
                    }
                    break;
                }
                case 'component-delete':
                    this.host.deleteSelection(true);
                    break;
                case 'component-add-pin': {
                    if (primary?.kind !== 'component')
                        break;
                    this.host.engine.updateComponent(primary.id, (component) => {
                        let bank = component.pinBanks.find((value) => value.side === 'east') || component.pinBanks[0];
                        if (!bank) {
                            bank = { id: `${component.id}:bank:east`, side: 'east', portIds: [], flow: 'forward', rowGap: 2, edgePadding: 12, collapseEmpty: false };
                            component.pinBanks.push(bank);
                        }
                        const portId = `${component.id}:port:${createId('pin')}`;
                        const port = {
                            id: portId,
                            label: String(component.ports.length + 1),
                            function: '',
                            side: bank.side,
                            order: bank.portIds.length,
                            bankId: bank.id,
                            visible: true,
                            electricalClass: 'unknown',
                            connectionPolicy: { maximumConnections: 1, allowSelfConnection: false },
                        };
                        component.ports.push(port);
                        bank.portIds.push(portId);
                    }, { connectedPortRemoval: 'detach' });
                    break;
                }
                case 'component-edit-definition': {
                    if (primary?.kind === 'component')
                        await this.editComponentPinsDialog(primary.id);
                    break;
                }
                case 'component-fit-content': {
                    if (primary?.kind !== 'component')
                        break;
                    this.host.engine.updateComponent(primary.id, (component) => {
                        component.size = undefined;
                        component.layout.autoWidth = true;
                        component.layout.autoHeight = true;
                    });
                    break;
                }
                case 'open-link': {
                    const index = Number(target.closest('[data-link-index]')?.dataset.linkIndex);
                    const doc = this.host.engine.document;
                    const entity = primary?.kind === 'component' ? doc.components[primary.id] : primary?.kind === 'wire' ? doc.wires[primary.id] : undefined;
                    const links = entity?.metadata?.links;
                    if (Array.isArray(links) && links[index])
                        this.openLink(links[index]);
                    break;
                }
                case 'select-port': {
                    if (primary?.kind !== 'component')
                        break;
                    const portId = target.closest('[data-port-id]')?.dataset.portId;
                    if (portId)
                        this.host.select([{ kind: 'port', id: primary.id, subId: portId }]);
                    break;
                }
                case 'port-back': {
                    if (primary?.kind === 'port')
                        this.host.select([{ kind: 'component', id: primary.id }]);
                    break;
                }
                case 'port-delete': {
                    if (primary?.kind !== 'port' || typeof primary.subId !== 'string')
                        break;
                    const portId = primary.subId;
                    this.host.engine.updateComponent(primary.id, (component) => {
                        component.ports = component.ports.filter((port) => port.id !== portId);
                        for (const bank of component.pinBanks)
                            bank.portIds = bank.portIds.filter((id) => id !== portId);
                    }, { connectedPortRemoval: 'detach' });
                    this.host.select([{ kind: 'component', id: primary.id }]);
                    break;
                }
                case 'wire-route': {
                    if (primary?.kind === 'wire')
                        this.host.engine.autoRoute([primary.id]);
                    break;
                }
                case 'wire-label-add': {
                    if (primary?.kind !== 'wire')
                        break;
                    const wire = this.host.engine.document.wires[primary.id];
                    const label = {
                        id: createId('label'),
                        text: wire.label || wire.signal || 'WIRE',
                        anchor: { ownerKind: 'wire', ownerId: wire.id, wireFraction: 0.5 },
                        mode: 'auto',
                        orientation: 'follow-segment',
                        offset: { x: 0, y: -8 },
                        priority: 20,
                        avoidWires: false,
                        avoidComponents: true,
                        allowLeader: true,
                        visible: true,
                        locked: false,
                        style: { fontSize: 10, fontWeight: 600 },
                    };
                    this.host.engine.addLabel(label);
                    this.host.select([{ kind: 'label', id: label.id }]);
                    break;
                }
                case 'wire-delete':
                    this.host.deleteSelection(true);
                    break;
                case 'wire-reconnect-source': {
                    if (primary?.kind === 'wire')
                        await this.destinationDialog(primary.id, 'source');
                    break;
                }
                case 'wire-reconnect-target': {
                    if (primary?.kind === 'wire')
                        await this.destinationDialog(primary.id, 'target');
                    break;
                }
                case 'wire-clear-constraints': {
                    if (primary?.kind === 'wire')
                        this.host.engine.updateWire(primary.id, (wire) => {
                            wire.routing.constraints = [];
                            if (wire.routing.pattern === 'manual')
                                wire.routing.pattern = 'orthogonal';
                        });
                    break;
                }
                case 'label-reset': {
                    if (primary?.kind === 'label')
                        this.host.engine.resetLabel(primary.id);
                    break;
                }
                case 'label-auto-contrast': {
                    if (primary?.kind === 'label')
                        this.host.engine.updateLabel(primary.id, (label) => {
                            delete label.style.fill;
                        });
                    break;
                }
                case 'label-delete':
                    this.host.deleteSelection(true);
                    break;
            }
        }
        catch (error) {
            this.setStatus(errorMessage(error), 'error');
            toast('Command failed', errorMessage(error), 'error');
        }
    }
    async handleBottomClick(event) {
        const target = event.target;
        if (this.activeBottomTab === 'lists') {
            try {
                await this.plant.click(target);
            }
            catch (error) {
                this.setStatus(errorMessage(error), 'error');
            }
            return;
        }
        if (target.closest('.cable-cell'))
            return; // typing in the table, not choosing a row
        const cabling = target.closest('[data-cabling]')?.dataset.cabling;
        if (cabling === 'suggest') {
            this.chooseSizes();
            return;
        }
        if (cabling === 'export') {
            await this.saveNow(true);
            this.api.download('cabling-csv', { modelId: this.workspace.workspace.activeModelId });
            return;
        }
        const checkoutButton = target.closest('[data-checkout-command]');
        if (checkoutButton) {
            const sequence = Number(checkoutButton.dataset.checkoutCommand);
            const entry = this.commandLog.find((candidate) => candidate.sequence === sequence);
            if (!entry?.restorable || entry.current) {
                toast(entry?.current ? 'Already active' : 'Snapshot unavailable', entry?.current ? `Command #${sequence} is already the active document state.` : `Command #${sequence} is outside the retained recovery window.`, 'warning');
                return;
            }
            const confirmed = await this.modal.open({
                title: `Checkout state after command #${sequence}?`,
                subtitle: String(entry.payload.reason || entry.type),
                body: `<div class="callout warning"><strong>This is a non-destructive checkout.</strong> Current edits are saved first. The selected historical document becomes the active state and is stored as a new command, while later history remains available.</div><div class="history-checkout-summary"><span>Document hash</span><code>${escapeHtml((entry.documentContentHash || entry.contentHash).slice(0, 16))}</code></div>`,
                confirmLabel: 'Checkout state',
                onConfirm: () => true,
            });
            if (!confirmed)
                return;
            try {
                checkoutButton.disabled = true;
                await this.saveNow(true);
                const response = await this.api.post(`/api/project/commands/${sequence}/restore`);
                this.activeBottomTab = 'history';
                await this.adoptWorkspace(response.workspace, `Checked out command #${sequence}.`);
                this.setBottomOpen(true);
            }
            catch (error) {
                checkoutButton.disabled = false;
                toast('Checkout failed', errorMessage(error), 'error');
                this.setStatus(`Checkout failed: ${errorMessage(error)}`, 'error');
            }
            return;
        }
        const waive = target.closest('[data-waive]');
        if (waive) {
            try {
                await this.toggleWaiver(waive.dataset.waive || '', waive.dataset.waived === '1');
            }
            catch (error) {
                this.setStatus(errorMessage(error), 'error');
            }
            return;
        }
        const findingRow = target.closest('[data-finding]');
        if (findingRow) {
            const finding = this.designRuleFindings.find((value) => value.fingerprint === findingRow.dataset.finding);
            const refs = (finding?.entities || []).map((entity) => entityRefForId(this.host.engine.document, entity.id)).filter((value) => Boolean(value));
            if (refs.length) {
                this.host.select(refs);
                this.host.centerOnSelection();
            }
            return;
        }
        const issueRow = target.closest('[data-issue-id]');
        if (issueRow) {
            const issue = this.host.engine.validationIssues.find((value) => value.id === issueRow.dataset.issueId);
            if (issue) {
                const refs = issue.entityIds.map((id) => entityRefForId(this.host.engine.document, id)).filter((value) => Boolean(value));
                if (refs.length) {
                    this.host.select(refs);
                    this.host.centerOnSelection();
                }
            }
            return;
        }
        const wireRow = target.closest('[data-net-wire]');
        if (wireRow) {
            this.host.select([{ kind: 'wire', id: wireRow.dataset.netWire }]);
            this.host.centerOnSelection();
        }
    }
    async switchModel(modelId) {
        if (modelId === this.workspace.workspace.activeModelId)
            return;
        const preferred = pageForView(this.workspace, modelId, this.workspace.workspace.activeViewKind);
        if (!preferred)
            return;
        await this.switchView(modelId, preferred.id, preferred.viewKind);
    }
    async openBench() {
        const model = this.workspace.models.find((value) => value.id === this.workspace.workspace.activeModelId);
        if (!model || this.benchMode)
            return;
        if (this.spatialMode)
            this.closeSpatialView();
        // a control drawing has its devices and wires on its own sheets, a harness on its layout
        if (this.workspace.workspace.activeViewKind !== 'layout' && !isPlantSheet(this.host.engine.document)) {
            const layout = pageForView(this.workspace, model.id, 'layout');
            if (!layout)
                return;
            await this.switchView(model.id, layout.id, 'layout');
        }
        byId('bench-host').hidden = false;
        this.benchView ||= new WorkbenchView(byId('bench-host'), {
            changed: (bench, reason) => { this.host.engine.execute(reason, (draft) => { draft.metadata = { ...(draft.metadata || {}), workbench: bench }; }); },
            status: (text, bad) => { this.setStatus(text, bad ? 'warning' : undefined); if (bad)
                toast('3D bench', text, 'error'); },
            menu: (x, y, entries) => this.showContextMenu(x, y, entries),
            panel: () => byId('right-content'),
            load: async (id) => {
                const response = await fetch(`/api/project/assets/${encodeURIComponent(id)}`);
                if (!response.ok)
                    throw new Error(`the model is not in the project (${response.status})`);
                return response.arrayBuffer();
            },
            store: (file, name) => this.api.request(`/api/project/assets?${new URLSearchParams({ modelId: this.workspace.workspace.activeModelId || '', filename: name, role: 'bench-model' }).toString()}`, { method: 'POST', headers: { 'Content-Type': file.type }, body: file }),
            takeLengths: (lengths) => {
                this.host.engine.execute('lengths from the 3D bench', (draft) => {
                    for (const { cable, lengthMm } of lengths)
                        for (const id of cable.wireIds)
                            if (draft.wires[id])
                                draft.wires[id].metadata = { ...(draft.wires[id].metadata || {}), lengthMm };
                });
                toast('Lengths set', lengths.length === 1 ? `${lengths[0].cable.name}: ${lengths[0].lengthMm} mm on ${lengths[0].cable.wireIds.length} wires.` : `${lengths.length} cables in the drawing have the lengths of the bench.`, 'success');
            },
            showInDrawing: (kind, id) => { this.closeSpatialView(); this.renderAll(); this.host.select([{ kind, id }]); },
            cabinet: (there) => this.plant.plateDialog(there),
            labBoards: () => (window.parent === window ? null : this.askLab('boards').then((answer) => answer.boards)),
            labBoard: (id) => this.askLab('board', { id }),
        });
        this.spatialMode = true;
        this.benchMode = true;
        this.host.setInputEnabled(false);
        byId('canvas-shell').dataset.spatial = 'true';
        byId('tool-rail').hidden = true;
        this.feedBench(true);
        this.renderViewTabs();
        this.renderBreadcrumb();
        this.updateCommandStates();
        this.setStatus('3D bench · drag a cable to fold it, a connector to move it over a surface; right-click for more.');
    }
    feedBench(fit = false) {
        if (!this.benchMode || !this.benchView)
            return;
        const document = this.host.engine.document, geometries = this.host.engine.geometries;
        const cables = benchCables(document, this.cabling, new Map(this.cables.map((cable) => [cable.id, cable.definition]))), used = new Set(cables.flatMap((cable) => [cable.a, cable.b]));
        const connectors = [...used].map((id) => {
            const component = document.components[id], box = geometries[id]?.worldBody, parts = this.halves.of(component.labels.partNumber);
            return { ...(parts ? { parts } : {}), id, name: component.designator || id, ports: component.ports.length, x: box ? box.x + box.width / 2 : component.position.x, y: box ? box.y + box.height / 2 : component.position.y };
        }).sort((a, b) => a.name.localeCompare(b.name, 'en', { numeric: true }));
        const bench = document.metadata?.workbench, onBoards = (bench?.bodies || []).flatMap((body) => (body.sockets || []).map((socket) => socket.mpn || ''));
        this.benchView.open(bench, cables, connectors, fit, new Map(onBoards.flatMap((mpn) => { const half = halfOf(this.halves.of(mpn), mpn); return half ? [[mpn, half]] : []; })));
        void this.halves.load([...onBoards, ...[...used].map((id) => document.components[id]?.labels.partNumber || '')]).then((more) => { if (more)
            this.feedBench(); }); // the connectors get their real shape
    }
    /** Asks the embeddyn Lab that frames the studio; its answer comes back as a message with the same number. */
    askLab(what, more = {}) {
        const ask = crypto.randomUUID();
        return new Promise((resolve, reject) => {
            const done = () => { window.clearTimeout(timer); window.removeEventListener('message', answer); };
            const answer = (event) => {
                const data = event.data;
                if (event.source !== window.parent || data?.type !== 'embeddyn:answer' || data.ask !== ask)
                    return;
                done();
                if (data.error)
                    reject(new Error(data.error));
                else
                    resolve(data);
            };
            const timer = window.setTimeout(() => { done(); reject(new Error('The embeddyn Lab did not answer: reload its page once.')); }, 20000);
            window.addEventListener('message', answer);
            window.parent.postMessage({ type: `routecore:${what}`, ask, ...more }, '*');
        });
    }
    async openSpatialView() {
        if (this.benchMode)
            this.closeSpatialView();
        const model = this.workspace.models.find((value) => value.id === this.workspace.workspace.activeModelId);
        if (!model)
            return;
        if (!this.host.engine.document.wireOrder.length) {
            this.setStatus('Add wires first — the 3D harness is built from the document\u2019s wires.');
            return;
        }
        if (this.workspace.workspace.activeViewKind !== 'layout') {
            const layout = pageForView(this.workspace, model.id, 'layout');
            if (!layout)
                return;
            await this.switchView(model.id, layout.id, 'layout');
        }
        const document = this.host.engine.document;
        const previous = document.metadata?.spatialHarness;
        const state = createSpatialHarnessDocument(document, previous);
        if (!previous) {
            this.host.engine.execute('initialize 3D spatial harness', (draft) => {
                draft.metadata = { ...(draft.metadata || {}), spatialHarness: state };
            });
        }
        if (!this.spatialEditor) {
            this.spatialEditor = new SpatialHarnessEditor(byId('spatial-host'), {
                onChanged: (next, reason) => {
                    this.host.engine.execute(reason, (draft) => {
                        draft.metadata = { ...(draft.metadata || {}), spatialHarness: next };
                    });
                    this.renderSpatialInspector(byId('right-content'));
                },
                onSelectionChanged: (selection) => {
                    this.spatialSelection = selection;
                    this.renderSpatialInspector(byId('right-content'));
                },
            });
        }
        this.spatialSelection = { cableId: state.cableOrder[0] || null, pointIndex: null };
        this.spatialEditor.setState(state);
        this.spatialMode = true;
        this.host.setInputEnabled(false);
        byId('canvas-shell').dataset.spatial = 'true';
        byId('spatial-host').hidden = false;
        byId('tool-rail').hidden = true;
        this.feedSpatialHarnessData();
        this.renderViewTabs();
        this.renderBreadcrumb();
        this.renderInspector();
        this.updateCommandStates();
        this.setStatus('3D product fit-check editor · drag blue path control points to shape the harness.');
    }
    /** Pushes cable-group and connector data from the 2D document into the 3D harness editor. */
    feedSpatialHarnessData() {
        if (!this.spatialMode || !this.spatialEditor)
            return;
        const data = this.computeHarnessData(this.host.engine.document);
        this.spatialEditor.setHarnessData(data.cableGroups, data.connectorAnchors);
    }
    closeSpatialView() {
        this.host?.setInputEnabled(true);
        if (!this.spatialMode)
            return;
        this.spatialMode = false;
        this.benchMode = false;
        byId('bench-host').hidden = true;
        delete byId('canvas-shell').dataset.spatial;
        byId('spatial-host').hidden = true;
        byId('tool-rail').hidden = false;
        this.updateCommandStates();
    }
    /**
     * Derives the harness visual data from the 2D document: cable groups (wires
     * sharing a cable definition form a loom) and connector anchors (each
     * component a harness wire terminates on becomes a plug in the 3D view).
     */
    computeHarnessData(document) {
        const groups = new Map();
        for (const wire of document.wireOrder.map((id) => document.wires[id]).filter((wire) => Boolean(wire))) {
            const meta = wire.metadata || {};
            const key = typeof meta.cableDefinitionId === 'string' ? `def:${meta.cableDefinitionId}`
                : typeof meta.cableName === 'string' ? `name:${meta.cableName}`
                    : (wire.kind === 'cable-core' || wire.kind === 'bundle') ? 'unassigned' : null;
            if (!key)
                continue;
            const group = groups.get(key) || { key, name: typeof meta.cableName === 'string' ? meta.cableName : 'Unassigned harness', cableIds: new Set(), outerDiameterMm: typeof meta.outerDiameterMm === 'number' ? meta.outerDiameterMm : undefined };
            group.cableIds.add(wire.id);
            groups.set(key, group);
        }
        // Expand the groupKey per cable so the 3D editor can look every member up.
        const perCable = [];
        for (const group of [...groups.values()].filter((group) => group.cableIds.size >= 2)) {
            for (const cableId of group.cableIds) {
                perCable.push({ cableId, groupKey: group.key, groupName: group.name, coreCount: group.cableIds.size, outerDiameterMm: group.outerDiameterMm });
            }
        }
        // Connector anchors: components that at least one harness wire terminates on.
        const componentIds = new Set();
        for (const wire of document.wireOrder.map((id) => document.wires[id]).filter((wire) => Boolean(wire))) {
            for (const endpoint of [wire.source, wire.target]) {
                if (endpoint.kind === 'port')
                    componentIds.add(endpoint.componentId);
            }
        }
        const geometries = this.host.engine.geometries;
        const connectorAnchors = [];
        for (const componentId of componentIds) {
            const component = document.components[componentId];
            if (!component)
                continue;
            const geometry = geometries[componentId];
            const body = geometry?.worldBody;
            const center = body ? { x: body.x + body.width / 2, y: body.y + body.height / 2 } : component.position;
            // Direction: from the component toward the centroid of its wire endpoints.
            const endpoints = [];
            for (const wire of document.wireOrder.map((id) => document.wires[id]).filter((wire) => Boolean(wire))) {
                for (const endpoint of [wire.source, wire.target]) {
                    if (endpoint.kind === 'port' && endpoint.componentId === componentId) {
                        const portGeometry = geometry?.ports?.[endpoint.portId];
                        endpoints.push(portGeometry?.center || component.position);
                    }
                }
            }
            let direction = { x: 0, y: 0, z: -1 };
            if (endpoints.length) {
                const centroid = endpoints.reduce((acc, point) => ({ x: acc.x + point.x, y: acc.y + point.y }), { x: 0, y: 0 });
                const dx = centroid.x / endpoints.length - center.x;
                const dy = centroid.y / endpoints.length - center.y;
                const length = Math.hypot(dx, dy);
                direction = length > 1 ? { x: dx / length, y: 0, z: dy / length } : { x: 0, y: 0, z: -1 };
            }
            const portCount = Math.max(1, component.ports.length || 1);
            connectorAnchors.push({
                id: componentId,
                label: component.designator,
                position: { x: center.x, y: 0, z: center.y },
                direction,
                portCount,
                pitchMm: 2.54,
            });
        }
        return { cableGroups: perCable, connectorAnchors };
    }
    async addDrawingElement(kind) {
        const document = this.host.engine.document;
        const selectedComponents = this.host.engine.selection.items.filter((item) => item.kind === 'component').map((item) => item.id);
        let content = {};
        if (kind === 'leader-note') {
            const note = await this.modal.open({
                title: 'Leader note',
                subtitle: 'Manufacturing annotation',
                body: fieldRow('Note', '<textarea id="drawing-note" class="form-textarea">Inspect seal and terminal retention before release.</textarea>', { stacked: true }),
                confirmLabel: 'Add note',
                onConfirm: ({ body }) => {
                    const value = query('#drawing-note', body).value.trim();
                    if (!value)
                        throw new Error('A leader note requires text.');
                    return value;
                },
            });
            if (!note)
                return;
            content = { text: note, leaderX: -45, leaderY: 75 };
        }
        const defaults = {
            dimension: { x: 100, y: 70, width: 240, height: 40, query: selectedComponents.length >= 2 ? { fromEntityId: selectedComponents[0], toEntityId: selectedComponents[1] } : {} },
            'leader-note': { x: 420, y: 120, width: 230, height: 48 },
            'title-block': { x: 650, y: 610, width: 330, height: 95 },
            'bom-table': { x: 650, y: 60, width: 330, height: 240, query: { source: 'bom' } },
            'wire-schedule': { x: 650, y: 320, width: 330, height: 260, query: { source: 'wires' } },
            'cut-list': { x: 650, y: 60, width: 340, height: 260 },
            'connection-table': { x: 650, y: 340, width: 340, height: 260 },
            'continuity-table': { x: 650, y: 620, width: 340, height: 240 },
            'revision-table': { x: 1000, y: 60, width: 320, height: 220 },
            'tools-table': { x: 1000, y: 300, width: 320, height: 240 },
        };
        const isTools = kind === 'tools-table';
        const saveContent = isTools ? { ...content, title: 'TOOLS & FIXTURES' } : content;
        const saveKind = isTools ? 'custom' : kind;
        const saved = await this.api.put('/api/project/drawing-elements', {
            modelId: this.workspace.workspace.activeModelId,
            pageId: this.workspace.workspace.activePageId,
            kind: saveKind,
            ...defaults[kind],
            content: saveContent,
        });
        this.workspace.drawingElements = [...this.workspace.drawingElements, saved];
        this.host.setDrawingElements(this.workspace.drawingElements);
        this.renderInspector();
        toast('Drawing element added', kind === 'dimension' && selectedComponents.length >= 2 ? 'The dimension is linked to the selected components.' : 'The manufacturing view was updated.', 'success');
    }
    async assemblySyncDialog() {
        await this.saveNow(true);
        const preview = await this.api.post('/api/project/assembly-sync/preview', { assemblyModelId: this.workspace.workspace.activeModelId });
        const states = ['added', 'changed', 'detached', 'conflicted'];
        const body = `
      <div class="sync-summary">${states.map((state) => `<div class="sync-count ${state}"><strong>${preview.counts[state]}</strong><span>${state}</span></div>`).join('')}</div>
      <div class="callout${preview.counts.conflicted ? ' warning' : ' success'}">${preview.counts.conflicted ? 'Conflicts must be resolved in the plan or assembly before apply.' : 'The preview is stable and can be applied. Assembly-owned positions, routes, and appearance will be preserved.'}</div>
      <div class="table-scroll tall"><table class="data-table"><thead><tr><th>State</th><th>Entity</th><th>Explanation</th></tr></thead><tbody>${preview.details.map((detail) => `<tr><td><span class="sync-state ${detail.state}">${detail.state}</span></td><td class="mono">${escapeHtml(detail.entityKind)} · ${escapeHtml(detail.originEntityId)}</td><td>${escapeHtml(detail.explanation)}</td></tr>`).join('') || '<tr><td colspan="3" class="panel-empty">Assembly and project plan are synchronized.</td></tr>'}</tbody></table></div>`;
        const applied = await this.modal.open({
            title: 'Assembly synchronization review',
            subtitle: 'Added, changed, detached, and conflicted entities before apply',
            body,
            size: 'large',
            confirmLabel: preview.details.length ? 'Apply synchronization' : 'Close',
            onConfirm: async () => {
                if (!preview.details.length)
                    return null;
                if (preview.counts.conflicted)
                    throw new Error('Resolve conflicts before applying this synchronization.');
                return this.api.post('/api/project/assembly-sync/apply', { syncRecordId: preview.id });
            },
        });
        if (applied?.workspace) {
            this.workspace = applied.workspace;
            this.host.load(this.workspace.editor.document, this.workspace.workspace.viewportState);
            this.host.setTheme(this.theme === 'dark');
            this.host.setDrawingElements(this.workspace.drawingElements || []);
            this.renderAll();
            toast('Assembly synchronized', `${Object.values(preview.counts).reduce((sum, value) => sum + value, 0)} change${preview.details.length === 1 ? '' : 's'} reviewed and applied.`, 'success');
        }
    }
    async switchView(modelId, pageId, viewKind) {
        const leavingSpatial = this.spatialMode;
        this.closeSpatialView();
        if (modelId === this.workspace.workspace.activeModelId && pageId === this.workspace.workspace.activePageId && viewKind === this.workspace.workspace.activeViewKind) {
            if (leavingSpatial)
                this.renderAll();
            return;
        }
        await this.saveNow(true);
        this.setStatus('Switching editor projection…');
        const result = await this.api.post('/api/project/select-view', {
            modelId,
            pageId,
            viewKind,
            viewportState: {},
        });
        this.workspace.workspace = result.workspace;
        this.workspace.editor = result.editor;
        this.workspace.drawingElements = result.drawingElements;
        const [bom, revisions] = await Promise.all([
            this.api.get(`/api/project/bom?modelId=${encodeURIComponent(modelId)}`),
            this.api.get(`/api/project/revisions?modelId=${encodeURIComponent(modelId)}`),
        ]);
        this.workspace.bom = bom;
        this.workspace.revisions = revisions;
        this.saveRevision = 0;
        this.savedRevision = 0;
        this.host.load(result.editor.document, result.workspace.viewportState);
        this.host.setTheme(this.theme === 'dark');
        this.host.setDrawingElements(result.drawingElements);
        this.host.setNotes({});
        this.renderAll();
        void this.plant.refresh();
        document.title = `${this.workspace.meta.name} — ${APPLICATION_NAME}`;
        this.log('info', `Opened ${viewKind} view for ${modelId}.`);
        this.setStatus(`Opened ${viewKind} view.`, 'success');
    }
    setTool(tool) {
        if (tool === 'component' && !this.pendingPlacementId) {
            this.activateLibraryPlacement();
            return;
        }
        this.host.setTool(tool);
        document.querySelectorAll('[data-tool]').forEach((button) => button.classList.toggle('active', button.dataset.tool === tool));
    }
    activateLibraryPlacement() {
        this.activeLeftTab = 'library';
        this.updateTabButtons('[data-left-tab]', 'library', 'leftTab');
        if (!this.pendingPlacementId)
            this.pendingPlacementId = this.components[0]?.id || null;
        this.renderLeftPanel();
        if (!this.pendingPlacementId) {
            toast('Library is empty', 'Create a component definition first.', 'warning');
            void this.componentCreatorDialog();
            return;
        }
        this.setTool('component');
    }
    placePendingComponent(point) {
        const definition = this.components.find((item) => item.id === this.pendingPlacementId);
        if (!definition) {
            this.setStatus('Choose a component from the local library.', 'warning');
            this.activateLibraryPlacement();
            return;
        }
        const component = instantiateLibraryComponent(definition, point, this.host.engine.document, this.plant.namesInUse());
        this.host.engine.addComponent(component);
        this.host.select([{ kind: 'component', id: component.id }]);
        this.setStatus(`${component.designator} placed. Click again to place another or press V to return to Select.`, 'success');
    }
    placeLabel(point) {
        const label = createFreeLabel(point);
        this.host.engine.addLabel(label);
        this.host.select([{ kind: 'label', id: label.id }]);
        this.setTool('select');
    }
    updateCommandStates() {
        const primary = this.host?.engine.selection.primary;
        byId('undo').disabled = (this.spatialMode && !this.benchMode) || !this.host?.engine.canUndo;
        byId('redo').disabled = (this.spatialMode && !this.benchMode) || !this.host?.engine.canRedo;
        byId('rotate-selection').disabled = this.spatialMode || !this.host?.engine.selection.items.some((item) => item.kind === 'component');
        byId('tool-delete').disabled = this.spatialMode || !primary;
        byId('auto-route').disabled = this.spatialMode || Boolean(primary) && !this.host?.engine.selection.items.some((item) => item.kind === 'wire');
        for (const id of ['add-component', 'add-label', 'zoom-out', 'zoom-in', 'zoom-readout', 'toggle-grid', 'toggle-snap', 'tool-route']) {
            byId(id).disabled = this.spatialMode;
        }
    }
    updateDocumentStatus() {
        const revision = this.host?.engine.document.revision ?? this.workspace.editor.document.revision;
        byId('document-status').textContent = `Revision ${revision}`;
        if (this.host)
            byId('zoom-readout').textContent = `${this.host.zoomPercent}%`;
    }
    setBottomOpen(open) {
        this.bottomOpen = open;
        query('.editor-column').classList.toggle('bottom-closed', !open);
        byId('toggle-bottom').classList.toggle('active', open);
        if (open)
            void this.renderBottomPanel();
    }
    setStatus(message, kind = 'info') {
        const element = byId('status-message');
        element.textContent = message;
        element.dataset.kind = kind;
        if (kind === 'error')
            this.log('error', message);
    }
    log(kind, message) {
        this.outputLines.push({ time: new Date().toLocaleTimeString(), kind, message });
        if (this.outputLines.length > 500)
            this.outputLines.splice(0, this.outputLines.length - 500);
        if (this.activeBottomTab === 'output' && this.bottomOpen)
            void this.renderBottomPanel();
    }
    setSaveIndicator(state) {
        const indicator = byId('save-indicator');
        indicator.dataset.state = state === 'dirty' ? 'saving' : state;
        const label = query('.save-label', indicator);
        label.textContent = state === 'saved' ? 'Saved locally' : state === 'saving' ? 'Saving locally…' : state === 'dirty' ? 'Unsaved local changes' : 'Save failed';
    }
    saveNow(force = false) {
        const run = async () => {
            if (!this.host)
                return;
            if (!force && this.saveRevision === this.savedRevision)
                return;
            if (this.saveConflict)
                throw new Error('This drawing was changed elsewhere: choose which version to keep first.');
            this.setSaveIndicator('saving');
            const targetRevision = this.saveRevision;
            try {
                const selection = this.host.engine.selection.items;
                const result = await this.api.put('/api/project/document', {
                    modelId: this.workspace.workspace.activeModelId,
                    pageId: this.workspace.workspace.activePageId,
                    viewKind: this.workspace.workspace.activeViewKind,
                    document: this.host.engine.document,
                    baseContentHash: this.workspace.editor.contentHash,
                    viewportState: this.currentViewport,
                    selectedEntities: selection,
                    panelState: {
                        leftTab: this.activeLeftTab,
                        rightTab: this.activeRightTab,
                        bottomTab: this.activeBottomTab,
                        bottomOpen: this.bottomOpen,
                    },
                    reason: this.lastSaveReason,
                });
                this.workspace.editor.contentHash = result.contentHash;
                this.workspace.editor.updatedAt = result.savedAt;
                this.savedRevision = Math.max(this.savedRevision, targetRevision);
                this.setSaveIndicator(this.savedRevision === this.saveRevision ? 'saved' : 'dirty');
                if (result.changed)
                    this.log('info', `Saved document revision ${result.revision} to SQLite.`);
                if (result.changed && this.activeBottomTab === 'problems' && this.bottomOpen)
                    void this.renderBottomPanel();
                if (result.changed)
                    void this.plant.refresh();
            }
            catch (error) {
                this.setSaveIndicator('error');
                if (error instanceof ApiError && error.status === 409) {
                    this.saveConflict = true;
                    void this.resolveSaveConflict();
                    throw error;
                }
                // the server may be restarting: try again until it is there
                if (!(error instanceof ApiError))
                    window.setTimeout(() => void this.saveNow().catch(() => undefined), 3000);
                toast('Local save failed', errorMessage(error), 'error', 7000);
                this.log('error', `Save failed: ${errorMessage(error)}`);
                throw error;
            }
        };
        // Serialize saves so destructive or state-switching operations that await
        // saveNow(true) cannot overtake an autosave already in flight.
        const scheduled = this.saveChain.then(run, run);
        this.saveChain = scheduled.catch(() => undefined);
        return scheduled;
    }
    /** Somebody else saved this drawing: nothing is written until the person chooses one of the two versions. */
    async resolveSaveConflict() {
        const keep = await this.modal.open({
            title: 'This drawing was changed in another window or program',
            body: '<div class="callout warning">Your last changes here are not saved yet. Keep them, or load the other version. The version you do not choose stays in the History tab if it was saved.</div>',
            confirmLabel: 'Keep my version', cancelLabel: 'Load the other version', dismissible: false,
            onConfirm: () => true,
        });
        const { activeModelId, activePageId, activeViewKind } = this.workspace.workspace;
        const editor = await this.api.get(`/api/project/document?modelId=${encodeURIComponent(activeModelId || '')}&pageId=${encodeURIComponent(activePageId || '')}&viewKind=${encodeURIComponent(activeViewKind)}`);
        this.saveConflict = false;
        if (keep) {
            this.workspace.editor.contentHash = editor.contentHash;
            this.saveRevision += 1;
            await this.saveNow(true);
            return;
        }
        this.workspace.editor = editor;
        this.saveRevision = 0;
        this.savedRevision = 0;
        this.host.load(editor.document, this.currentViewport);
        this.renderAll();
        this.setSaveIndicator('saved');
    }
    async loadCabling() {
        try {
            this.cabling = cablingConfig((await this.api.get('/api/project/settings')).cabling);
        }
        catch (error) {
            this.log('error', `Could not read the cabling settings: ${errorMessage(error)}`);
        }
    }
    /** One entered value into conductors: an empty one is taken away. Returns why it was refused, if it was. */
    setCabling(wireIds, field, raw) {
        const value = raw.trim();
        let stored = value || null;
        if (value && field === 'size') {
            stored = parseSize(value);
            if (!stored)
                return `"${value}" is not a wire size: write 0.5, 0.5 mm² or AWG 20.`;
        }
        else if (value && field !== 'bundle') {
            stored = Number(value.replace(',', '.'));
            if (!(stored > 0) || !Number.isFinite(stored))
                return `"${value}" is not a number above zero.`;
        }
        const key = { size: 'sizeMm2', length: 'lengthMm', current: 'currentA', voltage: 'voltageV', fuse: 'fuseA', bundle: 'bundle' }[field];
        if (!key)
            return null;
        this.host.engine.execute('Edit cabling', (draft) => {
            for (const id of wireIds) {
                const wire = draft.wires[id];
                if (!wire)
                    continue;
                const metadata = { ...(wire.metadata || {}) };
                if (field === 'size')
                    delete metadata.gaugeAwg;
                if (stored === null)
                    delete metadata[key];
                else
                    metadata[key] = stored;
                wire.metadata = metadata;
            }
        });
        return null;
    }
    cablingFields(id, result, bundle) {
        const number = (value) => (value === null ? '' : String(Number(value.toFixed(3))));
        return [['size', sizeText(result.sizeMm2), 'mm² or AWG'], ['length', result.lengthFrom === 'entered' ? number(result.lengthMm) : '', result.lengthMm ? `${Math.round(result.lengthMm)} drawn` : 'mm'],
            ['current', number(result.currentA), 'A'], ['voltage', number(result.voltageV), 'V'], ['fuse', number(result.fuseA), 'A'], ['bundle', String(this.host.engine.document.wires[id]?.metadata?.bundle ?? ''), bundle]];
    }
    cablingStatus(result) {
        const { capacityA, currentA, fuseA, dropPercent, sizeMm2 } = result;
        const better = suggestSize(result, this.cabling);
        const over = capacityA !== null && ((currentA || 0) > capacityA || (fuseA || 0) > capacityA);
        const drops = dropPercent !== null && dropPercent > this.cabling.maximumDropPercent;
        if (over || drops)
            return { kind: 'bad', text: `${over ? 'too thin' : 'drop too high'}${better ? `: use ${sizeText(better)}` : ''}` };
        if (!sizeMm2)
            return { kind: 'open', text: better ? `needs ${sizeText(better)}` : 'no size' };
        return currentA ? { kind: 'ok', text: 'OK' } : { kind: 'open', text: 'no current' };
    }
    renderCablingPanel(root) {
        const document = this.host.engine.document;
        const { conductors, bundles } = computeCabling(document, this.cabling);
        const chosen = new Set(this.host.engine.selection.items.filter((item) => item.kind === 'wire').map((item) => item.id));
        const thick = new Map(bundles.map((bundle) => [bundle.name, bundle]));
        const fixed = (value, digits, unit = '') => (value === null ? '—' : `${value.toFixed(digits)}${unit}`);
        const active = window.document.activeElement;
        const focus = active?.dataset.cable ? `[data-cable="${CSS.escape(active.dataset.cable)}"][data-field="${active.dataset.field}"]` : null;
        const top = root.scrollTop;
        const rows = conductors.map((result) => {
            const wire = document.wires[result.wireId];
            const status = this.cablingStatus(result);
            const bundle = thick.get(result.bundle);
            return `<tr class="${chosen.has(result.wireId) ? 'selected' : ''}" data-net-wire="${escapeAttribute(result.wireId)}"><td><span class="wire-dot" style="background:${escapeAttribute(primaryPatternColor(wire.style.pattern))}"></span>${escapeHtml(wire.label || result.wireId)}</td><td>${escapeHtml(endpointLabel(wire, 'source', document))} → ${escapeHtml(endpointLabel(wire, 'target', document))}</td>${this.cablingFields(result.wireId, result, result.bundle).map(([field, value, hint]) => `<td><input class="cable-cell${field === 'bundle' ? ' wide' : ''}" data-cable="${escapeAttribute(result.wireId)}" data-field="${field}" aria-label="${field} of ${escapeAttribute(wire.label || result.wireId)}" value="${escapeAttribute(value)}" placeholder="${escapeAttribute(hint)}" /></td>`).join('')}<td>${fixed(result.capacityA, 1, ' A')}</td><td>${result.loadPercent === null ? '—' : `${Math.round(result.loadPercent)} %`}</td><td>${result.dropV === null ? '—' : `${result.dropV.toFixed(2)} V${result.dropPercent === null ? '' : ` · ${result.dropPercent.toFixed(1)} %`}`}</td><td>${result.cutLengthMm || '—'}</td><td>${fixed(bundle?.outerDiameterMm ?? null, 1, ' mm')}</td><td class="cable-${status.kind}">${escapeHtml(status.text)}</td></tr>`;
        }).join('');
        const setting = (id, label) => `<label>${label} <input class="cable-cell" data-cabling-setting="${id}" value="${this.cabling[id]}" /></label>`;
        root.innerHTML = conductors.length ? `
      <div class="cabling-bar">${setting('ambientC', 'Ambient °C')}${setting('insulationC', 'Insulation °C')}${setting('maximumDropPercent', 'Drop limit %')}${setting('slackPercent', 'Slack %')}${setting('endAllowanceMm', 'Ends mm')}${setting('mmPerUnit', 'mm per drawing unit')}
        <button class="secondary-button" data-cabling="suggest" title="Give every conductor that has a current or a fuse and is too thin, or has no size, the thinnest size that is enough">Choose sizes</button><button class="secondary-button" data-cabling="export">CSV</button>
        <span class="hint">${chosen.size > 1 ? `A value typed in a selected row goes to all ${chosen.size} selected wires.` : 'Select several wires to fill them in one step. Capacity is an estimate; the standard you work to decides.'}</span></div>
      <table class="data-table cabling-table"><thead><tr>${['Wire', 'From → to', 'Size', 'Length mm', 'Current A', 'Voltage V', 'Fuse A', 'Bundle', 'Carries', 'Load', 'Drop (both ways)', 'Cut mm', 'Bundle ⌀', 'Check'].map((name) => `<th>${name}</th>`).join('')}</tr></thead><tbody>${rows}</tbody></table>`
            : '<div class="panel-empty">No conductors yet. Draw wires from pin to pin, then give them sizes, lengths and currents here.</div>';
        root.scrollTop = top;
        if (focus)
            root.querySelector(focus)?.focus();
    }
    handleBottomChange(event) {
        const input = event.target;
        const setting = input.dataset.cablingSetting;
        if (setting) {
            this.cabling = cablingConfig({ ...this.cabling, [setting]: input.value.replace(',', '.') });
            const { setLengthStepMm: _step, ...stored } = this.cabling;
            void this.api.put('/api/project/settings', { cabling: stored }).catch((error) => toast('Cabling settings not saved', errorMessage(error), 'error'));
            void this.renderBottomPanel();
            return;
        }
        const id = input.dataset.cable;
        if (!id)
            return;
        const chosen = this.host.engine.selection.items.filter((item) => item.kind === 'wire').map((item) => item.id);
        const problem = this.setCabling(chosen.includes(id) ? chosen : [id], input.dataset.field || '', input.value);
        if (problem) {
            toast('Not entered', problem, 'warning');
            void this.renderBottomPanel();
        }
    }
    /** Enter goes to the same column of the next row, as in a spreadsheet. */
    handleBottomKey(event) {
        const input = event.target;
        if (event.key !== 'Enter' || !input.dataset?.cable)
            return;
        event.preventDefault();
        const next = input.closest('tr')?.[event.shiftKey ? 'previousElementSibling' : 'nextElementSibling']?.querySelector(`[data-field="${input.dataset.field}"]`) || null;
        const id = next?.dataset.cable;
        input.blur();
        if (id) {
            const cell = byId('bottom-content').querySelector(`[data-cable="${CSS.escape(id)}"][data-field="${input.dataset.field}"]`);
            cell?.focus();
            cell?.select();
        }
    }
    chooseSizes() {
        const { conductors } = computeCabling(this.host.engine.document, this.cabling);
        const sizes = new Map();
        let without = 0;
        for (const result of conductors) {
            const better = suggestSize(result, this.cabling);
            if (better && better > (result.sizeMm2 || 0))
                sizes.set(result.wireId, better);
            else if (!better && (result.currentA || result.fuseA))
                without += 1;
        }
        if (sizes.size)
            this.host.engine.execute('Choose wire sizes', (draft) => {
                for (const [id, size] of sizes) {
                    const metadata = { ...(draft.wires[id].metadata || {}), sizeMm2: size };
                    delete metadata.gaugeAwg;
                    draft.wires[id].metadata = metadata;
                }
            });
        toast(sizes.size ? `${sizes.size} wire sizes chosen` : 'No size to change', [sizes.size ? 'Undo takes them back.' : 'Conductors need a current or a fuse for this.', without ? `${without} need more than ${sizeText(120)}: split them or shorten the run.` : ''].filter(Boolean).join(' '), without ? 'warning' : 'info');
    }
    async checkpoint() {
        await this.saveNow(true);
        const result = await this.api.post('/api/project/checkpoint');
        if (result.integrity.ok) {
            toast('Checkpoint completed', 'SQLite WAL was flushed and database integrity is valid.', 'success');
            this.log('success', 'Project checkpoint and SQLite integrity check completed.');
            this.setStatus('Checkpoint completed.', 'success');
        }
        else {
            toast('Checkpoint warning', 'The database integrity check reported a problem.', 'warning');
        }
    }
    async newProjectDialog() {
        const defaultPath = this.workspace.path.replace(/[^/\\]+$/u, `New Harness${PROJECT_EXTENSION}`);
        const body = `
      <div class="form-grid">
        ${fieldRow('Project name', textControl('new-project-name', 'New Harness Project'))}
        ${fieldRow('File path', textControl('new-project-path', defaultPath, { className: 'form-control path-field' }), { stacked: true })}
        ${fieldRow('Organization', textControl('new-project-organization', this.workspace.meta.organization || ''))}
        ${fieldRow('Template', selectControl('new-project-template', 'starter', [
            { value: 'blank', label: 'Blank project' },
            { value: 'starter', label: 'Two connectors starter' },
            { value: 'sample', label: 'Demonstration harness' },
        ]))}
        ${fieldRow('Description', '<textarea id="new-project-description" class="form-textarea" placeholder="Project purpose and scope"></textarea>', { stacked: true })}
        <div class="callout">The project is a single local SQLite <strong>${PROJECT_EXTENSION}</strong> file. No account or cloud connection is created.</div>
      </div>`;
        const result = await this.modal.open({
            title: 'Create offline project',
            subtitle: 'Local SQLite project file',
            body,
            confirmLabel: 'Create project',
            onMount: ({ body: root }) => attachPathBrowser(root, '#new-project-path', { mode: 'save', extensions: [PROJECT_EXTENSION], start: this.workspace.path }),
            onConfirm: async ({ body: root }) => {
                const name = query('#new-project-name', root).value.trim();
                const path = query('#new-project-path', root).value.trim();
                if (!name)
                    throw new Error('Project name is required.');
                if (!path)
                    throw new Error('A local file path is required.');
                await this.saveNow(true);
                return this.api.post('/api/projects/new', {
                    name,
                    path,
                    organization: query('#new-project-organization', root).value.trim(),
                    description: query('#new-project-description', root).value.trim(),
                    template: query('#new-project-template', root).value,
                });
            },
        });
        if (result)
            await this.adoptWorkspace(result, 'Created new project.');
    }
    async openProjectDialog() {
        const recentRows = this.bootstrap.recentProjects.map((project) => `
      <button class="recent-project-row${project.missing ? ' missing' : ''}" data-recent-path="${escapeAttribute(project.path)}"${project.missing ? ' disabled' : ''}>
        <span class="recent-project-icon">${project.pinned ? '★' : '◇'}</span><span><strong>${escapeHtml(project.name)}</strong><small>${escapeHtml(project.path)}</small></span><time>${escapeHtml(formatDate(project.last_opened_at))}</time>
      </button>`).join('');
        const body = `
      <div class="form-grid">
        ${fieldRow('Project file', textControl('open-project-path', '', { placeholder: `/path/to/project${PROJECT_EXTENSION}`, className: 'form-control path-field' }), { stacked: true })}
        <div class="recent-project-list">${recentRows || '<div class="panel-empty">No recent projects.</div>'}</div>
        <div class="callout warning">The server can only open files accessible to the local operating-system account running RouteCore.</div>
      </div>`;
        const result = await this.modal.open({
            title: 'Open local project',
            subtitle: 'Select a recent project or enter an absolute path',
            body,
            confirmLabel: 'Open project',
            onMount: ({ body: root }) => {
                attachPathBrowser(root, '#open-project-path', { mode: 'file', extensions: [PROJECT_EXTENSION], start: this.workspace.path });
                root.querySelectorAll('[data-recent-path]').forEach((button) => button.addEventListener('click', () => {
                    query('#open-project-path', root).value = button.dataset.recentPath || '';
                    root.querySelectorAll('.recent-project-row').forEach((row) => row.classList.remove('selected'));
                    button.classList.add('selected');
                }));
            },
            onConfirm: async ({ body: root }) => {
                const path = query('#open-project-path', root).value.trim();
                if (!path)
                    throw new Error('Choose or enter a project file path.');
                await this.saveNow(true);
                return this.api.post('/api/projects/open', { path });
            },
        });
        if (result)
            await this.adoptWorkspace(result, 'Project opened.');
    }
    async adoptWorkspace(workspace, message) {
        this.closeSpatialView();
        this.workspace = workspace;
        const refresh = await this.api.get('/api/bootstrap');
        this.bootstrap = refresh;
        this.components = refresh.library.components;
        this.cables = refresh.library.cables;
        this.workspace = refresh.workspace;
        this.saveRevision = 0;
        this.savedRevision = 0;
        this.pendingPlacementId = null;
        this.commandLog = [];
        this.host.load(this.workspace.editor.document, this.workspace.workspace.viewportState);
        this.host.setTheme(this.theme === 'dark');
        this.host.setDrawingElements(this.workspace.drawingElements || []);
        this.saveConflict = false;
        await this.loadCabling();
        this.host.setNotes({});
        this.renderAll();
        void this.plant.refresh();
        document.title = `${this.workspace.meta.name} — ${APPLICATION_NAME}`;
        this.setSaveIndicator('saved');
        this.setStatus(message, 'success');
        this.log('success', `${message} ${this.workspace.path}`);
        toast(message, this.workspace.meta.name, 'success');
    }
    async projectPropertiesDialog() {
        const meta = this.workspace.meta;
        const body = `
      <div class="form-grid">
        ${fieldRow('Name', textControl('project-prop-name', String(meta.name || '')))}
        ${fieldRow('Organization', textControl('project-prop-org', String(meta.organization || '')))}
        ${fieldRow('Status', selectControl('project-prop-status', String(meta.status || 'active'), ['active', 'on-hold', 'released', 'archived']))}
        ${fieldRow('Length unit', selectControl('project-prop-length-unit', String(meta.defaultLengthUnit || 'mm'), ['mm', 'cm', 'm', 'in']))}
        ${fieldRow('Wire unit', selectControl('project-prop-wire-unit', String(meta.defaultWireUnit || 'mm'), ['mm', 'm', 'in', 'ft']))}
        ${fieldRow('Description', `<textarea id="project-prop-description" class="form-textarea">${escapeHtml(String(meta.description || ''))}</textarea>`, { stacked: true })}
        ${fieldRow('Project UUID', `<div class="readout path-field">${escapeHtml(String(meta.project_uuid || ''))}</div>`, { stacked: true })}
        ${fieldRow('File', `<div class="readout path-field">${escapeHtml(this.workspace.path)}</div>`, { stacked: true })}
      </div>`;
        const updated = await this.modal.open({
            title: 'Project properties',
            subtitle: 'Stored in the local project database',
            body,
            confirmLabel: 'Save properties',
            onConfirm: async ({ body: root }) => this.api.patch('/api/project/meta', {
                name: query('#project-prop-name', root).value.trim(),
                organization: query('#project-prop-org', root).value.trim(),
                status: query('#project-prop-status', root).value,
                defaultLengthUnit: query('#project-prop-length-unit', root).value,
                defaultWireUnit: query('#project-prop-wire-unit', root).value,
                description: query('#project-prop-description', root).value.trim(),
            }),
        });
        if (updated) {
            this.workspace.meta = updated;
            this.renderAll();
            document.title = `${String(updated.name)} — ${APPLICATION_NAME}`;
            toast('Project properties saved', '', 'success');
        }
    }
    async updateProjectMeta(values) {
        try {
            const updated = await this.api.patch('/api/project/meta', values);
            this.workspace.meta = updated;
            this.renderModelTabs();
            this.renderBreadcrumb();
            document.title = `${String(updated.name)} — ${APPLICATION_NAME}`;
            this.setStatus('Project metadata saved.', 'success');
        }
        catch (error) {
            toast('Metadata save failed', errorMessage(error), 'error');
        }
    }
    componentPinRow(index, data = {}) {
        return `<tr data-pin-row>
      <td><input class="pin-label" value="${escapeAttribute(data.label ?? String(index + 1))}" /></td>
      <td><input class="pin-function" value="${escapeAttribute(data.function ?? '')}" /></td>
      <td><select class="pin-side">${SIDES.map((side) => `<option${selected(data.side ?? (index % 2 ? 'east' : 'west'), side)}>${side}</option>`).join('')}</select></td>
      <td><select class="pin-electrical">${ELECTRICAL_CLASSES.map((value) => `<option${selected(data.electricalClass ?? 'unknown', value)}>${value}</option>`).join('')}</select></td>
      <td><input class="pin-max" type="number" min="1" value="${escapeAttribute(data.maximumConnections ?? 1)}" /></td>
      <td><button type="button" class="row-delete" data-pin-delete title="Remove pin">×</button></td>
    </tr>`;
    }
    collectCustomComponentInput(root) {
        const ports = [...root.querySelectorAll('[data-pin-row]')].map((row) => ({
            label: query('.pin-label', row).value.trim(),
            function: query('.pin-function', row).value.trim(),
            side: query('.pin-side', row).value,
            electricalClass: query('.pin-electrical', row).value,
            maximumConnections: Math.max(1, Number(query('.pin-max', row).value) || 1),
        }));
        return {
            name: query('#creator-name', root).value.trim(),
            designatorPrefix: query('#creator-prefix', root).value.trim().toUpperCase() || 'X',
            kind: query('#creator-kind', root).value,
            subtitle: query('#creator-subtitle', root).value.trim(),
            manufacturer: query('#creator-manufacturer', root).value.trim(),
            partNumber: query('#creator-part-number', root).value.trim(),
            category: query('#creator-category', root).value.trim() || 'custom',
            tags: query('#creator-tags', root).value.split(',').map((value) => value.trim()).filter(Boolean),
            mechanicalFootprints: {
                bodyWidthMm: Math.max(1, Number(query('#creator-body-width', root).value) || 24),
                bodyHeightMm: Math.max(1, Number(query('#creator-body-height', root).value) || 18),
                pinPitchMm: Math.max(0.1, Number(query('#creator-pin-pitch', root).value) || 2.54),
                rowSpacingMm: Math.max(0, Number(query('#creator-row-spacing', root).value) || 6),
            },
            ports,
        };
    }
    renderCreatorPreview(root) {
        const preview = queryOptional('#component-preview', root);
        if (!preview)
            return;
        try {
            const input = this.collectCustomComponentInput(root);
            const definition = buildCustomLibraryComponent(input);
            const summary = queryOptional('#component-creator-summary', root);
            if (summary)
                summary.textContent = `${input.ports.length} pins · ${new Set(input.ports.map((port) => port.side)).size} banks`;
            const document = createEmptyDocument('component-preview');
            const component = structuredClone(definition.component);
            component.position = { x: 40, y: 40 };
            document.components[component.id] = component;
            document.componentOrder.push(component.id);
            document.settings.grid.visible = true;
            const engine = new HarnessEditorEngine(document);
            preview.innerHTML = renderEditorSvg(engine.document, {
                geometries: engine.geometries,
                labelPlacements: [...engine.labelPlacements],
                theme: this.theme === 'dark' ? DEFAULT_DARK_THEME : DEFAULT_LIGHT_THEME,
                options: { showGrid: true, showPorts: true, showLabels: true, showRouteHandles: false, showDiagnostics: false, includeAccessibility: false },
            });
            const mechanical = queryOptional('#mechanical-preview', root);
            const footprints = component.metadata?.mechanicalFootprints;
            if (mechanical && footprints) {
                const renderSide = (label, pins) => {
                    const scale = Math.min(7, 150 / Math.max(footprints.bodyWidthMm, footprints.bodyHeightMm));
                    const width = footprints.bodyWidthMm * scale;
                    const height = footprints.bodyHeightMm * scale;
                    return `<div class="footprint-side"><strong>${label}</strong><svg viewBox="-90 -70 180 140" role="img" aria-label="${label} mechanical footprint"><rect x="${-width / 2}" y="${-height / 2}" width="${width}" height="${height}" rx="5" />${pins.map((pin) => `<g transform="translate(${pin.xMm * scale} ${pin.yMm * scale})"><circle r="5"/><text y="-8">${escapeHtml(pin.logicalPin)}</text></g>`).join('')}</svg></div>`;
                };
                mechanical.innerHTML = renderSide('Mate side', footprints.mateSide) + renderSide('Wire side', footprints.wireSide);
            }
        }
        catch (error) {
            preview.innerHTML = `<div class="panel-empty">${escapeHtml(errorMessage(error))}</div>`;
        }
    }
    async componentCreatorDialog() {
        const body = `
      <div class="modal-grid">
        <section class="modal-panel">
          <div class="modal-panel-title">Reusable component definition</div>
          <div class="modal-panel-body form-grid">
            ${fieldRow('Name', textControl('creator-name', 'Custom Connector'))}
            <div class="inline-fields">${fieldRow('Prefix', textControl('creator-prefix', 'J'))}${fieldRow('Kind', selectControl('creator-kind', 'connector', COMPONENT_KINDS))}</div>
            ${fieldRow('Subtitle', textControl('creator-subtitle', 'CUSTOM'))}
            ${fieldRow('Manufacturer', textControl('creator-manufacturer', ''))}
            ${fieldRow('Part number', textControl('creator-part-number', ''))}
            ${fieldRow('Category', textControl('creator-category', 'connector'))}
            ${fieldRow('Tags', textControl('creator-tags', 'custom, connector'), { stacked: true })}
          </div>
          <div class="modal-panel-title">Mechanical footprint (independent from schematic)</div>
          <div class="modal-panel-body form-grid">
            <div class="inline-fields">${fieldRow('Body width mm', textControl('creator-body-width', 24, { type: 'number', min: 1, step: 0.1 }))}${fieldRow('Body height mm', textControl('creator-body-height', 18, { type: 'number', min: 1, step: 0.1 }))}</div>
            <div class="inline-fields">${fieldRow('Pin pitch mm', textControl('creator-pin-pitch', 2.54, { type: 'number', min: 0.1, step: 0.01 }))}${fieldRow('Row spacing mm', textControl('creator-row-spacing', 6, { type: 'number', min: 0, step: 0.1 }))}</div>
          </div>
          <div class="modal-panel-title">Dynamic pin matrix <button type="button" class="mini-action" id="creator-add-pin">＋ Add pin</button></div>
          <div class="creator-presets"><span>Start with</span>${[2, 4, 8, 12].map((count) => `<button type="button" class="mini-action" data-pin-preset="${count}">${count} pins</button>`).join('')}<span id="component-creator-summary" class="creator-summary">4 pins · 2 banks</span></div>
          <div class="modal-panel-body table-scroll">
            <table class="data-table pin-editor-table"><thead><tr><th>Label</th><th>Function</th><th>Side</th><th>Electrical</th><th>Max</th><th></th></tr></thead><tbody id="creator-pin-body">
              ${[0, 1, 2, 3].map((index) => this.componentPinRow(index, { side: index < 2 ? 'west' : 'east' })).join('')}
            </tbody></table>
          </div>
        </section>
        <section class="modal-panel"><div class="modal-panel-title">Logical schematic symbol</div><div id="component-preview" class="preview-canvas"></div><div class="modal-panel-title">Mate-side / wire-side footprint</div><div id="mechanical-preview" class="mechanical-preview"></div><div class="modal-panel-body"><div class="callout">Logical port identities link both mechanical faces, while their coordinates and orientation remain independent from the schematic symbol.</div></div></section>
      </div>`;
        const saved = await this.modal.open({
            title: 'Component Creator',
            subtitle: 'Build a reusable offline library definition',
            body,
            size: 'large',
            confirmLabel: 'Save to local library',
            onMount: ({ body: root }) => {
                const refresh = debounce(() => this.renderCreatorPreview(root), 80);
                root.addEventListener('input', refresh);
                root.addEventListener('change', refresh);
                query('#creator-add-pin', root).addEventListener('click', () => {
                    const tbody = query('#creator-pin-body', root);
                    tbody.insertAdjacentHTML('beforeend', this.componentPinRow(tbody.rows.length));
                    this.renderCreatorPreview(root);
                });
                root.querySelectorAll('[data-pin-preset]').forEach((button) => button.addEventListener('click', () => {
                    const count = Math.max(1, Number(button.dataset.pinPreset) || 1);
                    const tbody = query('#creator-pin-body', root);
                    tbody.innerHTML = Array.from({ length: count }, (_, index) => this.componentPinRow(index, { side: index < Math.ceil(count / 2) ? 'west' : 'east' })).join('');
                    this.renderCreatorPreview(root);
                }));
                root.addEventListener('click', (event) => {
                    const button = event.target.closest('[data-pin-delete]');
                    if (button) {
                        button.closest('tr')?.remove();
                        this.renderCreatorPreview(root);
                    }
                });
                this.renderCreatorPreview(root);
            },
            onConfirm: async ({ body: root }) => {
                const input = this.collectCustomComponentInput(root);
                if (!input.name)
                    throw new Error('Component name is required.');
                if (!input.ports.length)
                    throw new Error('At least one pin is required.');
                if (input.ports.some((port) => !port.label))
                    throw new Error('Every pin requires a label.');
                const labels = new Set();
                for (const port of input.ports) {
                    if (labels.has(port.label))
                        throw new Error(`Pin label ${port.label} is duplicated.`);
                    labels.add(port.label);
                }
                const definition = buildCustomLibraryComponent(input);
                return this.api.put('/api/library/components', definition);
            },
        });
        if (saved) {
            this.components = [...this.components.filter((value) => value.id !== saved.id), saved].sort((a, b) => a.category.localeCompare(b.category) || a.name.localeCompare(b.name));
            this.pendingPlacementId = saved.id;
            this.activeLeftTab = 'library';
            this.updateTabButtons('[data-left-tab]', 'library', 'leftTab');
            this.renderLeftPanel();
            this.setTool('component');
            toast('Component saved', 'It is available in the local library and ready to place.', 'success');
        }
    }
    async editComponentPinsDialog(componentId) {
        const source = this.host.engine.document.components[componentId];
        if (!source)
            return;
        const body = `
      <div class="callout">Connected pins that are removed will detach their wire endpoint at its last visual location. Existing pin IDs are preserved for unchanged rows.</div>
      <div class="panel-toolbar"><button type="button" class="secondary-button" id="edit-pins-add">Add pin</button><button type="button" class="secondary-button" id="edit-pins-sort">Normalize order</button></div>
      <div class="table-scroll tall"><table class="data-table pin-editor-table"><thead><tr><th>Label</th><th>Function</th><th>Detail</th><th>Side</th><th>Electrical</th><th>Max</th><th></th></tr></thead><tbody id="edit-pins-body">${source.ports.map((port) => `
        <tr data-edit-pin-row data-port-id="${escapeAttribute(port.id)}"><td><input class="pin-label" value="${escapeAttribute(port.label)}" /></td><td><input class="pin-function" value="${escapeAttribute(port.function || '')}" /></td><td><input class="pin-detail" value="${escapeAttribute(port.detail || '')}" /></td><td><select class="pin-side">${SIDES.map((side) => `<option${selected(port.side, side)}>${side}</option>`).join('')}</select></td><td><select class="pin-electrical">${ELECTRICAL_CLASSES.map((value) => `<option${selected(port.electricalClass, value)}>${value}</option>`).join('')}</select></td><td><input class="pin-max" type="number" min="1" value="${port.connectionPolicy.maximumConnections}" /></td><td><button type="button" class="row-delete" data-edit-pin-delete>×</button></td></tr>`).join('')}</tbody></table></div>`;
        const changed = await this.modal.open({
            title: `Edit pin matrix — ${source.designator}`,
            subtitle: 'Dynamic component rebuild with stable port mapping',
            body,
            size: 'large',
            confirmLabel: 'Rebuild component',
            onMount: ({ body: root }) => {
                query('#edit-pins-add', root).addEventListener('click', () => {
                    const tbody = query('#edit-pins-body', root);
                    tbody.insertAdjacentHTML('beforeend', `<tr data-edit-pin-row><td><input class="pin-label" value="${tbody.rows.length + 1}" /></td><td><input class="pin-function" /></td><td><input class="pin-detail" /></td><td><select class="pin-side">${SIDES.map((side) => `<option>${side}</option>`).join('')}</select></td><td><select class="pin-electrical">${ELECTRICAL_CLASSES.map((value) => `<option>${value}</option>`).join('')}</select></td><td><input class="pin-max" type="number" min="1" value="1" /></td><td><button type="button" class="row-delete" data-edit-pin-delete>×</button></td></tr>`);
                });
                root.addEventListener('click', (event) => {
                    if (event.target.closest('[data-edit-pin-delete]'))
                        event.target.closest('tr')?.remove();
                });
                query('#edit-pins-sort', root).addEventListener('click', () => {
                    [...query('#edit-pins-body', root).rows]
                        .sort((a, b) => query('.pin-side', a).value.localeCompare(query('.pin-side', b).value) || query('.pin-label', a).value.localeCompare(query('.pin-label', b).value, undefined, { numeric: true }))
                        .forEach((row) => query('#edit-pins-body', root).append(row));
                });
            },
            onConfirm: ({ body: root }) => {
                const rows = [...root.querySelectorAll('[data-edit-pin-row]')];
                if (!rows.length)
                    throw new Error('A component requires at least one pin.');
                const nextPorts = rows.map((row, index) => ({
                    id: row.dataset.portId || `${source.id}:port:${createId('pin')}`,
                    label: query('.pin-label', row).value.trim() || String(index + 1),
                    function: query('.pin-function', row).value.trim(),
                    detail: query('.pin-detail', row).value.trim(),
                    side: query('.pin-side', row).value,
                    order: index,
                    visible: true,
                    electricalClass: query('.pin-electrical', row).value,
                    connectionPolicy: { maximumConnections: Math.max(1, Number(query('.pin-max', row).value) || 1), allowSelfConnection: false },
                }));
                this.host.engine.updateComponent(componentId, (component) => {
                    component.ports = nextPorts;
                    component.pinBanks = SIDES.map((side) => {
                        const ports = nextPorts.filter((port) => port.side === side);
                        if (!ports.length)
                            return null;
                        const old = component.pinBanks.find((bank) => bank.side === side);
                        const bank = old || { id: `${component.id}:bank:${side}`, side, portIds: [], flow: 'forward', rowGap: 2, edgePadding: 12, collapseEmpty: false };
                        bank.portIds = ports.map((port) => port.id);
                        ports.forEach((port, order) => { port.bankId = bank.id; port.order = order; });
                        return bank;
                    }).filter((bank) => Boolean(bank));
                }, { connectedPortRemoval: 'detach', reroute: 'full', reflowLabels: true });
                return true;
            },
        });
        if (changed)
            toast('Component rebuilt', 'Pins, banks, connected routes, and labels were recalculated.', 'success');
    }
    cableCoreRow(index, values = {}) {
        return `<tr data-cable-core-row><td><input class="core-label" value="${escapeAttribute(values.label || String(index + 1))}" /></td><td><input class="core-color" type="color" value="${escapeAttribute(values.color || ['#dc2626', '#111827', '#2563eb', '#f97316'][index % 4])}" /></td><td><input class="core-stripe" type="color" value="${escapeAttribute(values.stripe || '#ffffff')}" /></td><td><input class="core-awg" type="number" min="0" value="${escapeAttribute(values.gaugeAwg || 22)}" /></td><td><button type="button" class="row-delete" data-core-delete>×</button></td></tr>`;
    }
    async cableCreatorDialog() {
        const body = `
      <div class="modal-grid">
        <section class="modal-panel"><div class="modal-panel-title">Cable definition</div><div class="modal-panel-body form-grid">
          ${fieldRow('Name', textControl('cable-name', 'Custom cable'))}
          ${fieldRow('Manufacturer', textControl('cable-manufacturer', ''))}
          ${fieldRow('Part number', textControl('cable-part-number', ''))}
          ${fieldRow('Kind', selectControl('cable-kind', 'multi-core', ['multi-core', 'twisted-pair', 'shielded-twisted-pair', 'coaxial', 'ribbon']))}
          ${fieldRow('Outer diameter mm', textControl('cable-diameter', 6, { type: 'number', min: 0, step: 0.1 }))}
          ${fieldRow('Impedance Ω', textControl('cable-impedance', '', { type: 'number', min: 0, step: 1 }))}
          ${fieldRow('Shield construction', selectControl('cable-shield-kind', 'none', ['none', 'foil', 'braid', 'foil-and-braid']))}
          ${fieldRow('Drain conductor', `<input id="cable-drain" class="form-control" type="checkbox" />`)}
          ${fieldRow('Tags', textControl('cable-tags', 'custom, cable'))}
        </div></section>
        <section class="modal-panel"><div class="modal-panel-title">Cores <button type="button" class="mini-action" id="cable-add-core">＋ Add core</button></div><div class="creator-presets"><span>Core preset</span>${[2, 4, 8, 12].map((count) => `<button type="button" class="mini-action" data-core-preset="${count}">${count} core</button>`).join('')}<span id="cable-creator-summary" class="creator-summary">4 cores</span></div><div class="modal-panel-body table-scroll"><table class="data-table pin-editor-table"><thead><tr><th>Label</th><th>Color</th><th>Stripe</th><th>AWG</th><th></th></tr></thead><tbody id="cable-core-body">${[0, 1, 2, 3].map((index) => this.cableCoreRow(index)).join('')}</tbody></table></div><div class="modal-panel-body"><div id="cable-preview" class="cable-preview"></div></div></section>
        <section class="modal-panel cable-electrical-panel"><div class="modal-panel-title">Electrical construction validation</div><div class="creator-presets"><span>Color sequence</span>${Object.keys(CABLE_COLOR_SEQUENCES).map((name) => `<button type="button" class="mini-action" data-color-sequence="${name}">${name.toUpperCase()}</button>`).join('')}</div><div id="cable-validation" class="modal-panel-body validation-summary"></div></section>
      </div>`;
        const saved = await this.modal.open({
            title: 'Cable Creator',
            subtitle: 'Reusable local cable and core definition',
            body,
            size: 'large',
            confirmLabel: 'Save cable',
            onMount: ({ body: root }) => {
                const render = () => {
                    const preview = query('#cable-preview', root);
                    const rows = [...root.querySelectorAll('[data-cable-core-row]')];
                    preview.innerHTML = rows.map((row) => `<div><span style="--core:${escapeAttribute(query('.core-color', row).value)};--stripe:${escapeAttribute(query('.core-stripe', row).value)}"></span><strong>${escapeHtml(query('.core-label', row).value || 'CORE')}</strong><small>${escapeHtml(query('.core-awg', row).value)} AWG</small></div>`).join('');
                    query('#cable-creator-summary', root).textContent = `${rows.length} core${rows.length === 1 ? '' : 's'}`;
                    const kind = query('#cable-kind', root).value;
                    const shield = query('#cable-shield-kind', root).value;
                    const drain = query('#cable-drain', root).checked;
                    const impedance = Number(query('#cable-impedance', root).value);
                    const issues = [];
                    if ((kind === 'coaxial' || kind.includes('twisted-pair')) && !(impedance > 0))
                        issues.push('Specify a positive characteristic impedance.');
                    if (kind.includes('shielded') && shield === 'none')
                        issues.push('Shielded construction requires a shield type.');
                    if (drain && shield === 'none')
                        issues.push('A drain conductor requires a foil or braid shield.');
                    if (kind.includes('twisted-pair') && rows.length % 2)
                        issues.push('Twisted-pair construction requires an even core count.');
                    query('#cable-validation', root).innerHTML = issues.length
                        ? `<div class="callout warning"><strong>Check ${issues.length} item${issues.length === 1 ? '' : 's'}</strong><br>${issues.map(escapeHtml).join('<br>')}</div>`
                        : '<div class="callout success"><strong>Electrical validation passed</strong><br>Construction, shield, drain, impedance, and core count are consistent.</div>';
                };
                root.addEventListener('input', render);
                root.addEventListener('change', render);
                query('#cable-add-core', root).addEventListener('click', () => {
                    const tbody = query('#cable-core-body', root);
                    tbody.insertAdjacentHTML('beforeend', this.cableCoreRow(tbody.rows.length));
                    render();
                });
                root.querySelectorAll('[data-core-preset]').forEach((button) => button.addEventListener('click', () => {
                    const count = Math.max(1, Number(button.dataset.corePreset) || 1);
                    query('#cable-core-body', root).innerHTML = Array.from({ length: count }, (_, index) => this.cableCoreRow(index)).join('');
                    render();
                }));
                root.querySelectorAll('[data-color-sequence]').forEach((button) => button.addEventListener('click', () => {
                    const colors = CABLE_COLOR_SEQUENCES[button.dataset.colorSequence || 'iec'] || CABLE_COLOR_SEQUENCES.iec;
                    [...root.querySelectorAll('[data-cable-core-row]')].forEach((row, index) => {
                        query('.core-color', row).value = colors[index % colors.length];
                        query('.core-stripe', row).value = '#ffffff';
                    });
                    render();
                }));
                root.addEventListener('click', (event) => {
                    if (event.target.closest('[data-core-delete]')) {
                        event.target.closest('tr')?.remove();
                        render();
                    }
                });
                render();
            },
            onConfirm: async ({ body: root }) => {
                const name = query('#cable-name', root).value.trim();
                if (!name)
                    throw new Error('Cable name is required.');
                const coreRows = [...root.querySelectorAll('[data-cable-core-row]')];
                if (!coreRows.length)
                    throw new Error('At least one core is required.');
                const kind = query('#cable-kind', root).value;
                const shieldKind = query('#cable-shield-kind', root).value;
                const drain = query('#cable-drain', root).checked;
                const impedance = Number(query('#cable-impedance', root).value);
                const labels = coreRows.map((row) => query('.core-label', row).value.trim());
                if (new Set(labels).size !== labels.length)
                    throw new Error('Every cable core requires a unique label.');
                if (coreRows.some((row) => !(Number(query('.core-awg', row).value) > 0)))
                    throw new Error('Every cable core requires a positive AWG value.');
                if ((kind === 'coaxial' || kind.includes('twisted-pair')) && !(impedance > 0))
                    throw new Error('Coaxial and twisted-pair cables require a positive characteristic impedance.');
                if (kind.includes('shielded') && shieldKind === 'none')
                    throw new Error('Choose a shield construction for a shielded cable.');
                if (drain && shieldKind === 'none')
                    throw new Error('A drain conductor cannot exist without a shield.');
                if (kind.includes('twisted-pair') && coreRows.length % 2)
                    throw new Error('Twisted-pair cables require an even number of cores.');
                const item = {
                    id: createId('library-cable'),
                    name,
                    manufacturer: query('#cable-manufacturer', root).value.trim(),
                    partNumber: query('#cable-part-number', root).value.trim(),
                    tags: query('#cable-tags', root).value.split(',').map((value) => value.trim()).filter(Boolean),
                    definition: {
                        kind,
                        nominalOuterDiameterMm: Math.max(0, Number(query('#cable-diameter', root).value) || 0),
                        impedanceOhm: query('#cable-impedance', root).value ? Math.max(0, Number(query('#cable-impedance', root).value)) : undefined,
                        shield: shieldKind === 'none' ? undefined : { kind: shieldKind, drain },
                        cores: coreRows.map((row, index) => ({
                            id: `core-${index + 1}`,
                            label: query('.core-label', row).value.trim() || String(index + 1),
                            color: query('.core-color', row).value,
                            stripe: query('.core-stripe', row).value,
                            gaugeAwg: Math.max(0, Number(query('.core-awg', row).value) || 0),
                        })),
                    },
                    modifiedAt: new Date().toISOString(),
                };
                return this.api.put('/api/library/cables', item);
            },
        });
        if (saved) {
            this.cables = [...this.cables.filter((value) => value.id !== saved.id), saved].sort((a, b) => a.name.localeCompare(b.name));
            this.renderLeftPanel();
            toast('Cable saved', 'The definition is available offline in the local library.', 'success');
        }
    }
    async cableDetailsDialog(cable) {
        const selectedWireIds = this.host.engine.selection.items
            .filter((item) => item.kind === 'wire')
            .map((item) => item.id)
            .filter((id) => Boolean(this.host.engine.document.wires[id]));
        const body = `
      <div class="modal-grid cable-details-grid">
        <section class="modal-panel"><div class="modal-panel-title">Cable</div><div class="modal-panel-body form-grid">
          ${fieldRow('Name', `<div class="readout">${escapeHtml(cable.name)}</div>`)}
          ${fieldRow('Manufacturer', `<div class="readout">${escapeHtml(cable.manufacturer || '—')}</div>`)}
          ${fieldRow('Part number', `<div class="readout mono">${escapeHtml(cable.partNumber || '—')}</div>`)}
          ${fieldRow('Construction', `<div class="readout">${escapeHtml(cable.definition.kind)}</div>`)}
          ${fieldRow('Outer diameter', `<div class="readout">${formatNumber(Number(cable.definition.nominalOuterDiameterMm || 0), 2)} mm</div>`)}
          ${cable.definition.impedanceOhm ? fieldRow('Impedance', `<div class="readout">${formatNumber(cable.definition.impedanceOhm, 0)} Ω</div>`) : ''}
          <div class="callout${selectedWireIds.length ? ' success' : ''}">${selectedWireIds.length
            ? `${selectedWireIds.length} selected conductor${selectedWireIds.length === 1 ? '' : 's'} will receive the chosen core appearance and metadata.`
            : 'Select one or more conductors before opening this dialog to apply a core definition.'}</div>
        </div></section>
        <section class="modal-panel"><div class="modal-panel-title">Cores</div><div class="modal-panel-body cable-core-list">
          ${cable.definition.cores.map((core, index) => `
            <button type="button" class="cable-core-card" data-apply-core="${escapeAttribute(core.id)}"${selectedWireIds.length ? '' : ' disabled'}>
              <span class="cable-core-line" style="--core-color:${escapeAttribute(core.color)};--core-stripe:${escapeAttribute(core.stripe || core.color)}"></span>
              <span><strong>${escapeHtml(core.label)}</strong><small>${core.gaugeAwg != null ? `${formatNumber(core.gaugeAwg, 0)} AWG` : 'Gauge not specified'} · core ${index + 1}</small></span>
              <span class="core-apply-label">Apply</span>
            </button>`).join('')}
        </div></section>
      </div>`;
        await this.modal.open({
            title: cable.name,
            subtitle: 'Local cable-library definition',
            body,
            size: 'large',
            hideFooter: true,
            onMount: ({ body: root, close }) => {
                root.querySelectorAll('[data-apply-core]').forEach((button) => button.addEventListener('click', () => {
                    const core = cable.definition.cores.find((value) => value.id === button.dataset.applyCore);
                    if (!core)
                        return;
                    for (const wireId of selectedWireIds) {
                        this.host.engine.updateWire(wireId, (wire) => {
                            wire.kind = 'cable-core';
                            wire.style.pattern = core.stripe
                                ? { kind: 'stripe', base: core.color, stripe: core.stripe, stripeWidth: Math.max(1, wire.style.width * 0.32), repeat: 14 }
                                : { kind: 'solid', color: core.color };
                            wire.metadata = {
                                ...(wire.metadata || {}),
                                cableDefinitionId: cable.id,
                                cableName: cable.name,
                                cablePartNumber: cable.partNumber,
                                cableCoreId: core.id,
                                cableCoreLabel: core.label,
                                gaugeAwg: core.gaugeAwg,
                                crossSectionMm2: core.crossSectionMm2,
                            };
                        });
                    }
                    toast('Cable core applied', `${core.label} was assigned to ${selectedWireIds.length} conductor${selectedWireIds.length === 1 ? '' : 's'}.`, 'success');
                    close();
                }));
            },
        });
    }
    async bomDialog(existing) {
        const primary = this.host.engine.selection.primary;
        let entityKind = existing?.entityKind;
        let entityId = existing?.entityId;
        if (!existing && primary) {
            entityKind = primary.kind === 'wire' ? 'conductor' : primary.kind === 'label' ? 'annotation' : primary.kind === 'port' ? 'contact' : primary.kind;
            entityId = primary.kind === 'port' && typeof primary.subId === 'string' ? primary.subId : primary.id;
        }
        if (!entityKind || !entityId) {
            toast('Select an entity', 'Select a component, conductor, pin, or annotation before creating a BOM assignment.', 'warning');
            return;
        }
        const document = this.host.engine.document;
        const component = primary?.kind === 'component' ? document.components[primary.id] : undefined;
        const wire = primary?.kind === 'wire' ? document.wires[primary.id] : undefined;
        const defaultDescription = existing?.description || component?.labels.description || component?.labels.title || wire?.label || wire?.signal || '';
        const body = `
      <div class="form-grid">
        ${fieldRow('Entity', `<div class="readout mono">${escapeHtml(entityKind)} · ${escapeHtml(entityId)}</div>`, { stacked: true })}
        ${fieldRow('Role', selectControl('bom-role', existing?.role || 'primary', ['primary', 'housing', 'contact', 'seal', 'terminal', 'accessory', 'material', 'consumable']))}
        ${fieldRow('Manufacturer', textControl('bom-manufacturer', existing?.manufacturer || component?.labels.manufacturer || ''))}
        ${fieldRow('Part number', textControl('bom-part-number', existing?.partNumber || component?.labels.partNumber || ''))}
        ${fieldRow('Description', `<textarea id="bom-description" class="form-textarea">${escapeHtml(defaultDescription)}</textarea>`, { stacked: true })}
        <div class="inline-fields">
          ${fieldRow('Quantity', textControl('bom-quantity', existing?.quantity ?? 1, { type: 'number', min: 0, step: 0.01 }))}
          ${fieldRow('Unit', selectControl('bom-unit', existing?.unit || (entityKind === 'conductor' ? 'mm' : 'each'), ['each', 'mm', 'm', 'in', 'ft', 'g', 'kg', 'set']))}
        </div>
        ${fieldRow('Supplier', textControl('bom-supplier', existing?.supplier || ''))}
        ${fieldRow('Notes', `<textarea id="bom-notes" class="form-textarea">${escapeHtml(existing?.notes || '')}</textarea>`, { stacked: true })}
        ${existing ? '<div class="button-row start"><button type="button" class="danger-button" data-delete-bom>Delete assignment</button></div>' : ''}
      </div>`;
        const saved = await this.modal.open({
            title: existing ? 'Edit BOM assignment' : 'Add BOM assignment',
            subtitle: 'Project-local manufacturing data',
            body,
            confirmLabel: existing ? 'Save assignment' : 'Add assignment',
            onMount: ({ body: root, close }) => {
                queryOptional('[data-delete-bom]', root)?.addEventListener('click', async () => {
                    if (!existing)
                        return;
                    try {
                        await this.api.delete(`/api/project/bom/${encodeURIComponent(existing.id)}`);
                        this.workspace.bom = this.workspace.bom.filter((value) => value.id !== existing.id);
                        this.renderBom();
                        close();
                        toast('BOM assignment deleted', '', 'success');
                    }
                    catch (error) {
                        toast('Delete failed', errorMessage(error), 'error');
                    }
                });
            },
            onConfirm: async ({ body: root }) => this.api.put('/api/project/bom', {
                id: existing?.id,
                modelId: this.workspace.workspace.activeModelId,
                entityKind,
                entityId,
                role: query('#bom-role', root).value,
                manufacturer: query('#bom-manufacturer', root).value.trim(),
                partNumber: query('#bom-part-number', root).value.trim(),
                description: query('#bom-description', root).value.trim(),
                quantity: Math.max(0, Number(query('#bom-quantity', root).value) || 0),
                unit: query('#bom-unit', root).value,
                supplier: query('#bom-supplier', root).value.trim(),
                notes: query('#bom-notes', root).value.trim(),
                properties: existing?.properties || {},
            }),
        });
        if (saved) {
            this.workspace.bom = [...this.workspace.bom.filter((value) => value.id !== saved.id && !(value.entityKind === saved.entityKind && value.entityId === saved.entityId && value.role === saved.role)), saved]
                .sort((a, b) => `${a.entityKind}:${a.entityId}:${a.role}`.localeCompare(`${b.entityKind}:${b.entityId}:${b.role}`));
            this.renderLeftPanel();
            toast('BOM assignment saved', `${saved.partNumber || saved.description || saved.entityId}`, 'success');
        }
    }
    async createRevisionDialog() {
        await this.saveNow(true);
        const body = `
      <div class="form-grid">
        ${fieldRow('Name', textControl('revision-name', `Revision ${this.workspace.revisions.length + 1}`))}
        ${fieldRow('Lifecycle', selectControl('revision-lifecycle', 'draft', ['draft', 'review', 'released', 'obsolete']))}
        ${fieldRow('Message', '<textarea id="revision-message" class="form-textarea" placeholder="What changed and why"></textarea>', { stacked: true })}
        <div class="callout">The revision stores a complete immutable snapshot of the active model and can be restored later.</div>
      </div>`;
        const revision = await this.modal.open({
            title: 'Create revision',
            subtitle: 'Immutable local model snapshot',
            body,
            confirmLabel: 'Create revision',
            onConfirm: async ({ body: root }) => {
                const name = query('#revision-name', root).value.trim();
                if (!name)
                    throw new Error('Revision name is required.');
                return this.api.post('/api/project/revisions', {
                    modelId: this.workspace.workspace.activeModelId,
                    pageId: this.workspace.workspace.activePageId,
                    viewKind: this.workspace.workspace.activeViewKind,
                    name,
                    lifecycleState: query('#revision-lifecycle', root).value,
                    message: query('#revision-message', root).value.trim(),
                });
            },
        });
        if (revision) {
            this.workspace.revisions = [revision, ...this.workspace.revisions.filter((value) => value.id !== revision.id)];
            toast('Revision created', revision.name, 'success');
            this.log('success', `Created immutable revision ${revision.name}.`);
        }
    }
    async revisionsDialog() {
        const modelId = this.workspace.workspace.activeModelId;
        this.workspace.revisions = await this.api.get(`/api/project/revisions?modelId=${encodeURIComponent(modelId || '')}`);
        const renderRows = () => this.workspace.revisions.map((revision) => `
      <article class="revision-card">
        <div class="revision-main"><strong>${escapeHtml(revision.name)}</strong><small>${escapeHtml(revision.lifecycleState)} · ${escapeHtml(formatDate(revision.createdAt))}</small><p>${escapeHtml(revision.message || 'No revision note.')}</p></div>
        <div class="revision-metrics"><span>${Number(revision.validation.errors || 0)} errors</span><span>${Number(revision.validation.warnings || 0)} warnings</span><code>${escapeHtml(revision.contentHash.slice(0, 12))}</code></div>
        <button type="button" class="secondary-button" data-restore-revision="${escapeAttribute(revision.id)}">Restore</button>
      </article>`).join('') || '<div class="panel-empty">No revisions exist for this model.</div>';
        await this.modal.open({
            title: 'Model revisions',
            subtitle: 'Local immutable snapshots',
            body: `<div class="modal-toolbar"><button type="button" class="primary-button" data-create-revision>＋ Create revision</button></div><div class="revision-list">${renderRows()}</div>`,
            size: 'large',
            hideFooter: true,
            onMount: ({ body: root, close }) => {
                query('[data-create-revision]', root).addEventListener('click', () => {
                    close();
                    void this.createRevisionDialog().then(() => this.revisionsDialog());
                });
                root.querySelectorAll('[data-restore-revision]').forEach((button) => button.addEventListener('click', async () => {
                    const revision = this.workspace.revisions.find((value) => value.id === button.dataset.restoreRevision);
                    if (!revision)
                        return;
                    const confirmed = await this.modal.open({
                        title: `Restore ${revision.name}?`,
                        subtitle: 'The active document will be replaced by the snapshot',
                        body: '<div class="callout warning">Current edits are saved first. Restoring creates a new persisted editor state; the revision snapshot remains unchanged.</div>',
                        confirmLabel: 'Restore snapshot',
                        destructive: true,
                        onConfirm: () => true,
                    });
                    if (!confirmed)
                        return;
                    try {
                        await this.saveNow(true);
                        const response = await this.api.post(`/api/project/revisions/${encodeURIComponent(revision.id)}/restore`);
                        await this.adoptWorkspace(response.workspace, `Restored ${revision.name}.`);
                        close();
                    }
                    catch (error) {
                        toast('Restore failed', errorMessage(error), 'error');
                    }
                }));
            },
        });
    }
    async generateAssemblyDialog() {
        const document = this.host.engine.document;
        const selectedComponents = new Set(this.host.engine.selection.items.filter((item) => item.kind === 'component').map((item) => item.id));
        const selectedWires = new Set(this.host.engine.selection.items.filter((item) => item.kind === 'wire').map((item) => item.id));
        const useSelection = selectedComponents.size > 0;
        const body = `
      <div class="modal-grid">
        <section class="modal-panel"><div class="modal-panel-title">Assembly identity</div><div class="modal-panel-body form-grid">
          ${fieldRow('Name', textControl('assembly-name', `Assembly ${this.workspace.models.filter((model) => model.kind === 'assembly').length + 1}`))}
          ${fieldRow('Designator', textControl('assembly-designator', `ASM-${String(this.workspace.models.filter((model) => model.kind === 'assembly').length + 1).padStart(3, '0')}`))}
          ${fieldRow('Designator prefix', textControl('assembly-prefix', '', { placeholder: 'e.g. Rear- (qualified sub-harness names)' }))}
          ${fieldRow('Description', '<textarea id="assembly-description" class="form-textarea">Generated manufacturing assembly</textarea>', { stacked: true })}
          <div class="callout">Generation creates independent Layout and Schematic projections with stable origin mappings back to this Plan.</div>
        </div></section>
        <section class="modal-panel"><div class="modal-panel-title">Included topology</div><div class="modal-panel-body assembly-selection-list">
          <div class="selection-toolbar"><button type="button" class="mini-action" data-assembly-select="all">Select all</button><button type="button" class="mini-action" data-assembly-select="none">Clear</button><span id="assembly-selection-count"></span></div>
          ${document.componentOrder.map((id) => {
            const component = document.components[id];
            return `<label class="check-row"><input type="checkbox" data-assembly-component="${escapeAttribute(id)}"${checked(useSelection ? selectedComponents.has(id) : true)} /><span><strong>${escapeHtml(component.designator)}</strong><small>${escapeHtml(component.labels.title || component.kind)} · ${component.ports.length} ports</small></span></label>`;
        }).join('') || '<div class="panel-empty">No components exist.</div>'}
          <div id="assembly-selection-summary" class="assembly-wire-summary"></div>
        </div></section>
      </div>`;
        const result = await this.modal.open({
            title: 'Generate assembly',
            subtitle: 'Create manufacturing projections from Plan topology',
            body,
            size: 'large',
            confirmLabel: 'Generate assembly',
            onMount: ({ body: root }) => {
                const updateSummary = () => {
                    const componentIds = [...root.querySelectorAll('[data-assembly-component]:checked')].map((input) => input.dataset.assemblyComponent);
                    const included = new Set(componentIds);
                    const wireCount = document.wireOrder.filter((id) => {
                        if (selectedWires.has(id))
                            return true;
                        const wire = document.wires[id];
                        const sourceIncluded = wire.source.kind !== 'port' || included.has(wire.source.componentId);
                        const targetIncluded = wire.target.kind !== 'port' || included.has(wire.target.componentId);
                        return sourceIncluded && targetIncluded;
                    }).length;
                    query('#assembly-selection-count', root).textContent = `${componentIds.length}/${document.componentOrder.length} components`;
                    query('#assembly-selection-summary', root).innerHTML = `<strong>${componentIds.length} components · ${wireCount} conductors</strong><br />Connected conductors are included when both endpoints belong to the selection. Explicitly selected conductors remain included.`;
                };
                root.querySelectorAll('[data-assembly-select]').forEach((button) => button.addEventListener('click', () => {
                    const checkedValue = button.dataset.assemblySelect === 'all';
                    root.querySelectorAll('[data-assembly-component]').forEach((input) => { input.checked = checkedValue; });
                    updateSummary();
                }));
                root.addEventListener('change', (event) => {
                    if (event.target.matches('[data-assembly-component]'))
                        updateSummary();
                });
                updateSummary();
            },
            onConfirm: async ({ body: root }) => {
                await this.saveNow(true);
                const componentIds = [...root.querySelectorAll('[data-assembly-component]:checked')].map((input) => input.dataset.assemblyComponent);
                if (!componentIds.length)
                    throw new Error('Select at least one component.');
                const included = new Set(componentIds);
                const wireIds = document.wireOrder.filter((id) => {
                    if (selectedWires.has(id))
                        return true;
                    const wire = document.wires[id];
                    const sourceIncluded = wire.source.kind !== 'port' || included.has(wire.source.componentId);
                    const targetIncluded = wire.target.kind !== 'port' || included.has(wire.target.componentId);
                    return sourceIncluded && targetIncluded;
                });
                return this.api.post('/api/project/generate-assembly', {
                    sourceModelId: this.workspace.workspace.activeModelId,
                    sourcePageId: this.workspace.workspace.activePageId,
                    sourceViewKind: this.workspace.workspace.activeViewKind,
                    name: query('#assembly-name', root).value.trim(),
                    designator: query('#assembly-designator', root).value.trim(),
                    designatorPrefix: query('#assembly-prefix', root).value.trim(),
                    description: query('#assembly-description', root).value.trim(),
                    componentIds,
                    wireIds,
                });
            },
        });
        if (result)
            await this.adoptWorkspace(result, 'Assembly generated.');
    }
    async formboardDialog() {
        const modelId = this.workspace.workspace.activeModelId;
        if (!modelId) {
            toast('No model', 'Select a model to view its formboard.', 'warning');
            return;
        }
        const data = await this.api.get(`/api/project/formboard?modelId=${encodeURIComponent(modelId)}`);
        const config = data.config;
        const body = `
      <div class="callout"><strong>${data.totals.wireCount} wires · ${formatNumber(data.totals.routedLengthMm)} mm routed · ${formatNumber(data.totals.setLengthMm)} mm set · ${data.totals.bendCount} bends · ${data.totals.toScale}/${data.totals.wireCount} to scale</strong></div>
      <div class="form-table" style="max-height:280px;overflow:auto">
        <table class="data-table">
          <thead><tr><th>Wire</th><th>Signal</th><th>From</th><th>To</th><th>Routed</th><th>Set</th><th>Bends</th><th>State</th></tr></thead>
          <tbody>${data.wires.map((wire) => `<tr><td>${escapeHtml(wire.label)}</td><td>${escapeHtml(wire.signal || '—')}</td><td>${escapeHtml(wire.from)}</td><td>${escapeHtml(wire.to)}</td><td>${formatNumber(wire.routedLengthMm)}</td><td>${formatNumber(wire.setLengthMm)}</td><td>${wire.bendCount}</td><td>${escapeHtml(wire.status)}</td></tr>`).join('') || '<tr><td colspan="8">No wires.</td></tr>'}</tbody>
        </table>
      </div>
      <div class="form-grid" style="margin-top:12px">
        ${fieldRow('Panel rows', textControl('fb-rows', config.rows, { type: 'number', min: 1 }))}
        ${fieldRow('Panel columns', textControl('fb-columns', config.columns, { type: 'number', min: 1 }))}
        ${fieldRow('Panel width (mm)', textControl('fb-width', config.panelWidthMm, { type: 'number', min: 1 }))}
        ${fieldRow('Panel height (mm)', textControl('fb-height', config.panelHeightMm, { type: 'number', min: 1 }))}
        ${fieldRow('Min bend radius (mm)', textControl('fb-radius', config.bendRadiusMm, { type: 'number', min: 0 }))}
        ${fieldRow('Set length step (mm)', textControl('fb-step', config.setLengthStepMm, { type: 'number', min: 1 }))}
        ${fieldRow('Tolerance (ppm)', textControl('fb-tolerance', config.tolerancePpm, { type: 'number', min: 0 }))}
      </div>
      <div class="modal-actions" style="margin-top:12px"><button type="button" class="secondary-button" data-fb-export>Export formboard JSON…</button><button type="button" class="secondary-button" data-fb-export-pdf>Export formboard PDF…</button></div>`;
        await this.modal.open({
            title: 'Formboard',
            subtitle: 'To-scale wire sets for panel fabrication',
            body,
            size: 'large',
            confirmLabel: 'Save formboard settings',
            onMount: ({ body: root }) => {
                root.querySelector('[data-fb-export]')?.addEventListener('click', () => {
                    this.api.download('formboard-json', { modelId });
                    this.log('info', 'Formboard JSON export requested.');
                });
                root.querySelector('[data-fb-export-pdf]')?.addEventListener('click', () => {
                    this.api.download('formboard-pdf', { modelId });
                    this.log('info', 'Formboard PDF export requested (one page per panel).');
                });
            },
            onConfirm: async ({ body: root }) => {
                await this.api.put('/api/project/settings', { formboard: {
                        rows: Math.max(1, Math.round(Number(query('#fb-rows', root).value) || 1)),
                        columns: Math.max(1, Math.round(Number(query('#fb-columns', root).value) || 1)),
                        panelWidthMm: Math.max(1, Number(query('#fb-width', root).value) || 1),
                        panelHeightMm: Math.max(1, Number(query('#fb-height', root).value) || 1),
                        bendRadiusMm: Math.max(0, Number(query('#fb-radius', root).value) || 0),
                        setLengthStepMm: Math.max(1, Number(query('#fb-step', root).value) || 1),
                        tolerancePpm: Math.max(0, Number(query('#fb-tolerance', root).value) || 0),
                    } });
                toast('Formboard settings saved', 'Panel configuration stored in the project.', 'success');
            },
        });
    }
    async whereUsedDialog(initial = '') {
        const body = `
      <div class="form-grid">
        ${fieldRow('Search', textControl('whereused-query', initial, { placeholder: 'Designator, part number, label, or signal…' }))}
      </div>
      <div id="whereused-results" class="panel-body" style="margin-top:10px"><div class="panel-empty">Type a term to search every model.</div></div>`;
        await this.modal.open({
            title: 'Where used',
            subtitle: 'Find components, wires, and BOM items across the project',
            body,
            size: 'large',
            hideFooter: true,
            onMount: ({ body: root }) => {
                const input = query('#whereused-query', root);
                const target = query('#whereused-results', root);
                const run = debounce(async () => {
                    const term = input.value.trim();
                    if (!term) {
                        target.innerHTML = '<div class="panel-empty">Type a term to search every model.</div>';
                        return;
                    }
                    const data = await this.api.get(`/api/project/where-used?q=${encodeURIComponent(term)}`);
                    const total = data.components.length + data.wires.length + data.bomItems.length;
                    if (!total) {
                        target.innerHTML = `<div class="panel-empty">No matches for “${escapeHtml(term)}”.</div>`;
                        return;
                    }
                    target.innerHTML = `
            <div class="panel-section-header">Components <span class="count">${data.components.length}</span></div>
            <div class="data-table-wrap">${data.components.length ? `<table class="data-table"><thead><tr><th>Designator</th><th>Title</th><th>Match</th><th>Where</th></tr></thead><tbody>${data.components.map((c) => `<tr><td>${escapeHtml(c.designator)}</td><td>${escapeHtml(c.title || '—')}</td><td>${escapeHtml(c.matchedField)}</td><td>${escapeHtml(c.viewKind)}</td></tr>`).join('')}</tbody></table>` : '<div class="panel-empty">None.</div>'}</div>
            <div class="panel-section-header" style="margin-top:12px">Wires <span class="count">${data.wires.length}</span></div>
            <div class="data-table-wrap">${data.wires.length ? `<table class="data-table"><thead><tr><th>Label</th><th>Signal</th><th>Match</th><th>Where</th></tr></thead><tbody>${data.wires.map((w) => `<tr><td>${escapeHtml(w.label)}</td><td>${escapeHtml(w.signal || '—')}</td><td>${escapeHtml(w.matchedField)}</td><td>${escapeHtml(w.viewKind)}</td></tr>`).join('')}</tbody></table>` : '<div class="panel-empty">None.</div>'}</div>
            <div class="panel-section-header" style="margin-top:12px">BOM items <span class="count">${data.bomItems.length}</span></div>
            <div class="data-table-wrap">${data.bomItems.length ? `<table class="data-table"><thead><tr><th>Part</th><th>Description</th><th>Match</th><th>Entity</th></tr></thead><tbody>${data.bomItems.map((b) => `<tr><td>${escapeHtml(b.partNumber || '—')}</td><td>${escapeHtml(b.description || '—')}</td><td>${escapeHtml(b.matchedField)}</td><td>${escapeHtml(b.entityKind)}</td></tr>`).join('')}</tbody></table>` : '<div class="panel-empty">None.</div>'}</div>`;
                }, 220);
                input.addEventListener('input', () => { void run(); });
                void run();
            },
        });
    }
    async toolsDialog() {
        const modelId = this.workspace.workspace.activeModelId;
        if (!modelId) {
            toast('No model', 'Select a model to edit its tools.', 'warning');
            return;
        }
        const tools = await this.api.get(`/api/project/tools?modelId=${encodeURIComponent(modelId)}`);
        const body = `
      <form class="form-grid" id="tool-form">
        ${fieldRow('Name', textControl('tool-name', '', { placeholder: 'e.g. Crimp tool' }))}
        ${fieldRow('Kind', selectControl('tool-kind', 'tool', ['tool', 'fixture', 'equipment', 'consumable']))}
        ${fieldRow('Part number', textControl('tool-part', ''))}
        ${fieldRow('Quantity', textControl('tool-qty', 1, { type: 'number', min: 1 }))}
        ${fieldRow('Location', textControl('tool-location', '', { placeholder: 'Kit, shelf, station…' }))}
        ${fieldRow('Description', '<textarea id="tool-description" class="form-textarea"></textarea>', { stacked: true })}
      </form>
      <button type="submit" form="tool-form" class="primary-button" style="margin-top:10px">Save tool</button>
      <div id="tool-list" class="panel-body" style="margin-top:12px">${this.renderToolRows(tools)}</div>
      <div class="callout">Rows are keyed by name (one per model). Save upserts; delete removes the row. The “Tools & fixtures” drawing table mirrors this list.</div>`;
        const renderRows = (root, rows) => {
            query('#tool-list', root).innerHTML = this.renderToolRows(rows);
            root.querySelectorAll('[data-tool-delete]').forEach((button) => button.addEventListener('click', async () => {
                await this.api.delete(`/api/project/tools/${encodeURIComponent(button.dataset.toolDelete)}`);
                const next = rows.filter((row) => row.id !== button.dataset.toolDelete);
                renderRows(root, next);
                toast('Tool removed', '', 'success');
            }));
        };
        await this.modal.open({
            title: 'Tools & fixtures',
            subtitle: 'Manufacturing tooling for this model',
            body,
            size: 'large',
            hideFooter: true,
            onMount: ({ body: root }) => {
                renderRows(root, tools);
                query('#tool-form', root).addEventListener('submit', async (event) => {
                    event.preventDefault();
                    const saved = await this.api.put('/api/project/tools', {
                        modelId,
                        name: query('#tool-name', root).value.trim(),
                        kind: query('#tool-kind', root).value,
                        partNumber: query('#tool-part', root).value.trim(),
                        quantity: Math.max(1, Math.round(Number(query('#tool-qty', root).value) || 1)),
                        locationNote: query('#tool-location', root).value.trim(),
                        description: query('#tool-description', root).value.trim(),
                    });
                    const next = tools.map((row) => (row.name === saved.name ? saved : row)).includes(saved) ? tools : [...tools, saved];
                    renderRows(root, next);
                    query('#tool-name', root).value = '';
                    toast('Tool saved', saved.name, 'success');
                });
            },
        });
    }
    renderToolRows(tools) {
        if (!tools.length)
            return '<div class="panel-empty">No tools or fixtures recorded.</div>';
        return `<table class="data-table"><thead><tr><th>Name</th><th>Kind</th><th>P/N</th><th>Qty</th><th>Location</th><th></th></tr></thead><tbody>${tools.map((tool) => `<tr><td>${escapeHtml(tool.name)}</td><td>${escapeHtml(tool.kind)}</td><td>${escapeHtml(tool.partNumber || '—')}</td><td>${tool.quantity}</td><td>${escapeHtml(tool.locationNote || '—')}</td><td><button type="button" class="row-delete" data-tool-delete="${escapeAttribute(tool.id)}" title="Remove">×</button></td></tr>`).join('')}</tbody></table>`;
    }
    async partConfigDialog() {
        const modelId = this.workspace.workspace.activeModelId;
        if (!modelId) {
            toast('No model', 'Select a model to edit part configurations.', 'warning');
            return;
        }
        const configs = await this.api.get(`/api/project/part-configurations?modelId=${encodeURIComponent(modelId)}`);
        const document = this.host.engine.document;
        const body = `
      <form class="form-grid" id="pc-form">
        ${fieldRow('Entity kind', selectControl('pc-entity-kind', 'component', [{ value: 'component', label: 'component' }, { value: 'cable', label: 'cable' }]))}
        ${fieldRow('Entity (designator)', textControl('pc-entity-id', '', { placeholder: document.componentOrder[0] ? this.host.engine.document.components[document.componentOrder[0]].designator : '' }))}
        ${fieldRow('Configuration key', textControl('pc-key', '', { placeholder: 'e.g. 2x2, shielded' }))}
        ${fieldRow('Name', textControl('pc-name', ''))}
        ${fieldRow('Designation strategy', selectControl('pc-strategy', 'source', ['source', 'custom', 'sequential', 'alphabetical', 'grid']))}
        ${fieldRow('Grid rows', textControl('pc-grid-rows', 1, { type: 'number', min: 1 }))}
        ${fieldRow('Grid columns', textControl('pc-grid-columns', 1, { type: 'number', min: 1 }))}
        ${fieldRow('Default for entity', '<input id="pc-default" type="checkbox" />')}
        ${fieldRow('Description', '<textarea id="pc-description" class="form-textarea"></textarea>', { stacked: true })}
      </form>
      <button type="submit" form="pc-form" class="primary-button" style="margin-top:10px">Save configuration</button>
      <div id="pc-list" class="panel-body" style="margin-top:12px">${this.renderPartConfigRows(configs)}</div>
      <div class="callout">A part configuration names an accessory/variant recipe for a component or cable and how its instances are designated. One configuration per entity is marked default.</div>`;
        const renderRows = (root, rows) => {
            query('#pc-list', root).innerHTML = this.renderPartConfigRows(rows);
            root.querySelectorAll('[data-pc-delete]').forEach((button) => button.addEventListener('click', async () => {
                await this.api.delete(`/api/project/part-configurations/${encodeURIComponent(button.dataset.pcDelete)}`);
                renderRows(root, rows.filter((row) => row.id !== button.dataset.pcDelete));
                toast('Configuration removed', '', 'success');
            }));
        };
        await this.modal.open({
            title: 'Part configurations',
            subtitle: 'Named variants and designation strategies',
            body,
            size: 'large',
            hideFooter: true,
            onMount: ({ body: root }) => {
                renderRows(root, configs);
                query('#pc-form', root).addEventListener('submit', async (event) => {
                    event.preventDefault();
                    const saved = await this.api.put('/api/project/part-configurations', {
                        modelId,
                        entityKind: query('#pc-entity-kind', root).value,
                        entityId: query('#pc-entity-id', root).value.trim(),
                        configKey: query('#pc-key', root).value.trim(),
                        name: query('#pc-name', root).value.trim(),
                        designationStrategy: query('#pc-strategy', root).value,
                        gridRows: Math.max(1, Math.round(Number(query('#pc-grid-rows', root).value) || 1)),
                        gridColumns: Math.max(1, Math.round(Number(query('#pc-grid-columns', root).value) || 1)),
                        isDefault: query('#pc-default', root).checked,
                        description: query('#pc-description', root).value.trim(),
                    });
                    const next = configs.some((row) => row.id === saved.id) ? configs.map((row) => (row.id === saved.id ? saved : row)) : [...configs, saved];
                    renderRows(root, next);
                    query('#pc-key', root).value = '';
                    toast('Configuration saved', saved.name || saved.configKey, 'success');
                });
            },
        });
    }
    renderPartConfigRows(configs) {
        if (!configs.length)
            return '<div class="panel-empty">No part configurations recorded.</div>';
        return `<table class="data-table"><thead><tr><th>Entity</th><th>Key</th><th>Name</th><th>Strategy</th><th>Default</th><th></th></tr></thead><tbody>${configs.map((config) => `<tr><td>${escapeHtml(`${config.entityKind}:${config.entityId}`)}</td><td>${escapeHtml(config.configKey)}</td><td>${escapeHtml(config.name || '—')}</td><td>${escapeHtml(config.designationStrategy)}</td><td>${config.isDefault ? '●' : ''}</td><td><button type="button" class="row-delete" data-pc-delete="${escapeAttribute(config.id)}" title="Remove">×</button></td></tr>`).join('')}</tbody></table>`;
    }
    async revisionVisibilityDialog(elementId) {
        const element = (this.workspace.drawingElements || []).find((value) => value.id === elementId);
        if (!element)
            return;
        const modelId = this.workspace.workspace.activeModelId;
        if (!modelId) {
            toast('No model', 'Select a model first.', 'warning');
            return;
        }
        const revisions = this.workspace.revisions.length
            ? this.workspace.revisions
            : await this.api.get(`/api/project/revisions?modelId=${encodeURIComponent(modelId)}`);
        const previouslyExcluded = new Set(Array.isArray(element.content?.excludedRevisionIds) ? element.content.excludedRevisionIds : []);
        const body = `
      <div class="callout">Unchecked revisions are omitted from this table and its exports.</div>
      <div class="form-table" style="max-height:300px;overflow:auto">
        <table class="data-table">
          <thead><tr><th></th><th>Rev</th><th>Name</th><th>State</th></tr></thead>
          <tbody>${revisions.map((revision) => `<tr><td><input type="checkbox" data-revision-id="${escapeAttribute(revision.id)}" ${previouslyExcluded.has(revision.id) ? '' : 'checked'} /></td><td>${escapeHtml(revision.name)}</td><td>${escapeHtml(revision.message || '—')}</td><td>${escapeHtml(revision.lifecycleState)}</td></tr>`).join('') || '<tr><td colspan="4">No revisions for this model.</td></tr>'}</tbody>
        </table>
      </div>`;
        await this.modal.open({
            title: 'Revision table rows',
            subtitle: 'Per-row include/exclude for the selected revision table',
            body,
            size: 'normal',
            confirmLabel: 'Apply',
            onConfirm: async ({ body: root }) => {
                const excluded = [];
                for (const checkbox of root.querySelectorAll('input[type="checkbox"][data-revision-id]')) {
                    if (!checkbox.checked)
                        excluded.push(checkbox.dataset.revisionId || '');
                }
                const saved = await this.api.put('/api/project/drawing-elements', {
                    id: element.id,
                    modelId,
                    kind: element.kind,
                    x: element.x,
                    y: element.y,
                    width: element.width,
                    height: element.height,
                    rotation: element.rotation || 0,
                    locked: element.locked || false,
                    query: element.query || {},
                    style: element.style || {},
                    content: { ...element.content, excludedRevisionIds: excluded },
                });
                this.workspace.drawingElements = (this.workspace.drawingElements || []).map((value) => (value.id === element.id ? saved : value));
                this.host.setDrawingElements(this.workspace.drawingElements);
                this.renderInspector();
                toast('Revision rows updated', excluded.length ? `${excluded.length} revision(s) hidden from the table.` : 'All revisions shown.', 'success');
            },
        });
    }
    async whereUsedFromSelection() {
        const primary = this.host.engine.selection.items[0];
        const document = this.host.engine.document;
        let initial = '';
        if (primary?.kind === 'component')
            initial = document.components[primary.id]?.designator || '';
        else if (primary?.kind === 'wire')
            initial = document.wires[primary.id]?.label || '';
        await this.whereUsedDialog(initial);
    }
    async destinationDialog(wireId, end) {
        const document = this.host.engine.document;
        const wire = document.wires[wireId];
        if (!wire)
            return;
        const current = wire[end];
        const opposite = wire[end === 'source' ? 'target' : 'source'];
        // Port occupancy: count wires already attached to each port.
        const usage = new Map();
        const bump = (endpoint) => { if (endpoint.kind === 'port')
            usage.set(`${endpoint.componentId}:${endpoint.portId}`, (usage.get(`${endpoint.componentId}:${endpoint.portId}`) || 0) + 1); };
        for (const id of document.wireOrder) {
            const w = document.wires[id];
            if (id !== wireId) {
                bump(w.source);
                bump(w.target);
            }
        }
        const rows = [];
        for (const componentId of document.componentOrder) {
            const component = document.components[componentId];
            for (const port of component.ports || []) {
                rows.push({
                    componentId,
                    portId: port.id,
                    designator: component.designator,
                    portLabel: port.label,
                    function: port.function || '',
                    title: component.labels?.title || component.kind,
                    used: usage.get(`${componentId}:${port.id}`) || 0,
                    max: port.connectionPolicy?.maximumConnections ?? 1,
                });
            }
        }
        let selectedRow = null;
        let freeRequested = false;
        const body = `
      <div class="form-grid">${fieldRow('Endpoint to change', selectControl('dst-end', end, [{ value: 'source', label: 'Source' }, { value: 'target', label: 'Target' }]))}</div>
      <div class="callout">Current: <strong>${escapeHtml(endpointLabel(wire, end, document))}</strong> — type a designator, pin, function, or title, then pick a destination.</div>
      <input id="dst-search" class="form-control" type="text" placeholder="Filter ports… e.g. J2, VBAT, 1" style="margin-top:10px" />
      <div id="dst-list" class="panel-body" style="margin-top:10px;max-height:320px;overflow:auto"></div>
      <div class="button-row" style="margin-top:10px"><button type="button" class="secondary-button" id="dst-free">Detach to free end</button></div>`;
        await this.modal.open({
            title: `Connect ${escapeHtml(wire.label || wire.id)} — choose destination`,
            subtitle: 'Type-to-connect re-targets one endpoint of the wire',
            body,
            size: 'large',
            confirmLabel: 'Connect',
            onMount: ({ body: root }) => {
                const search = query('#dst-search', root);
                const list = query('#dst-list', root);
                const render = (term = '') => {
                    const needle = term.trim().toLowerCase();
                    const matches = rows.filter((row) => {
                        const otherIsHere = opposite.kind === 'port' && opposite.componentId === row.componentId && opposite.portId === row.portId;
                        if (otherIsHere)
                            return false;
                        if (!needle)
                            return true;
                        return [row.designator, row.portLabel, row.function, row.title, `${row.designator}.${row.portLabel}`]
                            .some((value) => value.toLowerCase().includes(needle));
                    });
                    if (!matches.length) {
                        list.innerHTML = '<div class="panel-empty">No ports match.</div>';
                        return;
                    }
                    list.innerHTML = matches.map((row) => {
                        const isCurrent = current.kind === 'port' && current.componentId === row.componentId && current.portId === row.portId;
                        const full = row.used >= row.max && !isCurrent;
                        const selectedRow2 = selectedRow && selectedRow.componentId === row.componentId && selectedRow.portId === row.portId;
                        return `<label class="check-row"${full ? ' title="Port is at capacity"' : ''} style="${full ? 'opacity:0.45' : ''}"><input type="radio" name="dst-port" value="${escapeAttribute(`${row.componentId}|${row.portId}`)}"${selectedRow2 ? ' checked' : ''}${full ? ' disabled' : ''} /><span><strong>${escapeHtml(`${row.designator}.${row.portLabel}`)}</strong>${row.function ? `<small>${escapeHtml(row.function)}</small>` : ''} · ${escapeHtml(row.title)} · ${row.used}/${row.max} connected${isCurrent ? ' · <em>current</em>' : ''}</span></label>`;
                    }).join('');
                };
                render();
                search.addEventListener('input', () => render(search.value));
                root.addEventListener('change', (event) => {
                    const input = event.target;
                    if (input.name === 'dst-port' && input.value) {
                        const [componentId, portId] = input.value.split('|');
                        selectedRow = { componentId, portId };
                        freeRequested = false;
                    }
                    if (input.id === 'dst-end')
                        selectedRow = null;
                });
                query('#dst-free', root).addEventListener('click', () => { freeRequested = true; selectedRow = null; });
            },
            onConfirm: ({ body: root }) => {
                const nextEnd = query('#dst-end', root).value;
                if (!selectedRow && !freeRequested)
                    throw new Error('Pick a destination port or choose "Detach to free end".');
                const point = current.kind === 'port'
                    ? this.host.engine.geometries[current.componentId]?.ports[current.portId]?.center || { x: 0, y: 0 }
                    : 'point' in current ? current.point : { x: 0, y: 0 };
                const endpoint = selectedRow
                    ? { kind: 'port', componentId: selectedRow.componentId, portId: selectedRow.portId }
                    : { kind: 'free', point };
                void root;
                return { end: nextEnd, endpoint };
            },
        }).then((result) => {
            if (!result)
                return;
            try {
                this.host.engine.reconnectWireEndpoint(wireId, result.end, result.endpoint);
                this.host.engine.autoRoute([wireId]);
                const updated = this.host.engine.document.wires[wireId];
                toast('Endpoint connected', `Now: ${endpointLabel(updated, result.end, this.host.engine.document)}`, 'success');
            }
            catch (error) {
                toast('Reconnect failed', errorMessage(error), 'error');
            }
        });
    }
    downloadExport(format) {
        this.api.download(format, {
            modelId: this.workspace.workspace.activeModelId,
            pageId: this.workspace.workspace.activePageId,
            viewKind: this.workspace.workspace.activeViewKind,
            showGrid: this.host.engine.document.settings.grid.visible,
            showDiagnostics: true,
        });
        const definition = this.exports.find((value) => value.id === format);
        this.log('info', `Export requested: ${definition?.label || format}.`);
        this.setStatus(`Generating ${definition?.label || format} locally…`, 'info');
    }
    async exportsDialog() {
        if (!this.exports.length)
            this.exports = await this.api.get('/api/exports');
        const body = `<div class="export-grid">${this.exports.map((item) => `
      <button type="button" class="export-card" data-export-format="${escapeAttribute(item.id)}">
        <span class="export-icon">${item.extension.toUpperCase()}</span>
        <span><strong>${escapeHtml(item.label)}</strong><small>${escapeHtml(item.description || `${item.mediaType} · .${item.extension}`)}</small></span>
        <span class="export-action">Export</span>
      </button>`).join('')}</div>
      <div class="callout">Exports are generated from the active SQLite project and editor projection on the local loopback server.</div>`;
        await this.modal.open({
            title: 'Export project data',
            subtitle: 'Local engineering and manufacturing outputs',
            body,
            size: 'large',
            hideFooter: true,
            onMount: ({ body: root, close }) => {
                root.querySelectorAll('[data-export-format]').forEach((button) => button.addEventListener('click', () => {
                    this.downloadExport(button.dataset.exportFormat);
                    close();
                }));
            },
        });
    }
    /** Design-rule findings of the saved model, under the editor's own issues in the Problems tab. */
    async renderDesignRuleFindings(root) {
        const modelId = this.workspace.workspace.activeModelId || '';
        let report;
        try {
            report = await this.api.get(`/api/project/validation?modelId=${encodeURIComponent(modelId)}`);
        }
        catch (error) {
            this.log('error', `Could not run the design rules: ${errorMessage(error)}`);
            return;
        }
        if (this.activeBottomTab !== 'problems')
            return;
        this.designRuleFindings = report.findings.filter((finding) => finding.group !== 'geometry');
        if (!this.designRuleFindings.length)
            return;
        const summary = report.summary;
        root.querySelector('.design-rule-findings')?.remove(); // two renders may overlap: the later one wins
        const section = document.createElement('div');
        section.className = 'design-rule-findings';
        section.innerHTML = `
      <div class="panel-subtitle">Design rules (saved model): ${summary.error + summary.blocker} errors, ${summary.warning} warnings, ${summary.info} notes, ${summary.waived} waived</div>
      <table class="data-table"><thead><tr><th>Severity</th><th>Rule</th><th>Message</th><th>Entities</th><th></th></tr></thead><tbody>${this.designRuleFindings.map((finding) => `
        <tr class="problem-row" data-finding="${escapeAttribute(finding.fingerprint)}"><td class="severity-${escapeAttribute(finding.waived ? 'info' : finding.severity === 'blocker' ? 'error' : finding.severity)}">${escapeHtml(finding.waived ? 'WAIVED' : finding.severity.toUpperCase())}</td><td class="mono" title="${escapeAttribute(finding.title)}">${escapeHtml(finding.ruleId)}</td><td>${escapeHtml(finding.message)}${finding.waived && finding.waiverReason ? ` <em>(${escapeHtml(finding.waiverReason)})</em>` : ''}</td><td class="mono">${escapeHtml(finding.entities.slice(0, 8).map((entity) => this.entityName(entity.id)).join(', '))}${finding.entities.length > 8 ? ` +${finding.entities.length - 8}` : ''}</td><td><button class="btn btn-ghost btn-small" data-waive="${escapeAttribute(finding.fingerprint)}" data-waived="${finding.waived ? '1' : ''}">${finding.waived ? 'Unwaive' : 'Waive'}</button></td></tr>`).join('')}</tbody></table>`;
        if (root.querySelector('.success-panel'))
            root.innerHTML = '';
        root.append(section);
    }
    /** A name a person reads for an entity id: the designator, designator.pin, or the conductor's label. */
    entityName(id) {
        const document = this.host.engine.document;
        const component = document.components[id];
        if (component)
            return component.designator || id;
        const wire = document.wires[id];
        if (wire)
            return wire.label || wire.signal || `wire ${document.wireOrder.indexOf(id) + 1}`;
        for (const componentId of document.componentOrder) {
            const port = document.components[componentId]?.ports.find((candidate) => candidate.id === id);
            if (port)
                return `${document.components[componentId]?.designator || componentId}.${port.label || id}`;
        }
        return id;
    }
    async toggleWaiver(fingerprint, waived) {
        let reason = '';
        if (!waived) {
            const answer = await this.modal.open({
                title: 'Waive this finding', size: 'small', confirmLabel: 'Waive',
                body: fieldRow('Reason (kept in the project and shown in the validation export)', '<input id="waiver-reason" class="form-control" />', { stacked: true }),
                onConfirm: (context) => context.root.querySelector('#waiver-reason').value,
            });
            if (answer === undefined)
                return;
            reason = answer;
        }
        await this.api.put('/api/project/design-rules/waiver', { fingerprint, reason, remove: waived });
        await this.renderBottomPanel();
    }
    async importWiringDialog() {
        const formats = await this.api.get('/api/imports');
        const body = `
      <div class="form-grid">
        ${fieldRow('File', `<input id="import-wiring-file" class="form-control" type="file" accept="${escapeAttribute(formats.flatMap((format) => format.extensions.map((extension) => `.${extension}`)).join(','))}" />`, { stacked: true })}
        ${fieldRow('Format', `<select id="import-wiring-format" class="form-control"><option value="">Detect from the file</option>${formats.map((format) => `<option value="${escapeAttribute(format.id)}">${escapeHtml(format.label)}</option>`).join('')}</select>`, { stacked: true })}
        ${fieldRow('Into', '<select id="import-wiring-target" class="form-control"><option value="current">The open model (one undoable change)</option><option value="new">A new project</option></select>', { stacked: true })}
        <div class="callout">Wiring schedules (CSV: From, From pin, To, To pin, Signal, Colour), KiCad netlists, WireViz files and neutral netlists. The file is read and checked first; you see what it holds before anything is written.</div>
      </div>`;
        const staged = await this.modal.open({
            title: 'Import wiring data',
            subtitle: 'Step 1 of 2: read and check',
            body,
            confirmLabel: 'Check file',
            onConfirm: async ({ body: root }) => {
                const file = query('#import-wiring-file', root).files?.[0];
                if (!file)
                    throw new Error('Choose a file.');
                const text = await file.text();
                const format = query('#import-wiring-format', root).value;
                const target = query('#import-wiring-target', root).value;
                const preview = await this.api.post('/api/import/preview', { text, filename: file.name, format: format || undefined });
                return { text, filename: file.name, format: preview.format, target, preview };
            },
        });
        if (!staged)
            return;
        const { preview } = staged;
        const committed = await this.modal.open({
            title: 'Import wiring data',
            subtitle: `Step 2 of 2: ${staged.filename} (${preview.format})`,
            body: `
        <div class="metrics-grid"><div><strong>${preview.summary.components}</strong><span>components</span></div><div><strong>${preview.summary.pins}</strong><span>pins</span></div><div><strong>${preview.summary.wires}</strong><span>conductors</span></div></div>
        ${preview.summary.skipped ? `<div class="callout warning">${preview.summary.skipped} conductors cannot be placed and are skipped.</div>` : ''}
        ${preview.warnings.length ? `<div class="callout warning"><strong>${preview.warnings.length} remarks</strong><br />${preview.warnings.slice(0, 12).map(escapeHtml).join('<br />')}${preview.warnings.length > 12 ? '<br />…' : ''}</div>` : '<div class="callout">The file was read without remarks.</div>'}
        <div class="callout">${staged.target === 'current' ? 'Everything is added to the open model as one change. Entities whose id exists already are skipped.' : `A new project "${escapeHtml(preview.name)}" is created and opened.`}</div>`,
            confirmLabel: 'Import',
            onConfirm: async () => {
                await this.saveNow(true);
                return this.api.post('/api/import/commit', { text: staged.text, filename: staged.filename, format: staged.format, target: staged.target });
            },
        });
        if (!committed)
            return;
        const workspace = await this.api.get('/api/project/workspace');
        await this.adoptWorkspace(workspace, `Imported ${committed.components} components and ${committed.wires} conductors.`);
        for (const warning of committed.warnings)
            this.log('warning', warning);
    }
    async importEditorDialog() {
        const body = `
      <div class="form-grid">
        ${fieldRow('Editor JSON', '<input id="import-editor-file" class="form-control" type="file" accept="application/json,.json" />', { stacked: true })}
        <div class="callout warning">Import replaces only the active editor document. The project database, parts library, BOM, and other models remain intact.</div>
      </div>`;
        const imported = await this.modal.open({
            title: 'Import editor document',
            subtitle: 'RouteCore editor JSON',
            body,
            confirmLabel: 'Import document',
            onConfirm: async ({ body: root }) => {
                const file = query('#import-editor-file', root).files?.[0];
                if (!file)
                    throw new Error('Choose an editor JSON file.');
                let documentValue;
                try {
                    documentValue = JSON.parse(await file.text());
                }
                catch {
                    throw new Error('The selected file is not valid JSON.');
                }
                if (documentValue.schemaVersion !== 1 || !documentValue.components || !documentValue.wires || !documentValue.labels) {
                    throw new Error('The file is not a supported RouteCore editor document.');
                }
                await this.api.post('/api/project/import-editor', {
                    modelId: this.workspace.workspace.activeModelId,
                    pageId: this.workspace.workspace.activePageId,
                    viewKind: this.workspace.workspace.activeViewKind,
                    document: documentValue,
                    reason: 'import editor document',
                });
                return documentValue;
            },
        });
        if (imported) {
            const envelope = await this.api.get(`/api/project/document?modelId=${encodeURIComponent(this.workspace.workspace.activeModelId || '')}&pageId=${encodeURIComponent(this.workspace.workspace.activePageId || '')}&viewKind=${encodeURIComponent(this.workspace.workspace.activeViewKind)}`);
            this.workspace.editor = envelope;
            this.saveRevision = 0;
            this.savedRevision = 0;
            this.host.load(envelope.document, this.workspace.workspace.viewportState);
            this.renderAll();
            toast('Editor document imported', '', 'success');
        }
    }
    async integrityDialog() {
        const result = await this.api.get('/api/project/integrity');
        const body = `
      <div class="integrity-summary ${result.ok ? 'ok' : 'failed'}"><strong>${result.ok ? 'Database integrity valid' : 'Integrity problem detected'}</strong><span>${result.ok ? 'SQLite quick check and foreign-key verification passed.' : 'Review the details below before continuing engineering work.'}</span></div>
      <div class="metrics-grid"><div><strong>${result.quick.length}</strong><span>quick-check rows</span></div><div><strong>${result.foreignKeys.length}</strong><span>foreign-key issues</span></div><div><strong>${result.migrations.length}</strong><span>migrations</span></div></div>
      <section class="modal-panel"><div class="modal-panel-title">Quick check</div><div class="modal-panel-body"><pre class="code-block">${escapeHtml(result.quick.join('\n'))}</pre></div></section>
      <section class="modal-panel"><div class="modal-panel-title">Schema migrations</div><div class="modal-panel-body table-scroll"><table class="data-table"><thead><tr><th>ID</th><th>Name</th><th>Applied</th></tr></thead><tbody>${result.migrations.map((migration) => `<tr><td class="mono">${escapeHtml(String(migration.id ?? migration.migration_id ?? ''))}</td><td>${escapeHtml(String(migration.name ?? migration.description ?? ''))}</td><td>${escapeHtml(formatDate(String(migration.applied_at ?? migration.appliedAt ?? '')))}</td></tr>`).join('')}</tbody></table></div></section>`;
        await this.modal.open({ title: 'Project database integrity', subtitle: this.workspace.path, body, size: 'large', hideFooter: true });
    }
    async settingsDialog() {
        const settings = this.bootstrap.settings;
        const body = `
      <div class="form-grid">
        ${fieldRow('Theme', selectControl('settings-theme', this.theme, ['dark', 'light']))}
        ${fieldRow('Interface density', selectControl('settings-density', String(settings.density || byId('app').dataset.density || 'compact'), ['compact', 'comfortable']))}
        ${fieldRow('Autosave delay ms', textControl('settings-autosave', Number(settings.autosaveDelayMs || 420), { type: 'number', min: 100, max: 5000, step: 50 }))}
        ${fieldRow('Show route handles', `<input id="settings-route-handles" class="form-control" type="checkbox"${checked(settings.showRouteHandles !== false)} />`)}
        ${fieldRow('Show diagnostics', `<input id="settings-diagnostics" class="form-control" type="checkbox"${checked(settings.showDiagnostics !== false)} />`)}
        <div class="callout">Application preferences are stored in a separate local SQLite database. Project engineering data remains inside the selected ${PROJECT_EXTENSION} file.</div>
      </div>`;
        const updated = await this.modal.open({
            title: 'Application settings',
            subtitle: 'Offline workspace preferences',
            body,
            confirmLabel: 'Save settings',
            onConfirm: async ({ body: root }) => this.api.put('/api/settings', {
                theme: query('#settings-theme', root).value,
                density: query('#settings-density', root).value,
                autosaveDelayMs: Math.max(100, Number(query('#settings-autosave', root).value) || 420),
                showRouteHandles: query('#settings-route-handles', root).checked,
                showDiagnostics: query('#settings-diagnostics', root).checked,
            }),
        });
        if (updated) {
            this.bootstrap.settings = updated;
            this.theme = updated.theme === 'light' ? 'light' : 'dark';
            byId('app').dataset.density = String(updated.density || 'compact');
            this.host.setShowRouteHandles(updated.showRouteHandles !== false);
            this.host.setShowDiagnostics(updated.showDiagnostics !== false);
            this.applyTheme();
            toast('Settings saved', '', 'success');
        }
    }
    async persistTheme() {
        this.applyTheme();
        try {
            this.bootstrap.settings = await this.api.put('/api/settings', { theme: this.theme });
        }
        catch (error) {
            this.log('warning', `Theme preference could not be persisted: ${errorMessage(error)}`);
        }
    }
    async toggleTheme() {
        this.theme = this.theme === 'dark' ? 'light' : 'dark';
        await this.persistTheme();
    }
    async shortcutsDialog() {
        const shortcuts = [
            ['V', 'Select tool'], ['H / Space', 'Pan tool / temporary pan'], ['W', 'Wire tool'], ['L', 'Label tool'], ['C', 'Component placement'],
            ['Ctrl+Z', 'Undo'], ['Ctrl+Y / Ctrl+Shift+Z', 'Redo'], ['Delete', 'Delete or detach selection'], ['Arrow keys', 'Nudge selected entity'],
            ['Ctrl+S', 'Checkpoint'], ['Ctrl+N', 'New project'], ['Ctrl+O', 'Open project'], ['Ctrl+Shift+E', 'Export'], ['F', 'Fit drawing / 3D view'], ['G', 'Toggle grid'], ['Esc / Right-click', 'Cancel placement, wire drawing, or 3D point drag'],
        ];
        await this.modal.open({
            title: 'Keyboard shortcuts',
            subtitle: 'Dense CAD interaction reference',
            body: `<div class="shortcut-grid">${shortcuts.map(([key, description]) => `<kbd>${escapeHtml(key)}</kbd><span>${escapeHtml(description)}</span>`).join('')}</div>`,
            hideFooter: true,
        });
    }
    async aboutDialog() {
        const app = this.bootstrap.application;
        await this.modal.open({
            title: app.name,
            subtitle: `Version ${app.version}`,
            body: `<div class="about-panel"><div class="about-mark">RC</div><div><h3>Offline-first wiring harness CAD</h3><p>Visual topology, synchronized model projections, deterministic routing, local component and cable libraries, BOM assignments, revisions, manufacturing exports, and SQLite persistence.</p><dl><dt>Network policy</dt><dd>${escapeHtml(app.networkPolicy)}</dd><dt>Project format</dt><dd>${escapeHtml(app.projectFormat)}</dd><dt>Editor core</dt><dd>@xsession/editor-core 0.4.0</dd><dt>Project file</dt><dd class="mono">${escapeHtml(this.workspace.path)}</dd></dl></div></div>`,
            size: 'large',
            hideFooter: true,
        });
    }
    menuEntries(menu) {
        const selection = this.host.engine.selection;
        const hasSelection = selection.items.length > 0;
        const hasComponents = selection.items.some((item) => item.kind === 'component');
        const hasWires = selection.items.some((item) => item.kind === 'wire');
        const entries = {
            file: [
                { label: 'New project…', icon: '＋', shortcut: 'Ctrl+N', action: () => this.newProjectDialog() },
                { label: 'Open project…', icon: '↗', shortcut: 'Ctrl+O', action: () => this.openProjectDialog() },
                { separator: true },
                { label: 'Checkpoint', icon: '◆', shortcut: 'Ctrl+S', action: () => this.checkpoint() },
                { label: 'Project properties…', icon: 'ⓘ', action: () => this.projectPropertiesDialog() },
                { label: 'Create revision…', icon: '◈', action: () => this.createRevisionDialog() },
                { label: 'Revision history…', icon: '↺', action: () => this.revisionsDialog() },
                { separator: true },
                { label: 'Import editor JSON…', icon: '⇥', action: () => this.importEditorDialog() },
                { label: 'Import wiring data…', icon: '⇥', action: () => this.importWiringDialog() },
                { label: 'Export…', icon: '⇱', shortcut: 'Ctrl+Shift+E', action: () => this.exportsDialog() },
            ],
            edit: [
                { label: 'Undo', icon: '↶', shortcut: 'Ctrl+Z', disabled: !this.host.engine.canUndo, action: () => this.host.undo() },
                { label: 'Redo', icon: '↷', shortcut: 'Ctrl+Y', disabled: !this.host.engine.canRedo, action: () => this.host.redo() },
                { separator: true },
                { label: 'Duplicate component', icon: '⧉', shortcut: 'Ctrl+D', disabled: !hasComponents, action: () => this.duplicateSelectedComponents() },
                { label: 'Rotate clockwise', icon: '↻', shortcut: 'R', disabled: !hasComponents, action: () => this.host.rotateSelection() },
                { label: 'Delete selection', icon: '⌫', shortcut: 'Delete', disabled: !hasSelection, action: () => this.host.deleteSelection(true) },
            ],
            view: [
                { label: 'Fit drawing', icon: '⌗', shortcut: 'F', action: () => this.host.fit() },
                { label: 'Center selection', icon: '◎', disabled: !hasSelection, action: () => this.host.centerOnSelection() },
                { label: 'Reset zoom', icon: '1:1', action: () => this.host.resetZoom() },
                { separator: true },
                { label: this.host.engine.document.settings.grid.visible ? 'Hide grid' : 'Show grid', icon: '#', shortcut: 'G', action: () => byId('toggle-grid').click() },
                { label: this.host.engine.document.settings.grid.snap ? 'Disable snapping' : 'Enable snapping', icon: '⌖', action: () => byId('toggle-snap').click() },
                { label: this.bottomOpen ? 'Hide bottom panel' : 'Show bottom panel', icon: '▤', action: () => this.setBottomOpen(!this.bottomOpen) },
                { label: this.theme === 'dark' ? 'Use light theme' : 'Use dark theme', icon: '◐', action: () => this.toggleTheme() },
            ],
            insert: [
                { label: 'Library component', icon: '▣', shortcut: 'C', action: () => this.activateLibraryPlacement() },
                { label: 'New component definition…', icon: '◫', action: () => this.componentCreatorDialog() },
                { separator: true },
                { label: 'Terminal strip…', icon: '⊟', action: () => this.plant.insertDialog('terminal') },
                { label: 'PLC card…', icon: '▤', action: () => this.plant.insertDialog('plc') },
                { label: 'Relay with contacts…', icon: '⎍', action: () => this.plant.insertDialog('relay') },
                { label: 'Contact of a device…', icon: '⟋', action: () => this.plant.insertDialog('contact') },
                { label: 'Interruption point…', icon: '↦', action: () => this.plant.insertDialog('link') },
                { label: 'New sheet…', icon: '＋', action: () => this.plant.newSheet() },
                { separator: true },
                { label: 'Annotation label', icon: 'T', shortcut: 'L', action: () => this.setTool('label') },
                { label: 'Cable definition…', icon: '≋', action: () => this.cableCreatorDialog() },
                { separator: true },
                { label: 'BOM assignment…', icon: '☷', disabled: !hasSelection, action: () => this.bomDialog() },
            ],
            route: [
                { label: 'Draw wire', icon: '⌁', shortcut: 'W', action: () => this.setTool('wire') },
                { label: 'Reconnect endpoint…', icon: '⌁', disabled: !hasWires, action: () => { const wire = selection.items.find((item) => item.kind === 'wire'); if (wire)
                        void this.destinationDialog(wire.id, 'target'); } },
                { label: 'Auto-route selected', icon: '⌗', disabled: !hasWires && hasSelection, action: () => this.host.autoRouteSelection() },
                { label: 'Auto-route complete view', icon: '⇝', action: () => { this.host.engine.autoRoute(); } },
                { separator: true },
                ...ROUTE_PATTERNS.map((pattern) => ({
                    label: pattern,
                    icon: this.host.engine.document.settings.defaultRouting.pattern === pattern ? '●' : '○',
                    action: () => this.setRoutePattern(pattern, hasWires),
                })),
            ],
            tools: [
                { label: 'Generate assembly…', icon: '◇', action: () => this.generateAssemblyDialog() },
                { separator: true },
                { label: 'Formboard…', icon: '▤', action: () => this.formboardDialog() },
                { label: 'Where used…', icon: '⌕', action: () => this.whereUsedFromSelection() },
                { label: 'Tools & fixtures…', icon: '🔧', action: () => this.toolsDialog() },
                { label: 'Part configurations…', icon: '◱', action: () => this.partConfigDialog() },
                { separator: true },
                { label: 'Database integrity…', icon: '✓', action: () => this.integrityDialog() },
                { label: 'Application settings…', icon: '⚙', action: () => this.settingsDialog() },
            ],
            help: [
                { label: 'Keyboard shortcuts', icon: '⌨', shortcut: 'F1', action: () => this.shortcutsDialog() },
                { label: 'About RouteCore', icon: 'ⓘ', action: () => this.aboutDialog() },
            ],
        };
        return entries[menu] || [];
    }
    setRoutePattern(pattern, selectionOnly) {
        const wireIds = this.host.engine.selection.items.filter((item) => item.kind === 'wire').map((item) => item.id);
        if (selectionOnly && wireIds.length) {
            for (const id of wireIds)
                this.host.engine.updateWire(id, (wire) => { wire.routing.pattern = pattern; });
            this.host.engine.autoRoute(wireIds);
        }
        else {
            this.host.engine.execute('Set default route pattern', (draft) => { draft.settings.defaultRouting.pattern = pattern; });
        }
    }
    duplicateSelectedComponents() {
        const document = this.host.engine.document;
        const selected = this.host.engine.selection.items.filter((item) => item.kind === 'component').map((item) => item.id);
        const created = [];
        for (const id of selected) {
            const component = document.components[id];
            if (!component)
                continue;
            const copy = duplicateComponent(component, this.host.engine.document, { x: 28, y: 28 }, this.plant.namesInUse());
            this.host.engine.addComponent(copy);
            created.push({ kind: 'component', id: copy.id });
        }
        if (created.length)
            this.host.select(created);
    }
    toggleMenu(menu, trigger) {
        if (this.menuOpen === menu) {
            this.closeMenus();
            return;
        }
        this.closeMenus();
        const entries = this.menuEntries(menu);
        const popup = document.createElement('div');
        popup.className = 'menu-popup';
        popup.setAttribute('role', 'menu');
        entries.forEach((entry) => {
            if (entry.separator) {
                const separator = document.createElement('div');
                separator.className = 'menu-separator';
                popup.append(separator);
                return;
            }
            const button = document.createElement('button');
            button.type = 'button';
            button.className = 'menu-item';
            button.disabled = Boolean(entry.disabled);
            button.innerHTML = `<span class="menu-item-icon">${escapeHtml(entry.icon || '')}</span><span class="menu-item-label">${escapeHtml(entry.label || '')}</span><kbd>${escapeHtml(entry.shortcut || '')}</kbd>`;
            button.addEventListener('click', () => {
                this.closeMenus();
                try {
                    const result = entry.action?.();
                    if (result instanceof Promise)
                        void result.catch((error) => toast('Command failed', errorMessage(error), 'error'));
                }
                catch (error) {
                    toast('Command failed', errorMessage(error), 'error');
                }
            });
            popup.append(button);
        });
        const rect = trigger.getBoundingClientRect();
        popup.style.left = `${Math.max(4, Math.min(rect.left, window.innerWidth - 290))}px`;
        popup.style.top = `${rect.bottom + 1}px`;
        byId('menu-popup-root').append(popup);
        trigger.classList.add('active');
        this.menuOpen = menu;
    }
    closeMenus() {
        byId('menu-popup-root').replaceChildren();
        document.querySelectorAll('.menu-trigger.active').forEach((item) => item.classList.remove('active'));
        this.menuOpen = null;
    }
    openContextMenu(screenPoint, worldPoint, hit) {
        // Right-click cancels any in-flight placement/drawing action instead of
        // opening a menu (same as Esc).
        if (this.cancelActiveAction()) {
            this.closeContextMenu();
            return;
        }
        if (hit) {
            const kinds = { 'component-body': 'component', 'component-header': 'component', wire: 'wire', 'route-segment': 'wire', 'route-waypoint': 'wire', label: 'label' };
            const kind = kinds[hit.kind];
            const items = this.host.engine.selection.items;
            if (hit.kind === 'port' && typeof hit.subId === 'string')
                this.host.select([{ kind: 'port', id: hit.entityId, subId: hit.subId }]);
            else if (kind) {
                // on one of several selected things the menu is for all of them
                const rest = items.filter((item) => !(item.kind === kind && item.id === hit.entityId));
                this.host.select([{ kind, id: hit.entityId, ...(kind === 'wire' && hit.subId !== undefined ? { subId: hit.subId } : {}) }, ...(rest.length < items.length ? rest : [])]);
            }
        }
        else
            this.host.engine.clearSelection();
        const canvas = byId('canvas-shell').getBoundingClientRect();
        this.showContextMenu(canvas.left + screenPoint.x, canvas.top + screenPoint.y, hit ? this.selectionMenu() : this.sheetMenu(worldPoint));
    }
    /** The menu key: for what is selected, else for the sheet. */
    openContextMenuByKey() {
        const canvas = byId('canvas-shell').getBoundingClientRect();
        const primary = this.host.engine.selection.primary;
        const node = primary ? queryOptional(`[data-${primary.kind === 'port' ? 'component' : primary.kind}-id="${CSS.escape(primary.id)}"]`, byId('canvas-shell')) : null;
        const box = node?.getBoundingClientRect();
        const x = box ? clamp(box.left + box.width / 2, canvas.left, canvas.right) : canvas.left + canvas.width / 2;
        const y = box ? clamp(box.top + box.height / 2, canvas.top, canvas.bottom) : canvas.top + canvas.height / 2;
        const { pan, zoom } = this.host.viewport;
        this.showContextMenu(x, y, primary ? this.selectionMenu() : this.sheetMenu({ x: (canvas.width / 2 - pan.x) / zoom, y: (canvas.height / 2 - pan.y) / zoom }));
    }
    showProperties() {
        this.activeRightTab = 'properties';
        this.updateTabButtons('[data-right-tab]', this.activeRightTab, 'rightTab');
        this.renderInspector();
        queryOptional('input:not([type=checkbox]), select', byId('right-content'))?.focus();
    }
    selectionMenu() {
        const engine = this.host.engine;
        const document = engine.document;
        const primary = engine.selection.primary;
        if (!primary)
            return [];
        const ids = engine.selection.items.filter((item) => item.kind === primary.kind).map((item) => item.id);
        const many = ids.length > 1 ? ` (${ids.length})` : '';
        const node = (id) => (primary.kind === 'component' ? document.components[id] : primary.kind === 'wire' ? document.wires[id] : document.labels[id]);
        const locked = ids.every((id) => node(id)?.locked);
        const change = (label, mutate) => {
            engine.execute(label, (draft, impact) => {
                for (const id of ids) {
                    const item = primary.kind === 'component' ? draft.components[id] : primary.kind === 'wire' ? draft.wires[id] : draft.labels[id];
                    if (!item)
                        continue;
                    mutate(item);
                    if (primary.kind === 'component')
                        impact.changedComponents.push(id);
                    if (primary.kind === 'wire')
                        impact.reroutedWires.push(id);
                }
            });
        };
        const lock = { label: `${locked ? 'Unlock' : 'Lock'}${many}`, icon: locked ? '○' : '●', action: () => change(locked ? 'Unlock' : 'Lock', (item) => { item.locked = !locked; }) };
        const properties = { label: 'Properties', icon: '≡', action: () => this.showProperties() };
        const bom = { label: 'Add BOM assignment…', icon: '☷', action: () => this.bomDialog() };
        if (primary.kind === 'component') {
            const chosen = new Set(ids);
            const wires = document.wireOrder.filter((id) => [document.wires[id]?.source, document.wires[id]?.target].some((end) => end?.kind === 'port' && chosen.has(end.componentId)));
            const entries = [
                properties,
                ...(ids.length > 1 ? [] : this.plant.partnerMenu(primary.id)),
                ...this.plant.moveMenu(ids),
                { label: 'Edit pin matrix…', icon: '▦', disabled: ids.length > 1, action: () => this.editComponentPinsDialog(primary.id) },
                { label: `Duplicate${many}`, icon: '⧉', shortcut: 'Ctrl+D', action: () => this.duplicateSelectedComponents() },
                { label: `Rotate 90°${many}`, icon: '↻', shortcut: 'R', disabled: locked, action: () => this.host.rotateSelection() },
                lock,
                { separator: true },
            ];
            if (ids.length > 1)
                entries.push({ label: 'Align left edges', icon: '⇤', action: () => this.alignComponents(ids, 'x') }, { label: 'Align top edges', icon: '⤒', action: () => this.alignComponents(ids, 'y') }, { label: 'Same gaps across', icon: '⇔', disabled: ids.length < 3, action: () => this.spreadComponents(ids, 'x') }, { label: 'Same gaps down', icon: '⇕', disabled: ids.length < 3, action: () => this.spreadComponents(ids, 'y') }, { separator: true });
            entries.push({ label: `Select its wires (${wires.length})`, icon: '⌁', disabled: !wires.length, action: () => this.host.select(wires.map((id) => ({ kind: 'wire', id }))) }, { label: 'Route its wires again', icon: '⌗', disabled: !wires.length, action: () => { engine.autoRoute(wires); } }, { label: 'Zoom to it', icon: '◎', action: () => this.host.centerOnSelection() }, { label: `Hide${many}`, icon: '◌', action: () => { change('Hide', (item) => { item.hidden = true; }); engine.clearSelection(); this.setStatus('Hidden. A right click on the empty sheet brings hidden parts back.'); } }, bom, { separator: true }, { label: `Delete and detach wires${many}`, icon: '⌫', shortcut: 'Delete', action: () => this.host.deleteSelection(true) });
            return entries;
        }
        if (primary.kind === 'wire') {
            const wire = document.wires[primary.id];
            const signal = wire?.signal || '';
            const same = signal ? document.wireOrder.filter((id) => document.wires[id]?.signal === signal) : [];
            return [
                properties,
                { label: `Auto-route${many}`, icon: '⌗', disabled: locked, action: () => this.host.autoRouteSelection() },
                { label: 'Right-angled', icon: '⌐', disabled: locked, action: () => this.setRoutePattern('orthogonal', true) },
                { label: 'Straight', icon: '╱', disabled: locked, action: () => this.setRoutePattern('direct', true) },
                lock,
                { label: `Select all of ${signal || 'its signal'} (${same.length})`, icon: '⌁', disabled: same.length < 2, action: () => this.host.select(same.map((id) => ({ kind: 'wire', id }))) },
                { label: 'Zoom to it', icon: '◎', action: () => this.host.centerOnSelection() },
                { separator: true },
                { label: 'Reconnect source…', icon: '⌁', disabled: ids.length > 1, action: () => void this.destinationDialog(primary.id, 'source') },
                { label: 'Reconnect target…', icon: '⌁', disabled: ids.length > 1, action: () => void this.destinationDialog(primary.id, 'target') },
                { label: 'Add wire label', icon: 'T', disabled: ids.length > 1, action: () => this.addLabelForWire(primary.id) },
                { label: `Make a cable of ${ids.length === 1 ? 'it' : `these ${ids.length}`}…`, icon: '≋', action: () => this.plant.cableDialog(ids) },
                { label: 'Assign cable core…', icon: '≋', action: () => { this.activeLeftTab = 'library'; this.updateTabButtons('[data-left-tab]', this.activeLeftTab, 'leftTab'); this.renderLeftPanel(); } },
                bom,
                { separator: true },
                { label: `Delete${many || ' wire'}`, icon: '⌫', shortcut: 'Delete', action: () => this.host.deleteSelection(true) },
            ];
        }
        if (primary.kind === 'port')
            return [
                properties,
                { label: 'Edit component pins…', icon: '▦', action: () => this.editComponentPinsDialog(primary.id) },
                { label: 'Select the component', icon: '▣', action: () => this.host.select([{ kind: 'component', id: primary.id }]) },
                bom,
                { separator: true },
                { label: 'Delete pin and detach wires', icon: '⌫', action: () => this.deleteSelectedPort() },
            ];
        return [
            properties,
            { label: 'Reset automatic placement', icon: '◎', disabled: locked, action: () => { this.host.engine.resetLabel(primary.id); } },
            lock,
            { separator: true },
            { label: `Delete annotation${many}`, icon: '⌫', shortcut: 'Delete', action: () => this.host.deleteSelection(true) },
        ];
    }
    sheetMenu(worldPoint) {
        const engine = this.host.engine;
        const document = engine.document;
        const hidden = document.componentOrder.filter((id) => document.components[id]?.hidden).length + document.wireOrder.filter((id) => document.wires[id]?.hidden).length;
        return [
            { label: 'Place component here', icon: '▣', shortcut: 'C', action: () => { this.activateLibraryPlacement(); this.placePendingComponent(worldPoint); } },
            { label: 'Cabinet part here…', icon: '⊟', action: () => this.plant.insertDialog('terminal', worldPoint) },
            { label: 'Place annotation here', icon: 'T', shortcut: 'L', action: () => this.placeLabel(worldPoint) },
            { label: 'Draw a wire', icon: '⌁', shortcut: 'W', action: () => this.setTool('wire') },
            { separator: true },
            { label: 'Undo', icon: '↶', shortcut: 'Ctrl+Z', disabled: !engine.canUndo, action: () => this.host.undo() },
            { label: 'Redo', icon: '↷', shortcut: 'Ctrl+Y', disabled: !engine.canRedo, action: () => this.host.redo() },
            { label: `Select all components (${document.componentOrder.length})`, icon: '▣', disabled: !document.componentOrder.length, action: () => this.host.select(document.componentOrder.map((id) => ({ kind: 'component', id }))) },
            { label: `Show hidden (${hidden})`, icon: '◌', disabled: !hidden, action: () => {
                    engine.execute('Show hidden', (draft, impact) => {
                        for (const id of draft.componentOrder)
                            if (draft.components[id]?.hidden) {
                                draft.components[id].hidden = false;
                                impact.changedComponents.push(id);
                            }
                        for (const id of draft.wireOrder)
                            if (draft.wires[id]?.hidden) {
                                draft.wires[id].hidden = false;
                                impact.reroutedWires.push(id);
                            }
                    });
                } },
            { separator: true },
            { label: 'Fit drawing', icon: '⌗', shortcut: 'F', action: () => this.host.fit() },
            { label: document.settings.grid.visible ? 'Hide grid' : 'Show grid', icon: '#', shortcut: 'G', action: () => byId('toggle-grid').click() },
            { label: document.settings.grid.snap ? 'Disable snapping' : 'Enable snapping', icon: '⌖', action: () => byId('toggle-snap').click() },
        ];
    }
    alignComponents(ids, axis) {
        const edge = Math.min(...ids.map((id) => this.host.engine.geometries[id]?.worldBody[axis] ?? Infinity));
        this.shiftComponents('Align components', ids, axis, (id) => edge - this.host.engine.geometries[id].worldBody[axis]);
    }
    /** The outermost two stay; the others get the same gap between them. */
    spreadComponents(ids, axis) {
        const size = axis === 'x' ? 'width' : 'height';
        const boxes = ids.map((id) => ({ id, box: this.host.engine.geometries[id]?.worldBody })).filter((item) => item.box).sort((a, b) => a.box[axis] - b.box[axis]);
        if (boxes.length < 3)
            return;
        const first = boxes[0].box, last = boxes[boxes.length - 1].box;
        const gap = (last[axis] + last[size] - first[axis] - boxes.reduce((sum, item) => sum + item.box[size], 0)) / (boxes.length - 1);
        const by = new Map();
        let at = first[axis];
        for (const { id, box } of boxes) {
            by.set(id, at - box[axis]);
            at += box[size] + gap;
        }
        this.shiftComponents('Same gaps between components', ids, axis, (id) => by.get(id) || 0);
    }
    shiftComponents(label, ids, axis, by) {
        this.host.engine.execute(label, (draft, impact) => {
            for (const id of ids) {
                const component = draft.components[id];
                if (!component || component.locked || !this.host.engine.geometries[id])
                    continue;
                component.position[axis] += by(id);
                impact.changedComponents.push(id);
            }
        });
    }
    closeContextMenu() {
        byId('context-menu-root').replaceChildren();
    }
    showContextMenu(x, y, entries) {
        this.closeContextMenu();
        if (!entries.length)
            return;
        const menu = document.createElement('div');
        menu.className = 'context-menu';
        menu.setAttribute('role', 'menu');
        menu.tabIndex = -1;
        for (const entry of entries) {
            if (entry.separator) {
                const separator = document.createElement('div');
                separator.className = 'menu-separator';
                menu.append(separator);
                continue;
            }
            const button = document.createElement('button');
            button.type = 'button';
            button.className = 'menu-item';
            button.setAttribute('role', 'menuitem');
            button.disabled = Boolean(entry.disabled);
            button.innerHTML = `<span class="menu-item-icon">${escapeHtml(entry.icon || '')}</span><span class="menu-item-label">${escapeHtml(entry.label || '')}</span><kbd>${escapeHtml(entry.shortcut || '')}</kbd>`;
            button.addEventListener('click', () => {
                this.closeContextMenu();
                byId('canvas-shell').focus();
                try {
                    const result = entry.action?.();
                    if (result instanceof Promise)
                        void result.catch((error) => toast('Command failed', errorMessage(error), 'error'));
                }
                catch (error) {
                    toast('Command failed', errorMessage(error), 'error');
                }
            });
            menu.append(button);
        }
        menu.addEventListener('contextmenu', (event) => event.preventDefault());
        byId('context-menu-root').append(menu);
        const { width, height } = menu.getBoundingClientRect();
        menu.style.left = `${Math.max(4, Math.min(x, window.innerWidth - width - 4))}px`;
        menu.style.top = `${Math.max(4, Math.min(y, window.innerHeight - height - 4))}px`;
        // the press that opened it is not over yet and gives the canvas the focus
        requestAnimationFrame(() => { if (menu.isConnected)
            menu.focus({ preventScroll: true }); });
    }
    /** Keys while the context menu is open; true when the menu took the key. */
    contextMenuKey(event) {
        const menu = queryOptional('.context-menu', byId('context-menu-root'));
        if (!menu)
            return false;
        const buttons = [...menu.querySelectorAll('button:not(:disabled)')];
        const at = buttons.indexOf(document.activeElement);
        const target = { ArrowDown: at + 1, ArrowUp: at < 0 ? buttons.length - 1 : at - 1, Home: 0, End: buttons.length - 1 }[event.key];
        if (target !== undefined)
            buttons[(target + buttons.length) % buttons.length]?.focus();
        else if ((event.key === 'Enter' || event.key === ' ') && at >= 0)
            buttons[at].click();
        else if (event.key === 'Escape' || event.key === 'Tab') {
            this.closeContextMenu();
            byId('canvas-shell').focus();
        }
        event.preventDefault();
        event.stopPropagation();
        return true;
    }
    addLabelForWire(wireId) {
        const wire = this.host.engine.document.wires[wireId];
        if (!wire)
            return;
        const label = {
            id: createId('label'),
            text: wire.label || wire.signal || wire.id,
            anchor: { ownerKind: 'wire', ownerId: wire.id, wireFraction: 0.5 },
            mode: 'auto',
            orientation: 'follow-segment',
            offset: { x: 0, y: -8 },
            priority: 20,
            avoidWires: false,
            avoidComponents: true,
            allowLeader: true,
            visible: true,
            locked: false,
            style: { fontSize: 10, fontWeight: 600 },
        };
        this.host.engine.addLabel(label);
        this.host.select([{ kind: 'label', id: label.id }]);
    }
    deleteSelectedPort() {
        const primary = this.host.engine.selection.primary;
        if (primary?.kind !== 'port' || typeof primary.subId !== 'string')
            return;
        const portId = primary.subId;
        this.host.engine.updateComponent(primary.id, (component) => {
            component.ports = component.ports.filter((port) => port.id !== portId);
            component.pinBanks = component.pinBanks.map((bank) => ({ ...bank, portIds: bank.portIds.filter((id) => id !== portId) })).filter((bank) => bank.portIds.length > 0);
        }, { connectedPortRemoval: 'detach', reroute: 'full', reflowLabels: true });
        this.host.select([{ kind: 'component', id: primary.id }]);
    }
    /**
     * Cancels whatever interactive action is in flight — placement tools, an
     * in-progress wire preview, or a 3D handle drag. Returns true when it
     * consumed the gesture (used by Esc and by right-click on the canvas).
     */
    cancelActiveAction() {
        if (this.spatialMode) {
            const editor = this.spatialEditor;
            if (editor?.transformDragging) {
                editor.cancelHandleDrag();
                this.setStatus('Cancelled 3D point move.');
            }
            return true;
        }
        if (this.host.tool === 'component' && this.pendingPlacementId) {
            const name = this.components.find((item) => item.id === this.pendingPlacementId)?.name || 'component';
            this.setTool('select');
            this.pendingPlacementId = null;
            this.setStatus(`Cancelled ${name} placement — use the library or press C to try again.`);
            return true;
        }
        if (this.host.tool === 'label') {
            this.setTool('select');
            this.setStatus('Cancelled label placement.');
            return true;
        }
        if (this.host.tool === 'wire') {
            this.host.cancelWirePreview();
            this.setTool('select');
            this.setStatus('Cancelled wire drawing.');
            return true;
        }
        return false;
    }
    handleGlobalKeyDown(event) {
        if (this.contextMenuKey(event))
            return;
        if (isTextEntryTarget(event.target))
            return;
        if (!this.spatialMode && (event.key === 'ContextMenu' || (event.key === 'F10' && event.shiftKey))) {
            event.preventDefault();
            this.openContextMenuByKey();
            return;
        }
        if (this.benchMode && this.benchView?.key(event)) {
            event.preventDefault();
            return;
        }
        if (this.benchMode && (event.ctrlKey || event.metaKey) && ['z', 'y'].includes(event.key.toLowerCase())) {
            event.preventDefault();
            if (event.key.toLowerCase() === 'y' || event.shiftKey)
                this.host.redo();
            else
                this.host.undo();
            return;
        }
        const ctrl = event.ctrlKey || event.metaKey;
        const key = event.key.toLowerCase();
        if (event.key === 'Escape' && this.cancelActiveAction())
            return;
        if (ctrl && key === 'n') {
            event.preventDefault();
            void this.newProjectDialog();
            return;
        }
        if (ctrl && key === 'o') {
            event.preventDefault();
            void this.openProjectDialog();
            return;
        }
        if (ctrl && key === 's') {
            event.preventDefault();
            void this.checkpoint();
            return;
        }
        if (ctrl && event.shiftKey && key === 'e') {
            event.preventDefault();
            void this.exportsDialog();
            return;
        }
        if (this.spatialMode) {
            if (!ctrl && key === 'f') {
                event.preventDefault();
                this.spatialEditor?.fit();
            }
            return;
        }
        if (ctrl && key === 'd') {
            event.preventDefault();
            this.duplicateSelectedComponents();
            return;
        }
        if (event.key === 'F1') {
            event.preventDefault();
            void this.shortcutsDialog();
            return;
        }
        if (ctrl)
            return;
        if (key === 'v') {
            event.preventDefault();
            this.setTool('select');
        }
        else if (key === 'h') {
            event.preventDefault();
            this.setTool('pan');
        }
        else if (key === 'w') {
            event.preventDefault();
            this.setTool('wire');
        }
        else if (key === 'l') {
            event.preventDefault();
            this.setTool('label');
        }
        else if (key === 'c') {
            event.preventDefault();
            this.activateLibraryPlacement();
        }
        else if (key === 'r') {
            event.preventDefault();
            this.host.rotateSelection();
        }
        else if (key === 'f') {
            event.preventDefault();
            this.host.fit();
        }
        else if (key === 'g') {
            event.preventDefault();
            byId('toggle-grid').click();
        }
    }
    beginSplitDrag(event, side) {
        if (event.button !== 0)
            return;
        event.preventDefault();
        const panel = byId(side === 'left' ? 'left-panel' : 'right-panel');
        this.splitDrag = { side, startX: event.clientX, startWidth: panel.getBoundingClientRect().width };
        document.body.classList.add('resizing-dock');
        event.currentTarget.setPointerCapture(event.pointerId);
    }
    continueSplitDrag(event) {
        if (!this.splitDrag)
            return;
        const delta = event.clientX - this.splitDrag.startX;
        const width = clamp(this.splitDrag.startWidth + (this.splitDrag.side === 'left' ? delta : -delta), this.splitDrag.side === 'left' ? 180 : 240, 620);
        document.documentElement.style.setProperty(this.splitDrag.side === 'left' ? '--left-width' : '--right-width', `${Math.round(width)}px`);
        writeLocalSetting(this.splitDrag.side === 'left' ? 'left-width' : 'right-width', String(Math.round(width)));
    }
    endSplitDrag() {
        if (!this.splitDrag)
            return;
        const side = this.splitDrag.side;
        this.splitDrag = null;
        document.body.classList.remove('resizing-dock');
        const width = byId(side === 'left' ? 'left-panel' : 'right-panel').getBoundingClientRect().width;
        const key = side === 'left' ? 'leftPanelWidth' : 'rightPanelWidth';
        void this.api.put('/api/settings', { [key]: Math.round(width) })
            .then((settings) => { this.bootstrap.settings = settings; })
            .catch((error) => this.log('warning', `Panel width preference could not be saved: ${errorMessage(error)}`));
    }
    renderFatal(message) {
        document.body.innerHTML = `<main class="fatal-screen"><section><div class="about-mark">RC</div><h1>RouteCore could not start</h1><p>${escapeHtml(message)}</p><pre>Start the application with Node.js 22 or newer and verify that the local project directory is writable.</pre><button id="fatal-retry" type="button">Retry</button></section></main>`;
        document.getElementById('fatal-retry')?.addEventListener('click', () => location.reload());
    }
}
void new StudioApplication().start();
//# sourceMappingURL=main.js.map