import { DEFAULT_DARK_THEME, DEFAULT_LIGHT_THEME, EditorInteractionController, HarnessEditorEngine, ViewportController, contentBoundsFromSvgContext, formatNumber, renderEditorSvg, roundedOrthogonalPath, viewportWorldRect, } from '../vendor/editor-core/index.js';
import { clamp, isTextEntryTarget } from './dom.js';
import { isPlantSheet, wireText } from './plant.js';
const EMPTY_OVERLAY = {};
const DRAG_FROM_PX = 4;
function escapeXmlAttr(value) {
    return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}
function cursorForTool(tool) {
    const cursors = {
        select: 'default',
        pan: 'grab',
        wire: 'crosshair',
        label: 'text',
        component: 'copy',
    };
    return cursors[tool];
}
function completeViewport(value, width, height) {
    const zoom = Number(value?.zoom);
    const panX = Number(value?.pan?.x);
    const panY = Number(value?.pan?.y);
    return {
        pan: {
            x: Number.isFinite(panX) ? panX : 0,
            y: Number.isFinite(panY) ? panY : 0,
        },
        zoom: Number.isFinite(zoom) && zoom > 0 ? clamp(zoom, 0.05, 16) : 1,
        width: Math.max(1, width),
        height: Math.max(1, height),
    };
}
export class CanvasHost {
    shell;
    canvas;
    emptyState;
    coordinates;
    connectionHint;
    callbacks;
    engineValue;
    interaction;
    viewportValue;
    overlay = EMPTY_OVERLAY;
    drawingElements = [];
    harnessViewValue = false;
    /** What stands under a part: the sheets of its other parts. */
    notes = {};
    toolValue = 'select';
    dark = true;
    pointerCapture = null;
    spaceDown = false;
    inputEnabled = true;
    showRouteHandles = true;
    showDiagnostics = true;
    lastScreenPoint = { x: 0, y: 0 };
    suppressNextClick = false;
    panFrom = null;
    frame = 0;
    stale = false;
    pressedAt = null;
    pendingMove = null;
    resizeObserver;
    constructor(shell, canvas, emptyState, coordinates, connectionHint, initialDocument, viewport, callbacks) {
        this.shell = shell;
        this.canvas = canvas;
        this.emptyState = emptyState;
        this.coordinates = coordinates;
        this.connectionHint = connectionHint;
        this.callbacks = callbacks;
        const bounds = shell.getBoundingClientRect();
        this.viewportValue = new ViewportController(completeViewport(viewport, bounds.width, bounds.height));
        this.engineValue = new HarnessEditorEngine(initialDocument, { autoRoute: true, validateOnChange: true, historyLimit: 300 });
        this.interaction = this.createInteraction();
        this.bindDomEvents();
        this.bindEngineEvents();
        this.resizeObserver = new ResizeObserver(() => this.resize());
        this.resizeObserver.observe(shell);
        this.resize();
    }
    get engine() {
        return this.engineValue;
    }
    get viewport() {
        return this.viewportValue.state;
    }
    get zoomPercent() {
        return Math.round(this.viewportValue.state.zoom * 100);
    }
    get tool() {
        return this.toolValue;
    }
    setInputEnabled(enabled) {
        if (this.inputEnabled === enabled)
            return;
        this.inputEnabled = enabled;
        if (!enabled) {
            if (this.pointerCapture !== null) {
                this.interaction.pointerCancel(this.pointerCapture);
                if (this.shell.hasPointerCapture(this.pointerCapture))
                    this.shell.releasePointerCapture(this.pointerCapture);
                this.pointerCapture = null;
            }
            this.spaceDown = false;
        }
        this.shell.style.cursor = enabled ? cursorForTool(this.toolValue) : 'default';
    }
    load(document, viewport) {
        if (this.engineValue.isPreviewActive)
            this.engineValue.cancelPreview();
        const bounds = this.shell.getBoundingClientRect();
        this.viewportValue = new ViewportController(completeViewport(viewport, bounds.width, bounds.height));
        this.engineValue = new HarnessEditorEngine(document, { autoRoute: true, validateOnChange: true, historyLimit: 300 });
        this.interaction = this.createInteraction();
        this.bindEngineEvents();
        this.overlay = {};
        this.render();
        this.callbacks.onSelectionChanged(this.engineValue.selection);
        this.callbacks.onValidationChanged();
        this.callbacks.onViewportChanged(this.viewportValue.state);
    }
    setTheme(dark) {
        this.dark = dark;
        this.render();
    }
    setTool(tool) {
        if (this.engineValue.isPreviewActive)
            this.engineValue.cancelPreview();
        this.toolValue = tool;
        this.shell.style.cursor = this.inputEnabled ? cursorForTool(tool) : 'default';
        const message = {
            select: 'Select and manipulate entities.',
            pan: 'Drag to pan the drawing.',
            wire: 'Drag from one port to another to create a wire.',
            label: 'Click the canvas to place an annotation.',
            component: 'Click the canvas to place the selected library component.',
        };
        this.callbacks.onStatus(message[tool]);
    }
    setShowRouteHandles(value) {
        this.showRouteHandles = value;
        this.render();
    }
    setShowDiagnostics(value) {
        this.showDiagnostics = value;
        this.render();
    }
    setNotes(notes) {
        this.notes = notes;
        this.render();
    }
    middle() {
        const { width, height } = this.viewportValue.state;
        return this.viewportValue.screenToWorld({ x: width / 2, y: height / 2 });
    }
    setDrawingElements(elements = []) {
        this.drawingElements = elements.map((element) => structuredClone(element));
        this.render();
    }
    toggleGrid() {
        this.engineValue.execute('Toggle grid', (draft) => {
            draft.settings.grid.visible = !draft.settings.grid.visible;
        });
        return this.engineValue.document.settings.grid.visible;
    }
    toggleSnap() {
        this.engineValue.execute('Toggle snapping', (draft) => {
            draft.settings.grid.snap = !draft.settings.grid.snap;
        });
        return this.engineValue.document.settings.grid.snap;
    }
    undo() {
        this.engineValue.undo();
    }
    redo() {
        this.engineValue.redo();
    }
    cancelWirePreview() {
        if (this.engineValue.isPreviewActive)
            this.engineValue.cancelPreview();
    }
    autoRouteSelection() {
        const wireIds = this.engineValue.selection.items.filter((item) => item.kind === 'wire').map((item) => item.id);
        this.engineValue.autoRoute(wireIds.length ? wireIds : undefined);
    }
    rotateSelection(clockwise = true) {
        const ids = this.engineValue.selection.items.filter((item) => item.kind === 'component').map((item) => item.id);
        if (!ids.length) {
            this.callbacks.onStatus('Select one or more components to rotate.', 'warning');
            return;
        }
        this.engineValue.rotateComponents(ids, clockwise);
    }
    deleteSelection(detachConnected = true) {
        const items = [...this.engineValue.selection.items];
        for (const item of items) {
            try {
                if (item.kind === 'wire')
                    this.engineValue.removeWire(item.id);
                else if (item.kind === 'label')
                    this.engineValue.removeLabel(item.id);
                else if (item.kind === 'component')
                    this.engineValue.removeComponent(item.id, detachConnected ? 'detach' : 'prevent');
            }
            catch (error) {
                this.callbacks.onStatus(error instanceof Error ? error.message : String(error), 'error');
            }
        }
        this.engineValue.clearSelection();
    }
    fit() {
        const document = this.engineValue.document;
        if (!document.componentOrder.length && !document.wireOrder.length && !document.labelOrder.length) {
            this.viewportValue = new ViewportController(completeViewport(undefined, this.shell.clientWidth, this.shell.clientHeight));
            this.render();
            this.emitViewport();
            return;
        }
        const bounds = contentBoundsFromSvgContext(document, {
            geometries: this.engineValue.geometries,
            labelPlacements: [...this.engineValue.labelPlacements],
            selection: this.engineValue.selection,
            theme: this.dark ? DEFAULT_DARK_THEME : DEFAULT_LIGHT_THEME,
            options: { showGrid: document.settings.grid.visible },
        });
        this.viewportValue.fit(bounds, 58);
        this.render();
        this.emitViewport();
    }
    zoomAtCenter(factor) {
        this.viewportValue.zoomAt({ x: this.shell.clientWidth / 2, y: this.shell.clientHeight / 2 }, factor);
        this.render();
        this.emitViewport();
    }
    resetZoom() {
        const state = this.viewportValue.state;
        const center = this.viewportValue.screenToWorld({ x: state.width / 2, y: state.height / 2 });
        const next = completeViewport({
            zoom: 1,
            pan: {
                x: state.width / 2 - center.x,
                y: state.height / 2 - center.y,
            },
        }, state.width, state.height);
        this.viewportValue = new ViewportController(next);
        this.render();
        this.emitViewport();
    }
    centerOnSelection() {
        const primary = this.engineValue.selection.primary;
        if (!primary)
            return;
        if (primary.kind === 'component') {
            const geometry = this.engineValue.geometries[primary.id];
            if (geometry) {
                this.viewportValue.fit(geometry.worldBounds, 120);
                this.render();
                this.emitViewport();
            }
            return;
        }
        if (primary.kind === 'wire') {
            const points = this.engineValue.document.wires[primary.id]?.route?.points || [];
            if (points.length) {
                const minX = Math.min(...points.map((point) => point.x));
                const minY = Math.min(...points.map((point) => point.y));
                const maxX = Math.max(...points.map((point) => point.x));
                const maxY = Math.max(...points.map((point) => point.y));
                this.viewportValue.fit({ x: minX, y: minY, width: Math.max(10, maxX - minX), height: Math.max(10, maxY - minY) }, 120);
                this.render();
                this.emitViewport();
            }
        }
    }
    select(items) {
        this.engineValue.select(items, items[0]);
    }
    /** Harness (loom) view: draws a cable sheath over every cable group in the schematic. */
    get harnessView() { return this.harnessViewValue; }
    setHarnessView(value) {
        this.harnessViewValue = value;
        this.render();
    }
    /** Asks for the drawing to follow; however often in one screen frame, it is drawn once. */
    render() {
        this.stale = true;
        this.schedule();
    }
    schedule() {
        if (!this.frame)
            this.frame = requestAnimationFrame(() => {
                this.takeMove(); // what it changes is drawn in this same frame
                this.frame = 0;
                if (this.stale)
                    this.paint();
            });
    }
    /** The newest pointer position since the last frame; the ones between would never be seen. */
    takeMove() {
        const event = this.pendingMove;
        this.pendingMove = null;
        if (!event || !this.inputEnabled)
            return;
        this.lastScreenPoint = this.eventScreenPoint(event);
        const pointer = this.pointerEvent(event);
        this.coordinates.textContent = `X ${pointer.point.x.toFixed(1)}   Y ${pointer.point.y.toFixed(1)}`;
        this.callbacks.onCoordinates(pointer.point);
        // a click with an unsteady hand selects a part, it does not move it
        if (this.pressedAt) {
            if (Math.hypot(this.lastScreenPoint.x - this.pressedAt.x, this.lastScreenPoint.y - this.pressedAt.y) < DRAG_FROM_PX)
                return;
            this.pressedAt = null;
        }
        if (this.toolValue === 'pan')
            pointer.modifiers.space = true;
        this.interaction.pointerMove(pointer);
    }
    paint() {
        this.stale = false;
        const document = this.engineValue.document;
        const options = {
            viewport: viewportWorldRect(this.viewportValue.state),
            showGrid: document.settings.grid.visible,
            showPorts: true,
            showLabels: true,
            showRouteHandles: this.showRouteHandles,
            showSelection: true,
            showDiagnostics: this.showDiagnostics,
            includeAccessibility: true,
        };
        this.canvas.innerHTML = renderEditorSvg(document, {
            geometries: this.engineValue.geometries,
            labelPlacements: [...this.engineValue.labelPlacements],
            selection: this.engineValue.selection,
            // a white core has to be seen on the light sheet too
            theme: this.dark ? DEFAULT_DARK_THEME : { ...DEFAULT_LIGHT_THEME, wireOutline: '#94a3b8' },
            options,
            overlay: this.overlay,
            drawingElements: this.drawingElements,
        });
        this.applyLoomLayer(document);
        this.applyNotes(document);
        this.shell.style.background = this.dark ? DEFAULT_DARK_THEME.background : DEFAULT_LIGHT_THEME.background;
        this.emptyState.hidden = document.componentOrder.length > 0 || document.wireOrder.length > 0 || document.labelOrder.length > 0;
    }
    /**
     * Harness (loom) overlay: groups the schematic's conductors by cable
     * (metadata.cableDefinitionId) and, for every group of 2+ cores, paints a
     * thick translucent sheath under the wires so the harness reads as a bundle
     * — the standard loom grouping used in harness schematics. Rendered after
     * the core SVG into a dedicated layer so hit-testing is unaffected.
     */
    applyLoomLayer(doc) {
        const svg = this.canvas.querySelector('svg');
        const existing = svg?.querySelector('#routecore-loom-layer');
        if (existing)
            existing.remove();
        if (!svg || !this.harnessViewValue)
            return;
        const groups = new Map();
        for (const wire of doc.wireOrder.map((id) => doc.wires[id]).filter((wire) => Boolean(wire))) {
            const groupKey = typeof wire.metadata?.cableDefinitionId === 'string' ? `def:${wire.metadata.cableDefinitionId}` :
                typeof wire.metadata?.cableName === 'string' ? `name:${wire.metadata.cableName}` :
                    (wire.kind === 'cable-core' || wire.kind === 'bundle') ? 'unassigned' : null;
            if (!groupKey)
                continue;
            const group = groups.get(groupKey) || { name: typeof wire.metadata?.cableName === 'string' ? wire.metadata.cableName : 'Harness', wires: [] };
            group.wires.push(wire);
            groups.set(groupKey, group);
        }
        const layers = [];
        let index = 0;
        for (const [groupKey, group] of groups) {
            const paths = [];
            let maxOutline = 1;
            for (const wire of group.wires) {
                if (!wire.route?.points?.length || wire.hidden)
                    continue;
                paths.push(roundedOrthogonalPath(wire.route.points, wire.routing.requestedRadius).path);
                maxOutline = Math.max(maxOutline, wire.style.outlineWidth);
            }
            if (paths.length < 2)
                continue;
            const sheathWidth = Math.max(5, (maxOutline + 3) * paths.length * 0.72);
            index += 1;
            layers.push(`<g id="routecore-loom-${index}" data-loom="${escapeXmlAttr(groupKey)}" pointer-events="none"><title>${escapeXmlAttr(group.name)} — ${paths.length} cores</title>${paths.map((path) => `<path d="${path}" fill="none" stroke="${this.dark ? '#64748b' : '#475569'}" stroke-width="${formatNumber(sheathWidth)}" stroke-opacity="${this.dark ? 0.34 : 0.4}" stroke-linecap="round" stroke-linejoin="round" vector-effect="non-scaling-stroke"/><path d="${path}" fill="none" stroke="${this.dark ? '#94a3b8' : '#1e293b'}" stroke-opacity="0.25" stroke-width="${formatNumber(sheathWidth + 1.5)}" stroke-dasharray="10 6" vector-effect="non-scaling-stroke"/>`).join('')}</g>`);
        }
        if (!layers.length)
            return;
        const layer = document.createElementNS('http://www.w3.org/2000/svg', 'g');
        layer.id = 'routecore-loom-layer';
        const wireLayer = svg.querySelector('#editor-core-wire-layer');
        const fragment = document.createRange().createContextualFragment(`<g id="routecore-loom-inner">${layers.join('')}</g>`);
        layer.append(fragment);
        if (wireLayer?.parentNode)
            svg.insertBefore(layer, wireLayer);
        else
            svg.append(layer);
    }
    applyNotes(doc) {
        const root = this.canvas.querySelector('#editor-core-wire-layer')?.parentNode || this.canvas.querySelector('svg');
        if (!root)
            return;
        if (isPlantSheet(doc))
            for (const id of doc.wireOrder) {
                const words = doc.wires[id] && wireText(doc.wires[id]);
                if (!words)
                    continue;
                const text = document.createElementNS('http://www.w3.org/2000/svg', 'text');
                text.setAttribute('class', 'wire-number');
                text.setAttribute('x', String(words.x));
                text.setAttribute('y', String(words.y));
                text.setAttribute('dy', '-5');
                text.setAttribute('text-anchor', 'middle');
                if (words.upright)
                    text.setAttribute('transform', `rotate(-90 ${words.x} ${words.y})`);
                text.textContent = words.text;
                root.appendChild(text);
            }
        for (const [id, note] of Object.entries(this.notes)) {
            const box = this.engineValue.geometries[id]?.worldBody;
            if (!box || !doc.components[id] || doc.components[id].hidden)
                continue;
            const text = document.createElementNS('http://www.w3.org/2000/svg', 'text');
            text.setAttribute('class', 'plant-note');
            text.setAttribute('x', String(box.x));
            text.setAttribute('y', String(box.y + box.height + 13));
            text.setAttribute('fill', this.dark ? '#93c5fd' : '#1d4ed8');
            // one piece per place it points to
            note.text.split(' · ').forEach((piece, index) => {
                const span = document.createElementNS('http://www.w3.org/2000/svg', 'tspan');
                span.dataset.note = id;
                span.dataset.at = String(index);
                span.textContent = piece;
                if (index) {
                    span.setAttribute('x', String(box.x));
                    span.setAttribute('dy', '12');
                }
                text.append(span);
            });
            root.appendChild(text);
        }
    }
    createInteraction() {
        const interaction = new EditorInteractionController(this.engineValue, {
            // hit tests take the zoom as it is; a dragged part snaps within 4 px instead of 8, or it sticks to every line it passes
            zoom: () => this.viewportValue.state.zoom * (this.interaction?.state.kind === 'drag-components' ? 2 : 1),
            enableTouchPan: true,
        });
        interaction.on('snapGuidesChanged', ({ guides }) => {
            this.overlay = { ...this.overlay, snapGuides: guides };
            this.render();
        });
        interaction.on('marqueeChanged', (value) => {
            this.overlay = { ...this.overlay, marquee: value.bounds && value.mode ? { bounds: value.bounds, mode: value.mode } : undefined };
            this.render();
        });
        interaction.on('connectionPreview', (value) => {
            this.overlay = {
                ...this.overlay,
                connection: value.source && value.point
                    ? { source: value.source, target: value.target, point: value.point, valid: Boolean(value.valid), reason: value.reason }
                    : undefined,
            };
            this.connectionHint.hidden = !value.source;
            this.connectionHint.textContent = value.reason || (value.valid ? 'Release to connect.' : 'Choose a target port.');
            this.connectionHint.className = `connection-hint${value.valid ? ' valid' : value.source ? ' invalid' : ''}`;
            this.render();
        });
        // The controller's delta is in drawing units under a view that this very pan moves, so it takes back part of the
        // step before: the drawing jumped between two places. The way of the pointer on the screen is what counts.
        interaction.on('panRequested', () => {
            const from = this.panFrom || this.lastScreenPoint;
            this.viewportValue.pan({ x: this.lastScreenPoint.x - from.x, y: this.lastScreenPoint.y - from.y });
            this.panFrom = { ...this.lastScreenPoint };
            this.suppressNextClick = true;
            this.render();
            this.emitViewport();
        });
        interaction.on('cursorRequested', ({ cursor }) => {
            if (this.toolValue === 'select' || this.toolValue === 'wire')
                this.shell.style.cursor = cursor;
        });
        interaction.on('contextMenuRequested', ({ point, hit }) => {
            const screenPoint = this.viewportValue.worldToScreen(point);
            this.callbacks.onContextMenu(screenPoint, point, hit);
        });
        return interaction;
    }
    bindEngineEvents() {
        this.engineValue.on('documentChanged', ({ document, reason }) => {
            this.render();
            this.callbacks.onDocumentChanged(document, reason);
        });
        this.engineValue.on('selectionChanged', ({ selection }) => {
            this.render();
            this.callbacks.onSelectionChanged(selection);
        });
        this.engineValue.on('validationChanged', () => {
            this.callbacks.onValidationChanged();
        });
        this.engineValue.on('feedback', (feedback) => {
            this.callbacks.onStatus(feedback.message, feedback.kind === 'error' ? 'error' : feedback.kind === 'warning' ? 'warning' : 'info');
        });
        this.engineValue.on('historyChanged', () => {
            this.callbacks.onSelectionChanged(this.engineValue.selection);
        });
    }
    bindDomEvents() {
        // the middle button pans: keep the browser's own scrolling (and pasting, on Linux) with that button out of it
        for (const name of ['mousedown', 'auxclick']) {
            this.shell.addEventListener(name, (event) => { if (event.button === 1 && this.inputEnabled)
                event.preventDefault(); });
        }
        this.shell.addEventListener('pointerdown', (event) => {
            if (!this.inputEnabled)
                return;
            const note = event.button === 0 ? event.target.closest('[data-note]')?.dataset : undefined;
            if (note?.note) {
                event.preventDefault();
                this.callbacks.onNote?.(note.note, Number(note.at));
                return;
            }
            // Right-click cancels an in-progress wire preview before the gesture
            // reaches the interaction controller (it would otherwise open a menu).
            if (event.button === 2 && this.toolValue === 'wire' && this.engineValue.isPreviewActive) {
                this.engineValue.cancelPreview();
                this.callbacks.onStatus('Cancelled wire drawing — press W to try again.');
                return;
            }
            this.takeMove();
            this.shell.focus();
            this.lastScreenPoint = this.eventScreenPoint(event);
            this.panFrom = { ...this.lastScreenPoint };
            this.pressedAt = { ...this.lastScreenPoint };
            const pointerEvent = this.pointerEvent(event);
            if (event.button === 0 && this.toolValue === 'component') {
                event.preventDefault();
                this.callbacks.onPlaceRequested(pointerEvent.point);
                return;
            }
            if (event.button === 0 && this.toolValue === 'label') {
                event.preventDefault();
                this.callbacks.onLabelRequested(pointerEvent.point);
                return;
            }
            if (this.toolValue === 'pan')
                pointerEvent.modifiers.space = true;
            this.pointerCapture = event.pointerId;
            this.shell.setPointerCapture(event.pointerId);
            this.interaction.pointerDown(pointerEvent);
        });
        this.shell.addEventListener('pointermove', (event) => {
            if (!this.inputEnabled)
                return;
            if (this.pointerCapture !== null && event.pointerId !== this.pointerCapture)
                return;
            this.pendingMove = event;
            this.schedule();
        });
        this.shell.addEventListener('pointerup', (event) => {
            if (!this.inputEnabled)
                return;
            this.pendingMove = event; // where it was let go counts, too
            this.takeMove();
            const pointer = this.pointerEvent(event);
            if (this.toolValue === 'pan')
                pointer.modifiers.space = true;
            // a click, not a drag: committing it would leave an undo step and a save that change nothing
            if (this.pressedAt && this.interaction.state.kind.startsWith('drag-'))
                this.interaction.pointerCancel(event.pointerId);
            else
                this.interaction.pointerUp(pointer);
            if (this.pointerCapture === event.pointerId && this.shell.hasPointerCapture(event.pointerId))
                this.shell.releasePointerCapture(event.pointerId);
            this.pressedAt = null;
            this.pointerCapture = null;
            this.suppressNextClick = false;
        });
        this.shell.addEventListener('pointercancel', (event) => {
            if (!this.inputEnabled)
                return;
            this.pendingMove = null;
            this.pressedAt = null;
            this.interaction.pointerCancel(event.pointerId);
            this.pointerCapture = null;
        });
        this.shell.addEventListener('contextmenu', (event) => {
            if (this.inputEnabled)
                event.preventDefault();
        });
        this.shell.addEventListener('wheel', (event) => {
            if (!this.inputEnabled)
                return;
            event.preventDefault();
            const bounds = this.shell.getBoundingClientRect();
            this.viewportValue.zoomAt({ x: event.clientX - bounds.left, y: event.clientY - bounds.top }, Math.exp(-event.deltaY * 0.0014));
            this.render();
            this.emitViewport();
        }, { passive: false });
        this.shell.addEventListener('dblclick', (event) => {
            if (!this.inputEnabled)
                return;
            if (this.suppressNextClick)
                return;
            const target = event.target;
            const component = target?.closest('[data-component-id]')?.dataset.componentId;
            const wire = target?.closest('[data-wire-id]')?.dataset.wireId;
            const label = target?.closest('[data-label-id]')?.dataset.labelId;
            if (component)
                this.engineValue.select([{ kind: 'component', id: component }]);
            else if (wire)
                this.engineValue.select([{ kind: 'wire', id: wire }]);
            else if (label)
                this.engineValue.select([{ kind: 'label', id: label }]);
            this.callbacks.onStatus('Use the Properties panel to edit the selected entity.');
        });
        window.addEventListener('keydown', (event) => {
            if (!this.inputEnabled)
                return;
            if (event.code === 'Space' && !isTextEntryTarget(event.target)) {
                this.spaceDown = true;
                if (!event.repeat)
                    this.shell.style.cursor = 'grab';
            }
            if (isTextEntryTarget(event.target))
                return;
            const handled = this.interaction.keyDown(event.key, {
                shift: event.shiftKey,
                alt: event.altKey,
                ctrl: event.ctrlKey,
                meta: event.metaKey,
                space: this.spaceDown,
            });
            if (handled)
                event.preventDefault();
        });
        window.addEventListener('keyup', (event) => {
            if (!this.inputEnabled)
                return;
            if (event.code === 'Space') {
                this.spaceDown = false;
                this.shell.style.cursor = cursorForTool(this.toolValue);
            }
        });
    }
    pointerEvent(event) {
        const screenPoint = this.eventScreenPoint(event);
        return {
            pointerId: event.pointerId,
            point: this.viewportValue.screenToWorld(screenPoint),
            screenPoint,
            button: (event.button === 1 ? 1 : event.button === 2 ? 2 : 0),
            buttons: event.buttons,
            pointerType: event.pointerType === 'pen' || event.pointerType === 'touch' ? event.pointerType : 'mouse',
            pressure: event.pressure,
            modifiers: {
                shift: event.shiftKey,
                alt: event.altKey,
                ctrl: event.ctrlKey,
                meta: event.metaKey,
                space: this.spaceDown,
            },
            timestamp: event.timeStamp,
        };
    }
    eventScreenPoint(event) {
        const bounds = this.shell.getBoundingClientRect();
        return { x: event.clientX - bounds.left, y: event.clientY - bounds.top };
    }
    resize() {
        const bounds = this.shell.getBoundingClientRect();
        this.viewportValue.resize(Math.max(1, bounds.width), Math.max(1, bounds.height));
        this.render();
        this.emitViewport();
    }
    emitViewport() {
        this.callbacks.onViewportChanged(this.viewportValue.state);
    }
}
//# sourceMappingURL=canvas-host.js.map