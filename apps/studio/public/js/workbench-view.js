// The 3D bench: panels, boards and models with the harness's connectors on them, and its cables lying between them at
// their real length. Everything it knows about cables comes from workbench.ts; this file draws, moves and asks.
import { buildModel, joined, moved, pinPlaces } from './part-models.js';
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { TransformControls } from 'three/addons/controls/TransformControls.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { escapeAttribute, escapeHtml } from './dom.js';
import { cableGeometry } from './workbench-cable.js';
import { add, alongCable, cableInput, matedLength, dressOf, layFlat, liesFlat, newBoard, riseOf, wideOf, widthsAlong, emptyWorkbench, lengthToCut, mountDevices, newId, newPanel, homeOf, panelDxf, placeConnectors, plugAll, plugFits, plugIn, poseOf, pullOut, readStl, settleCable, size, socketOf, socketsOf, solidsOf, sub, TriangleGrid, unit, } from './workbench.js';
/** With more connectors than this their names would cover the bench. */
const MANY_NAMES = 24;
const TOUCH_LIMIT = 400_000; // triangles of one model that cables are tried against
const COLORS = { ok: 0x38bdf8, warning: 0xf59e0b, error: 0xef4444, unknown: 0x94a3b8, chosen: 0xfde047 };
const v3 = (p) => new THREE.Vector3(p.x, p.y, p.z);
const plain = (p) => ({ x: p.x, y: p.y, z: p.z });
const half = (value) => Math.round(value * 2) / 2;
const snapped = (p) => ({ x: half(p.x), y: Math.round(p.y * 100) / 100, z: half(p.z) });
/** A plug held this far before its connector shows that letting go pushes it in; and how near, in pixels of the screen, the pointer has to come. */
const READY_MM = 9, SNAP_PX = 42;
const mm = (value) => (value === null || value === undefined ? '—' : `${Math.round(value)} mm`);
const AXES = [['+X', { x: 1, y: 0, z: 0 }], ['−X', { x: -1, y: 0, z: 0 }], ['+Y', { x: 0, y: 1, z: 0 }], ['−Y', { x: 0, y: -1, z: 0 }], ['+Z', { x: 0, y: 0, z: 1 }], ['−Z', { x: 0, y: 0, z: -1 }]];
export class WorkbenchView {
    host;
    on;
    bench = emptyWorkbench();
    cables = [];
    connectors = [];
    renderer;
    scene = new THREE.Scene();
    camera = new THREE.PerspectiveCamera(40, 1, 1, 100000);
    orbit;
    gizmo;
    pivot = new THREE.Object3D();
    bodies = new Map();
    mounts = new Map();
    tubes = new Map();
    clips = new Map();
    /** The connectors on the boards, each with a mark that shows whether the plug in hand goes in. */
    sockets = new Map();
    halves = new Map();
    /** A plug on its way into or out of its connector: how far it is drawn from its place. */
    sliding = new Map();
    grids = new Map();
    models = new Map();
    shapes = new Map();
    widths = new Map();
    reports = new Map();
    waiting = new Set();
    ray = new THREE.Raycaster();
    bar;
    badge;
    selected = null;
    placing = null;
    press = null;
    /** The arrows were asked for on a plug, which is otherwise moved by hand. */
    arrows = false;
    gizmoStart = null;
    worker = new Worker(new URL('./workbench-worker.js', import.meta.url), { type: 'module' });
    /** The cable being tried; every question has a number, so that a late answer is known as such. */
    testing = null;
    turn = 0;
    modelsKnown = false;
    drawing = false;
    boundPanel = null;
    notes = new Map();
    constructor(host, on) {
        this.host = host;
        this.on = on;
        this.renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
        this.renderer.setPixelRatio(Math.min(2, devicePixelRatio));
        this.renderer.setClearColor(0x0c1118, 1);
        this.renderer.outputColorSpace = THREE.SRGBColorSpace;
        this.bar = document.createElement('div');
        this.bar.className = 'bench-bar';
        this.bar.innerHTML = `<button data-bench="panel" title="A flat plate: a front panel, a back plate, a door">+ Panel</button><button data-bench="pcb" title="A bare circuit board, 1.6 mm">+ PCB</button><button data-bench="cabinet" title="A mounting plate with rails and the devices of the drawing set on them">+ Cabinet plate</button><button data-bench="model" title="A .glb or .stl model: an enclosure, a frame, a machine">+ Model</button><button data-bench="board" title="A board of the embeddyn Lab, with its parts">+ Lab board</button>
      <i></i><button data-bench="move" title="Move the selected thing (G)">Move</button><button data-bench="turn" title="Turn the selected thing (R)">Turn</button><button data-bench="plug" title="Push the selected plug into its connector, or all plugs when none is selected (I). By hand: drag a plug to a green connector and let go">Plug in</button><button data-bench="unplug" title="Pull the selected plug out (U). By hand: drag it away">Unplug</button><button data-bench="place" title="Click where the selected connector shall sit; it looks out of that surface (P)">Place connector</button>
      <i></i><button data-bench="gravity" title="Let the cables hang">Gravity</button><button data-bench="retest" title="Lay every cable anew and test it">Test all</button>
      <i></i><button data-bench="view-top">Top</button><button data-bench="view-front">Front</button><button data-bench="view-side">Side</button><button data-bench="fit" title="Show everything (F)">Fit</button>`;
        this.badge = document.createElement('div');
        this.badge.className = 'bench-badge';
        host.replaceChildren(this.renderer.domElement, this.bar, this.badge);
        const grid = new THREE.GridHelper(4000, 80, 0x334155, 0x1a2433);
        grid.position.y = -0.2;
        this.scene.add(grid, new THREE.HemisphereLight(0xe2e8f0, 0x1e293b, 2.4), this.pivot);
        const sun = new THREE.DirectionalLight(0xffffff, 2.2);
        sun.position.set(600, 1200, 800);
        this.scene.add(sun);
        this.camera.position.set(300, 420, 560);
        this.orbit = new OrbitControls(this.camera, this.renderer.domElement);
        this.orbit.enableDamping = false;
        this.orbit.addEventListener('change', () => this.draw());
        this.gizmo = new TransformControls(this.camera, this.renderer.domElement);
        this.gizmo.setSize(0.75);
        this.scene.add(this.gizmo.getHelper());
        this.gizmo.addEventListener('change', () => this.draw());
        this.gizmo.addEventListener('dragging-changed', (event) => {
            this.orbit.enabled = !event.value;
            if (event.value)
                this.gizmoStart = { mount: this.selected?.kind === 'connector' ? structuredClone(this.bench.mounts[this.selected.id]) : undefined, quaternion: this.pivot.quaternion.clone(), before: JSON.stringify(this.bench) };
            else {
                const moved = this.gizmoStart && this.gizmoStart.before !== JSON.stringify(this.bench);
                this.gizmoStart = null;
                if (moved)
                    this.commit('move on the 3D bench');
                else
                    this.pump();
            }
        });
        this.gizmo.addEventListener('objectChange', () => this.gizmoMoved());
        const canvas = this.renderer.domElement;
        canvas.addEventListener('pointerdown', (event) => this.pointerDown(event), true); // before the orbit takes it
        canvas.addEventListener('pointermove', (event) => this.pointerMove(event));
        canvas.addEventListener('pointerup', (event) => this.pointerUp(event));
        canvas.addEventListener('dblclick', (event) => { const hit = this.pick(event); if (hit?.what?.kind === 'cable')
            this.hold(hit.what.id, hit.at);
        else if (hit?.what?.kind === 'connector' && this.isPlug(hit.what.id))
            void this.act(this.bench.mounts[hit.what.id]?.socket ? 'unplug' : 'plug', ''); });
        host.addEventListener('contextmenu', (event) => { event.preventDefault(); event.stopPropagation(); if (this.cancel())
            return; const hit = this.pick(event); this.select(hit?.what || null); this.on.menu(event.clientX, event.clientY, this.menuFor(hit?.at)); });
        this.bar.addEventListener('click', (event) => { const name = event.target.closest('[data-bench]')?.dataset.bench; if (name)
            void this.act(name, ''); });
        new ResizeObserver(() => this.resize()).observe(host);
        this.worker.onmessage = (event) => this.answered(event.data);
        this.worker.onerror = (event) => { this.testing = null; this.waiting.clear(); this.on.status(`The cables cannot be tested: ${event.message || 'the worker did not start; reload the page'}`, true); };
        this.resize();
    }
    // --- what it shows ------------------------------------------------------------------------------------------------------
    open(bench, cables, connectors, fit = false, halves = new Map()) {
        const next = bench ? structuredClone(bench) : emptyWorkbench(), same = JSON.stringify(next) === JSON.stringify(this.bench);
        const wires = JSON.stringify(cables) !== JSON.stringify(this.cables), other = JSON.stringify(connectors.map((item) => item.parts)) !== JSON.stringify(this.connectors.map((item) => item.parts)) || [...halves.keys()].join() !== [...this.halves.keys()].join();
        this.halves = halves;
        this.cables = cables;
        this.connectors = connectors;
        this.bench = next;
        if (!same || fit) {
            this.shapes.clear();
            this.widths.clear();
            this.rebuild();
        }
        else if (other)
            this.rebuild();
        if (!same || wires || fit)
            this.testAll();
        if (this.selected && !this.exists(this.selected))
            this.select(null);
        else
            this.showPanel();
        if (fit)
            void Promise.allSettled([...this.models.values()]).then(() => this.fit());
    }
    exists(what) {
        if (what.kind === 'body')
            return this.bench.bodies.some((body) => body.id === what.id);
        if (what.kind === 'connector')
            return Boolean(this.bench.mounts[what.id]) && this.connectors.some((item) => item.id === what.id);
        if (what.kind === 'cable')
            return this.cables.some((cable) => cable.key === what.id);
        return Boolean(this.bench.cables[what.cable]?.clips.some((clip) => clip.id === what.id));
    }
    body(id) { return this.bench.bodies.find((item) => item.id === id); }
    nameOf(id) { return this.connectors.find((item) => item.id === id)?.name || id; }
    rebuild() {
        for (const map of [this.bodies, this.mounts, this.tubes, this.clips]) {
            for (const item of map.values())
                this.drop(item);
            map.clear();
        }
        for (const { group } of this.sockets.values())
            this.drop(group);
        this.sockets.clear();
        this.grids.clear();
        this.modelsKnown = false;
        this.notes.clear();
        for (const body of this.bench.bodies)
            this.drawBody(body);
        for (const item of this.connectors)
            if (this.bench.mounts[item.id])
                this.drawConnector(item);
        for (const cable of this.cables)
            this.drawCable(cable.key);
        this.attach();
        this.draw();
    }
    drop(item) {
        this.scene.remove(item);
        item.traverse((part) => { if (part.userData.shared)
            return; const mesh = part; mesh.geometry?.dispose?.(); for (const material of [mesh.material].flat()) {
            material?.map?.dispose();
            material?.dispose?.();
        } });
    }
    drawBody(body) {
        const old = this.bodies.get(body.id);
        if (old)
            this.drop(old);
        const group = new THREE.Group();
        group.matrixAutoUpdate = false;
        group.visible = !body.hidden;
        this.bodies.set(body.id, group);
        this.scene.add(group);
        if (body.panel) {
            const { width: w, height: h, thickness, cutouts } = body.panel, shape = new THREE.Shape();
            shape.moveTo(-w / 2, -h / 2).lineTo(w / 2, -h / 2).lineTo(w / 2, h / 2).lineTo(-w / 2, h / 2).closePath();
            for (const cut of cutouts) {
                const hole = new THREE.Path();
                if (cut.round)
                    hole.absellipse(cut.x, cut.z, cut.width / 2, cut.height / 2, 0, Math.PI * 2, true);
                else
                    hole.moveTo(cut.x - cut.width / 2, cut.z - cut.height / 2).lineTo(cut.x - cut.width / 2, cut.z + cut.height / 2).lineTo(cut.x + cut.width / 2, cut.z + cut.height / 2).lineTo(cut.x + cut.width / 2, cut.z - cut.height / 2).closePath();
                shape.holes.push(hole);
            }
            const geometry = new THREE.ExtrudeGeometry(shape, { depth: thickness, bevelEnabled: false, curveSegments: 32 });
            geometry.rotateX(Math.PI / 2).translate(0, thickness, 0);
            const mesh = new THREE.Mesh(geometry, this.paint(body.color, body.opacity));
            mesh.add(new THREE.LineSegments(new THREE.EdgesGeometry(geometry, 30), new THREE.LineBasicMaterial({ color: 0xcbd5e1, transparent: true, opacity: 0.45 })));
            group.add(mesh);
        }
        else if (body.model) {
            const model = body.model;
            this.model(model).then((made) => {
                if (this.bodies.get(body.id) !== group)
                    return;
                const copy = made.clone(true);
                copy.traverse((part) => { part.userData.shared = true; const mesh = part; if (mesh.isMesh && body.opacity < 1) {
                    mesh.material = [mesh.material].flat().map((material) => { const own = material.clone(); own.transparent = true; own.opacity = body.opacity; return own; })[0];
                } });
                copy.scale.setScalar(model.unitMm);
                group.add(copy);
                this.readTriangles(body.id, copy);
                this.paintSelection();
                for (const key of this.touching())
                    this.waiting.add(key);
                this.pump();
                this.draw();
            }).catch((error) => { this.notes.set(body.id, error instanceof Error ? error.message : String(error)); this.on.status(`${body.name} could not be read: ${this.notes.get(body.id)}`, true); this.showPanel(); });
        }
        for (const socket of body.sockets || [])
            this.drawSocket(body, socket);
        this.placeBody(body);
    }
    paint(color, opacity = 1) { return new THREE.MeshStandardMaterial({ color, roughness: 0.65, metalness: 0.15, transparent: opacity < 1, opacity, side: THREE.DoubleSide }); }
    model(model) {
        let made = this.models.get(model.assetId);
        if (!made) {
            made = this.on.load(model.assetId).then(async (data) => {
                if (new Uint8Array(data, 0, 4).join() === '103,108,84,70')
                    return new Promise((resolve, reject) => new GLTFLoader().parse(data, '', (gltf) => resolve(gltf.scene), (error) => reject(error instanceof Error ? error : new Error('The .glb cannot be read.'))));
                const geometry = new THREE.BufferGeometry();
                geometry.setAttribute('position', new THREE.BufferAttribute(readStl(data), 3));
                geometry.computeVertexNormals();
                return new THREE.Mesh(geometry, this.paint('#9aa8ba'));
            });
            this.models.set(model.assetId, made);
            made.catch(() => this.models.delete(model.assetId));
        }
        return made;
    }
    /** The model's triangles in the body's own millimetres, for the cables to lie on. */
    readTriangles(id, root) {
        root.updateMatrixWorld(true);
        const parent = this.bodies.get(id).matrixWorld.clone().invert(), out = [], p = new THREE.Vector3();
        let count = 0;
        root.traverse((part) => { const g = part.isMesh ? part.geometry : null; if (g)
            count += (g.index ? g.index.count : g.getAttribute('position').count) / 3; });
        if (count > TOUCH_LIMIT) {
            this.notes.set(id, `${Math.round(count / 1000)} thousand triangles are too many for the cables to lie on (at most ${TOUCH_LIMIT / 1000} thousand): cables go through it. Import a coarser model.`);
            return;
        }
        root.traverse((part) => {
            const mesh = part;
            if (!mesh.isMesh)
                return;
            const at = mesh.geometry.getAttribute('position'), index = mesh.geometry.index, matrix = parent.clone().multiply(mesh.matrixWorld);
            for (let k = 0; k < (index ? index.count : at.count); k += 1) {
                p.fromBufferAttribute(at, index ? index.getX(k) : k).applyMatrix4(matrix);
                out.push(p.x, p.y, p.z);
            }
        });
        if (out.length) {
            this.grids.set(id, new TriangleGrid(new Float32Array(out)));
            this.modelsKnown = false;
        }
    }
    placeBody(body) {
        const group = this.bodies.get(body.id), pose = poseOf(body);
        if (!group)
            return;
        group.matrix.makeBasis(v3(pose.turn({ x: 1, y: 0, z: 0 })), v3(pose.turn({ x: 0, y: 1, z: 0 })), v3(pose.turn({ x: 0, y: 0, z: 1 }))).setPosition(v3(pose.toRoom({ x: 0, y: 0, z: 0 })));
        group.updateMatrixWorld(true);
        for (const socket of body.sockets || []) {
            const drawn = this.sockets.get(`${body.id} ${socket.id}`)?.group, axis = v3(unit(pose.turn(socket.axis))), wide = v3(pose.turn(wideOf({ ...socket, bodyId: body.id, plugMm: 0 })));
            if (!drawn)
                continue;
            drawn.position.copy(v3(pose.toRoom(socket.position)));
            drawn.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(wide, axis, wide.clone().cross(axis)));
            drawn.visible = !body.hidden;
        }
    }
    // --- plugs and the boards' connectors -----------------------------------------------------------------------------------
    halfOf(mpn) { return mpn ? this.halves.get(mpn) : undefined; }
    /** How much room a board's connector takes: along its row, along its axis, across. */
    roomOf(socket) {
        const half = this.halfOf(socket.mpn), flat = liesFlat({ ...socket, bodyId: null, plugMm: 0 });
        return half ? (flat ? [half.widthMm, half.depthMm, half.heightMm] : [half.widthMm, half.heightMm, half.depthMm]) : [10, 7, 6];
    }
    drawSocket(body, socket) {
        const key = `${body.id} ${socket.id}`, old = this.sockets.get(key), half = this.halfOf(socket.mpn), flat = liesFlat({ ...socket, bodyId: null, plugMm: 0 }), [wide, long, across] = this.roomOf(socket), group = new THREE.Group();
        if (old)
            this.drop(old.group);
        if (half && !socket.drawn) {
            const mesh = buildModel(half);
            group.add(new THREE.Mesh(this.geometryOf([flat ? moved(mesh, ([x, y, z], direction) => (direction ? [-x, z, y] : [-x, z + half.depthMm / 2, y])) : mesh]), new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.6 })));
        }
        const mark = new THREE.Mesh(new THREE.BoxGeometry(wide + 2, long + 2, across + 2), new THREE.MeshBasicMaterial({ transparent: true, opacity: 0.45, depthWrite: false, depthTest: false })), label = this.label(socket.name, long + 45);
        mark.position.set(0, long / 2, flat ? across / 2 : 0);
        mark.add(new THREE.LineSegments(new THREE.EdgesGeometry(mark.geometry), new THREE.LineBasicMaterial({ color: 0xffffff, depthTest: false })));
        mark.renderOrder = mark.children[0].renderOrder = 4; // seen through what lies over it
        mark.visible = label.visible = false;
        group.add(mark, label);
        this.sockets.set(key, { group, mark, label });
        this.scene.add(group);
    }
    /** Is it a plug that belongs in a connector on this bench, or goes into one? */
    isPlug(id) { const item = this.connectors.find((one) => one.id === id); return Boolean(item) && socketsOf(this.bench).some((place) => { const fit = plugFits(item, { ...place, taken: null }); return fit.ok; }); }
    fits(id) {
        const item = this.connectors.find((one) => one.id === id);
        return item ? socketsOf(this.bench).filter((place) => !place.body.hidden).map((place) => ({ place, fit: plugFits(item, place, (other) => this.nameOf(other), homeOf(this.bench, id)) })) : [];
    }
    /** Marks the connectors for the plug in hand: green where it goes in, brightest where the drawing wants it, red where not. */
    showMarks(id, ready) {
        const states = new Map(id ? this.fits(id).map(({ place, fit }) => [`${place.body.id} ${place.socket.id}`, fit]) : []);
        for (const [key, { mark, label }] of this.sockets) {
            const fit = states.get(key), paint = mark.material;
            mark.visible = Boolean(fit);
            const aimed = ready && key === `${ready.body.id} ${ready.socket.id}`;
            label.visible = Boolean(fit?.ok && (ready ? aimed : fit.home)); // one name: more would hide the marks
            if (fit) {
                paint.color.set(fit.ok ? (fit.home ? 0x16a34a : 0xa3e635) : 0xef4444);
                paint.opacity = aimed ? 0.85 : fit.ok ? 0.6 : 0.3;
            }
        }
        this.draw();
    }
    /** The board connector nearest to the pointer; one that the plug does not go into only when the pointer is right on it. */
    socketAt(id, event) {
        const box = this.renderer.domElement.getBoundingClientRect(), near = [];
        this.camera.updateMatrixWorld();
        for (const { place, fit } of this.fits(id)) {
            const pose = poseOf(place.body), long = this.roomOf(place.socket)[1], spots = [0, long, long + 15].map((far) => v3(pose.toRoom(add(place.socket.position, place.socket.axis, far))).project(this.camera));
            const gap = Math.min(...spots.map((p) => (p.z > 1 ? Infinity : Math.hypot((p.x + 1) / 2 * box.width + box.left - event.clientX, (1 - p.y) / 2 * box.height + box.top - event.clientY))));
            if (gap < (fit.ok ? SNAP_PX : SNAP_PX / 2))
                near.push({ gap, place, fit });
        }
        return near.sort((a, b) => a.gap - b.gap)[0] || null;
    }
    /** Pushes a plug in, seen to slide home. */
    push(id, place) {
        const item = this.connectors.find((one) => one.id === id), fit = item && plugFits(item, place, (other) => this.nameOf(other), homeOf(this.bench, id));
        if (!item || !fit)
            return;
        if (!fit.ok) {
            this.on.status(`${fit.why}.`, true);
            return;
        }
        plugIn(this.bench, id, place, item.parts, this.halfOf(place.socket.mpn));
        this.arrows = false;
        this.selected = { kind: 'connector', id };
        this.drawConnector(item);
        this.showMarks(null);
        this.paintSelection();
        this.commit('plug in on the 3D bench');
        this.slide(id, READY_MM);
        this.on.status(fit.why ? `${item.name} is in ${place.socket.name} on ${place.body.name}. ${fit.why}.` : `${item.name} is plugged into ${place.socket.name} on ${place.body.name}.`, Boolean(fit.why));
    }
    pull(id) {
        const item = this.connectors.find((one) => one.id === id), place = socketOf(this.bench, id);
        if (!item || !place)
            return;
        const before = this.bench.mounts[id].plugMm;
        pullOut(this.bench, id, item.parts);
        this.drawConnector(item);
        this.commit('unplug on the 3D bench');
        this.slide(id, -Math.max(0, before));
        this.on.status(`${item.name} is out of ${place.socket.name}. Drag it to a green connector to plug it in.`);
    }
    slide(id, from) {
        const start = performance.now(), step = () => {
            const part = Math.min(1, (performance.now() - start) / 260);
            if (part < 1) {
                this.sliding.set(id, from * (1 - part * part));
                window.setTimeout(step, 16);
            }
            else
                this.sliding.delete(id);
            this.placeConnector(id);
            this.draw();
        };
        step();
    }
    drawConnector(item) {
        const old = this.mounts.get(item.id);
        if (old)
            this.drop(old);
        const mount = this.bench.mounts[item.id], group = new THREE.Group(), dress = this.dressAt(item.id), ffc = dress?.look === 'ffc', rise = dress ? riseOf(mount, dress) : 0, plug = Boolean(mount.socket) || this.isPlug(item.id), real = this.realParts(item, mount, dress);
        let house;
        if (real) {
            house = new THREE.Mesh(real, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.6 }));
            house.userData.plain = 0xffffff;
        }
        else {
            const long = Math.max(6, Math.ceil(item.ports / (item.ports > 6 ? 2 : 1)) * 2.54 + 3), wide = item.ports > 6 ? 8 : 6;
            house = new THREE.Mesh(new THREE.BoxGeometry(long, mount.plugMm, wide), this.paint('#e2e8f0'));
            house.position.set(0, mount.plugMm / 2, rise);
            house.add(new THREE.LineSegments(new THREE.EdgesGeometry(house.geometry), new THREE.LineBasicMaterial({ color: 0x475569 })));
        }
        const way = new THREE.ArrowHelper(new THREE.Vector3(0, 1, 0), new THREE.Vector3(0, mount.plugMm, rise), ffc ? 10 : 22, 0x34d399, ffc ? 3 : 7, ffc ? 2.5 : 5);
        way.traverse((part) => { part.raycast = () => undefined; });
        way.visible = !plug;
        const name = this.label(item.name, mount.plugMm + (plug ? 12 : 30));
        group.userData.name = name;
        if (plug) {
            Reflect.deleteProperty(name, 'raycast');
            group.userData.handle = name;
        } // a small plug is held by its name
        group.add(house, way, name);
        this.mounts.set(item.id, group);
        this.scene.add(group);
        this.paintNames();
        this.placeConnector(item.id);
    }
    /** The real plug and the board's half under it, in the connector's own place: y the way its cable leaves, z away from the board when it lies. */
    realParts(item, mount, dress) {
        const flat = liesFlat(mount), parts = item.parts, meshes = [];
        const lying = (mesh, back) => moved(mesh, ([x, y, z], direction) => (direction ? [-x, z, y] : [-x, z + back, y]));
        if (dress?.look === 'ffc') {
            const own = parts?.header?.form === 'ffc-connector' ? parts.header : parts?.side?.form === 'ffc-connector' ? parts.side : null;
            const model = own || { form: 'ffc-connector', pins: Math.max(1, Math.round(dress.widthMm / dress.pitchMm) - 1), pitchMm: dress.pitchMm, widthMm: dress.widthMm + 4, depthMm: 5.4, heightMm: 2, color: '#e6dfc8' };
            meshes.push(flat ? lying(buildModel(model), model.depthMm / 2) : moved(buildModel({ ...model, heightMm: mount.plugMm, depthMm: 3 }), (p) => p));
        }
        else {
            if (!parts?.plug && !parts?.header && !parts?.side)
                return null;
            const half = mount.socket || this.isPlug(item.id) ? undefined : flat ? parts.side : parts.header, plug = parts.plug; // the board has its half already
            if (half)
                meshes.push(flat ? lying(buildModel(half), half.depthMm / 2) : buildModel(half));
            if (plug) {
                const start = mount.plugMm - plug.heightMm, middle = dress ? riseOf(mount, dress) : plug.depthMm / 2;
                meshes.push(moved(buildModel(plug), ([x, y, z], direction) => (direction ? [x, y, z] : [x, y + start, flat ? z + middle : z])));
            }
            if (!meshes.length)
                return null;
        }
        return this.geometryOf(meshes);
    }
    geometryOf(meshes) {
        const mesh = joined(...meshes), geometry = new THREE.BufferGeometry(), paint = new THREE.Color();
        for (let k = 0; k < mesh.colors.length; k += 3) {
            paint.setRGB(mesh.colors[k], mesh.colors[k + 1], mesh.colors[k + 2], THREE.SRGBColorSpace);
            mesh.colors[k] = paint.r;
            mesh.colors[k + 1] = paint.g;
            mesh.colors[k + 2] = paint.b;
        }
        geometry.setAttribute('position', new THREE.Float32BufferAttribute(mesh.positions, 3));
        geometry.setAttribute('normal', new THREE.Float32BufferAttribute(mesh.normals, 3));
        geometry.setAttribute('color', new THREE.Float32BufferAttribute(mesh.colors, 3));
        return geometry;
    }
    /** Gives a connector the length and height of its real parts, for the way it sits. */
    fitToPart(id) {
        const mount = this.bench.mounts[id], parts = this.connectors.find((item) => item.id === id)?.parts;
        if (!mount || mount.socket || this.dressAt(id)?.look === 'ffc')
            return;
        const length = this.isPlug(id) && parts?.plug ? parts.plug.heightMm : matedLength(parts, liesFlat(mount));
        if (length !== null)
            mount.plugMm = length;
        if (parts?.plug)
            mount.riseMm = Math.max(parts.plug.depthMm, liesFlat(mount) && !this.isPlug(id) ? parts.side?.heightMm || 0 : 0) / 2;
    }
    /** What the library knows of a connector, for its panel. */
    partRow(id, mount) {
        const parts = this.connectors.find((item) => item.id === id)?.parts;
        if (!parts)
            return '<div class="hint">Its part number is not in the library, so a plain block stands for it.</div>';
        const flat = liesFlat(mount), length = mount.socket || this.isPlug(id) ? null : matedLength(parts, flat), half = mount.socket ? socketOf(this.bench, id)?.socket.mpn : this.isPlug(id) ? undefined : flat ? parts.sideMpn : parts.headerMpn;
        return `<div class="hint">${escapeHtml([parts.plugMpn, half && `on ${half}`].filter(Boolean).join(' ') || 'From the library')}${flat && !mount.socket && !this.isPlug(id) && !parts.side && parts.plug ? ': no side-entry header is known for it' : ''}</div>${length !== null && Math.abs(length - mount.plugMm) > 0.05 ? `<div class="button-row"><button class="secondary-button" data-bench="fit-part">Take the part's ${length} mm</button></div>` : ''}`;
    }
    /** The cable that decides how a connector looks: the first on it. */
    dressAt(id) { const cable = this.cables.find((item) => item.a === id || item.b === id); return cable && dressOf(cable, this.bench.cables[cable.key]); }
    /** Where the other end of a connector's cable is, in the body of the connector. */
    otherEnd(id) {
        const cable = this.cables.find((item) => item.a === id || item.b === id), other = cable && this.bench.mounts[cable.a === id ? cable.b : cable.a], mount = this.bench.mounts[id];
        return other && mount ? poseOf(this.body(mount.bodyId)).toBody(poseOf(this.body(other.bodyId)).toRoom(other.position)) : null;
    }
    /** Sits a connector on a surface; one that lay flat, or has an FFC, lies flat there too. */
    sit(id, body, position, out) {
        const before = this.bench.mounts[id], plug = this.isPlug(id), flat = plug || before ? plug || liesFlat(before) : this.dressAt(id)?.look === 'ffc', mount = { ...before, plugMm: before?.plugMm ?? (this.dressAt(id)?.look === 'ffc' ? 5 : 15), bodyId: body, position, axis: out, up: out };
        delete mount.socket;
        this.bench.mounts[id] = mount;
        if (flat)
            layFlat(mount, this.otherEnd(id) || { x: 1000, y: 0, z: 0 });
        if (!before || plug)
            this.fitToPart(id);
    }
    label(text, high) {
        const canvas = document.createElement('canvas'), pen = canvas.getContext('2d');
        pen.font = '600 40px sans-serif';
        canvas.width = Math.ceil(pen.measureText(text).width) + 28;
        canvas.height = 56;
        pen.font = '600 40px sans-serif';
        pen.fillStyle = 'rgba(12,17,24,.82)';
        pen.fillRect(0, 0, canvas.width, canvas.height);
        pen.fillStyle = '#e2e8f0';
        pen.textBaseline = 'middle';
        pen.fillText(text, 14, 30);
        const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: new THREE.CanvasTexture(canvas), depthTest: false, sizeAttenuation: false }));
        sprite.scale.set((canvas.width / canvas.height) * 0.026, 0.026, 1);
        sprite.position.y = high;
        sprite.renderOrder = 5;
        sprite.raycast = () => undefined;
        return sprite;
    }
    placeConnector(id) {
        const group = this.mounts.get(id), mount = this.bench.mounts[id];
        if (!group || !mount)
            return;
        const pose = poseOf(this.body(mount.bodyId)), axis = v3(unit(pose.turn(mount.axis)));
        group.position.copy(v3(pose.toRoom(mount.position))).addScaledVector(axis, this.sliding.get(id) || 0);
        const wide = v3(pose.turn(wideOf(mount)));
        group.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(wide, axis, wide.clone().cross(axis)));
        group.visible = !this.body(mount.bodyId)?.hidden;
    }
    /** Where the wires go into the real plug; `side` is how the cable's own axes lie at that end. */
    placesOf(id, side) {
        const plug = this.connectors.find((item) => item.id === id)?.parts?.plug;
        return plug && pinPlaces(plug).map(([x, z]) => [x, z * side]);
    }
    drawCable(key) {
        const cable = this.cables.find((item) => item.key === key), points = this.shapes.get(key), old = this.tubes.get(key);
        if (old) {
            this.drop(old);
            this.tubes.delete(key);
        }
        for (const [id, mesh] of this.clips)
            if (mesh.userData.cable === key) {
                this.drop(mesh);
                this.clips.delete(id);
            }
        if (!cable)
            return;
        const own = this.bench.cables[key], dress = dressOf(cable, own), thick = dress.look === 'ribbon' || dress.look === 'ffc' ? 5 : dress.diameterMm;
        for (const clip of own?.clips || []) {
            const ball = new THREE.Mesh(new THREE.TorusGeometry(Math.max(3, thick * 0.9), Math.max(1, thick * 0.22), 10, 20), this.paint('#f8fafc'));
            ball.position.copy(v3(poseOf(this.body(clip.bodyId)).toRoom(clip.position)));
            if (points && points.length > 2) {
                const k = Math.max(1, Math.min(points.length - 2, alongCable(points, plain(ball.position)).index));
                ball.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), v3(unit(sub(points[k + 1], points[k - 1]))));
            }
            ball.userData = { cable: key };
            this.clips.set(clip.id, ball);
            this.scene.add(ball);
        }
        if (!points || points.length < 2)
            return;
        const ports = (id) => this.connectors.find((item) => item.id === id)?.ports || 1, wide = (id) => { const mount = this.bench.mounts[id]; return poseOf(this.body(mount.bodyId)).turn(wideOf(mount)); };
        if (!this.bench.mounts[cable.a] || !this.bench.mounts[cable.b])
            return;
        const known = this.widths.get(key), widths = known?.length === points.length ? known : widthsAlong(points, wide(cable.a), wide(cable.b));
        const drawing = { points, widths, dress, cores: cable.cores || [], portsA: ports(cable.a), portsB: ports(cable.b), placesA: this.placesOf(cable.a, -1), placesB: this.placesOf(cable.b, 1), fine: this.cables.length <= 24 }, tube = new THREE.Group();
        tube.add(new THREE.Mesh(cableGeometry(drawing), new THREE.MeshStandardMaterial({ vertexColors: true, roughness: dress.look === 'ribbon' ? 0.75 : 0.5, side: THREE.DoubleSide })));
        // around it, what the test says: seen only when there is something to say, or when it is selected
        tube.add(new THREE.Mesh(cableGeometry(drawing, 1.1), new THREE.MeshBasicMaterial({ transparent: true, side: THREE.BackSide })));
        this.tubes.set(key, tube);
        this.scene.add(tube);
        this.colorCable(key);
    }
    level(key) {
        const report = this.reports.get(key);
        if (!report)
            return 'unknown';
        return report.findings.some((item) => item.level === 'error') ? 'error' : report.findings.length ? 'warning' : 'ok';
    }
    colorCable(key) {
        const chosen = this.selected?.kind === 'cable' && this.selected.id === key, level = this.level(key), halo = this.tubes.get(key)?.children[1];
        if (!halo)
            return;
        halo.material.color.set(level === 'error' || level === 'warning' ? COLORS[level] : COLORS.chosen);
        halo.material.opacity = chosen ? 1 : 0.85;
        halo.visible = chosen || level === 'error' || level === 'warning';
    }
    /** On a full bench only the names that are asked for: those of the selected connector or cable, and of plugs that hang loose. */
    paintNames() {
        const what = this.selected, key = what?.kind === 'cable' ? what.id : what?.kind === 'clip' ? what.cable : '', cable = this.cables.find((item) => item.key === key), many = this.mounts.size > MANY_NAMES;
        for (const [id, group] of this.mounts)
            group.userData.name.visible = !many || !this.bench.mounts[id]?.bodyId || (what?.kind === 'connector' && what.id === id) || cable?.a === id || cable?.b === id;
    }
    paintSelection() {
        this.paintNames();
        for (const key of this.tubes.keys())
            this.colorCable(key);
        for (const [id, group] of this.mounts)
            group.children[0].material.color.set(this.selected?.kind === 'connector' && this.selected.id === id ? COLORS.chosen : group.children[0].userData.plain ?? 0xe2e8f0);
        for (const [id, mesh] of this.clips)
            mesh.material.color.set(this.selected?.kind === 'clip' && this.selected.id === id ? COLORS.chosen : 0xf8fafc);
        for (const [id, group] of this.bodies) {
            const old = group.getObjectByName('chosen');
            if (old) {
                group.remove(old);
                this.drop(old);
            }
            if (this.selected?.kind !== 'body' || this.selected.id !== id || !group.children.length)
                continue;
            const world = group.matrixWorld.clone(), box = new THREE.Box3();
            group.matrix.identity();
            group.updateMatrixWorld(true);
            box.setFromObject(group);
            group.matrix.copy(world);
            group.updateMatrixWorld(true);
            const frame = new THREE.Box3Helper(box, COLORS.chosen);
            frame.name = 'chosen';
            frame.raycast = () => undefined;
            group.add(frame);
            frame.updateMatrixWorld(true);
        }
    }
    /** Keeps the depth steps fine enough for the thin layers of a flat cable, near and far. */
    nearness() {
        const near = Math.max(0.5, Math.min(200, this.camera.position.distanceTo(this.orbit.target) * 0.06));
        if (Math.abs(near - this.camera.near) > near * 0.1) {
            this.camera.near = near;
            this.camera.updateProjectionMatrix();
        }
    }
    draw() { if (this.drawing)
        return; this.drawing = true; requestAnimationFrame(() => { this.drawing = false; this.nearness(); this.renderer.render(this.scene, this.camera); }); }
    resize() { const w = this.host.clientWidth, h = this.host.clientHeight; if (!w || !h)
        return; this.renderer.setSize(w, h, false); this.camera.aspect = w / h; this.camera.updateProjectionMatrix(); this.draw(); }
    fit(way) {
        const box = new THREE.Box3();
        for (const group of [...this.bodies.values(), ...this.mounts.values(), ...this.tubes.values()])
            if (group.visible)
                box.expandByObject(group);
        if (box.isEmpty())
            box.set(new THREE.Vector3(-200, 0, -150), new THREE.Vector3(200, 100, 150));
        const ball = box.getBoundingSphere(new THREE.Sphere()), look = way ? v3(way) : this.camera.position.clone().sub(this.orbit.target);
        this.orbit.target.copy(ball.center);
        this.camera.position.copy(ball.center).addScaledVector(look.normalize(), Math.max(60, ball.radius) / Math.sin((this.camera.fov * Math.PI) / 360) * 1.02 / Math.min(1, this.camera.aspect));
        this.orbit.update();
        this.draw();
    }
    screenshot() { this.nearness(); this.renderer.render(this.scene, this.camera); return this.renderer.domElement.toDataURL('image/png'); }
    // --- trying the cables ----------------------------------------------------------------------------------------------------
    get busy() { return this.waiting.size + (this.testing ? 1 : 0); }
    touching() { return this.cables.filter((cable) => this.bench.mounts[cable.a] && this.bench.mounts[cable.b]).map((cable) => cable.key); }
    testAll() {
        for (const key of [...this.reports.keys()])
            if (!this.touching().includes(key)) {
                this.reports.delete(key);
                this.shapes.delete(key);
                this.drawCable(key);
            }
        for (const key of this.touching())
            this.waiting.add(key);
        this.pump();
    }
    /** One cable after the other in the worker, so that the page stays quick however many there are. */
    pump() {
        if (this.testing || this.press?.folding || this.gizmoStart)
            return;
        const key = this.waiting.values().next().value, cable = this.cables.find((item) => item.key === key);
        if (key === undefined) {
            this.showResults();
            return;
        }
        this.waiting.delete(key);
        if (!cable) {
            this.pump();
            return;
        }
        if (!this.modelsKnown) {
            this.modelsKnown = true;
            this.worker.postMessage({ kind: 'models', triangles: new Map([...this.grids].map(([id, grid]) => [id, grid.triangles])) });
        }
        this.testing = { key, turn: ++this.turn };
        this.worker.postMessage({ kind: 'test', turn: this.turn, bench: this.bench, cable });
        this.showResults();
    }
    answered({ turn, key, report, done, error }) {
        if (this.testing?.turn !== turn)
            return;
        if (done)
            this.testing = null;
        if (error)
            this.on.status(`A cable could not be tested: ${error}`, true);
        // asked again meanwhile, or being moved: this answer is about how it was
        if (report && !this.waiting.has(key) && !this.press?.folding && !this.gizmoStart && this.touching().includes(key)) {
            this.reports.set(key, report);
            this.shapes.set(key, report.points);
            this.widths.set(key, report.widths);
            this.drawCable(key);
            this.paintSelection();
            this.draw();
            this.showResults();
        }
        if (done)
            this.pump();
    }
    /** While something is dragged: the cables on it follow from where they lie. */
    follow(only) {
        const what = this.selected, until = performance.now() + 30, solids = solidsOf(this.bench, this.grids);
        for (const cable of this.cables) {
            if (only ? cable.key !== only : what?.kind === 'connector' && cable.a !== what.id && cable.b !== what.id)
                continue;
            if (what?.kind === 'body' && !only && ![this.bench.mounts[cable.a]?.bodyId, this.bench.mounts[cable.b]?.bodyId, ...(this.bench.cables[cable.key]?.clips || []).map((clip) => clip.bodyId)].includes(what.id))
                continue;
            const input = cableInput(this.bench, cable, solids), before = this.shapes.get(cable.key);
            if (!input)
                continue;
            if (!(input.lengthMm > 0))
                input.lengthMm = this.reports.get(cable.key)?.neededMm || size(sub(input.a.at, input.b.at));
            this.shapes.set(cable.key, settleCable(input, before, 25).points);
            this.widths.delete(cable.key);
            this.drawCable(cable.key);
            if (performance.now() > until)
                break;
        }
        this.draw();
    }
    commit(reason) { this.on.changed(structuredClone(this.bench), reason); this.attach(); this.testAll(); this.showPanel(); }
    /** A change of the numbers: drawn anew and kept. */
    change(reason, make) { make(); this.rebuild(); this.commit(reason); }
    // --- the mouse ------------------------------------------------------------------------------------------------------------
    aim(event) {
        const box = this.renderer.domElement.getBoundingClientRect();
        this.ray.setFromCamera(new THREE.Vector2(((event.clientX - box.left) / box.width) * 2 - 1, 1 - ((event.clientY - box.top) / box.height) * 2), this.camera);
    }
    pick(event) {
        this.aim(event);
        this.scene.updateMatrixWorld(); // what was just rebuilt may not have been drawn yet
        let best = null;
        const look = (what, item, before = 0) => {
            if (!item.visible)
                return;
            const hit = this.ray.intersectObject(item, true).find((found) => found.object.isMesh);
            if (hit && (!best || hit.distance - before < best.distance))
                best = { distance: hit.distance - before, what, at: plain(hit.point) };
        };
        for (const [id, item] of this.mounts) {
            const hit = item.visible && item.userData.handle?.visible ? this.ray.intersectObject(item.userData.handle, false)[0] : undefined;
            if (hit && (!best || hit.distance < best.distance))
                best = { distance: hit.distance, what: { kind: 'connector', id }, at: plain(item.position) };
        }
        if (best)
            return best; // names are drawn over everything
        for (const [id, item] of this.bodies)
            look({ kind: 'body', id }, item);
        for (const [id, item] of this.tubes)
            look({ kind: 'cable', id }, item, 2); // small things win over what they lie on
        for (const [id, item] of this.mounts)
            look({ kind: 'connector', id }, item, 3);
        for (const [id, item] of this.clips)
            look({ kind: 'clip', id, cable: item.userData.cable }, item, 4);
        return best;
    }
    /** Where the pointer meets a panel or model, with the way that surface looks; in the room. */
    surface(event) {
        this.aim(event);
        let best = null;
        for (const body of this.bench.bodies) {
            const group = this.bodies.get(body.id);
            if (!group || body.hidden)
                continue;
            const hit = this.ray.intersectObject(group, true).find((found) => found.object.isMesh && found.face);
            if (!hit || (best && hit.distance >= best.distance))
                continue;
            const out = hit.face.normal.clone().transformDirection(hit.object.matrixWorld);
            if (out.dot(this.ray.ray.direction) > 0)
                out.negate();
            best = { body, at: plain(hit.point), out: plain(out), distance: hit.distance };
        }
        return best;
    }
    pointerDown(event) {
        if (event.button !== 0 || this.gizmo.axis)
            return;
        const hit = this.placing ? null : this.pick(event), what = hit?.what || null;
        this.press = { x: event.clientX, y: event.clientY, what, at: hit?.at || { x: 0, y: 0, z: 0 }, folding: false, before: JSON.stringify(this.bench) };
        if (what && what.kind !== 'body') {
            this.orbit.enabled = false;
            this.renderer.domElement.setPointerCapture(event.pointerId);
        }
    }
    pointerMove(event) {
        const press = this.press;
        if (!press || !press.what || press.what.kind === 'body')
            return;
        if (!press.folding) {
            if (Math.hypot(event.clientX - press.x, event.clientY - press.y) < 4)
                return;
            press.folding = true;
            this.gizmo.detach();
            if (press.what.kind === 'cable') {
                const cable = press.what.id;
                press.what = { kind: 'clip', cable, id: this.addClip(cable, press.at) };
            }
            this.selected = press.what;
            if (press.what.kind === 'connector' && this.isPlug(press.what.id))
                this.showMarks(press.what.id);
        }
        const on = this.surface(event), what = press.what;
        if (what.kind === 'connector' && this.isPlug(what.id)) {
            this.carry(what.id, event, on, press);
            this.paintSelection();
            return;
        }
        if (what.kind === 'connector') {
            if (!on)
                return;
            const mount = this.bench.mounts[what.id], pose = poseOf(on.body);
            const out = this.square(pose.turnBack(on.out)), at = snapped(pose.toBody(on.at));
            if (mount.bodyId !== on.body.id || !mount.up || Math.abs(size(sub(mount.up, out))) > 0.01)
                this.sit(what.id, on.body.id, at, out);
            else
                mount.position = at;
            this.placeConnector(what.id);
            this.follow();
        }
        else if (what.kind === 'clip') {
            const clip = this.bench.cables[what.cable].clips.find((item) => item.id === what.id), cable = this.cables.find((item) => item.key === what.cable);
            const radius = dressOf(cable, this.bench.cables[what.cable]).diameterMm / 2;
            if (on) {
                clip.bodyId = on.body.id;
                clip.position = snapped(poseOf(on.body).toBody(add(on.at, on.out, radius)));
            }
            else {
                const plane = new THREE.Plane().setFromNormalAndCoplanarPoint(this.camera.getWorldDirection(new THREE.Vector3()), v3(press.at)), at = this.ray.ray.intersectPlane(plane, new THREE.Vector3());
                if (at) {
                    clip.bodyId = null;
                    clip.position = snapped(plain(at));
                }
            }
            this.follow(what.cable);
        }
        this.paintSelection();
    }
    /** A plug in the hand: it turns towards a connector it goes into, lies on what is under it, or hangs in the air. */
    carry(id, event, on, press) {
        const item = this.connectors.find((one) => one.id === id), near = this.socketAt(id, event);
        const say = (text, bad = false) => { if (press.said !== text) {
            press.said = text;
            if (text)
                this.on.status(text, bad);
        } };
        const ready = near?.fit.ok ? near.place : undefined;
        if (ready?.socket !== press.ready?.socket)
            this.showMarks(id, ready);
        press.ready = ready;
        if (press.ready) {
            plugIn(this.bench, id, press.ready, item.parts, this.halfOf(press.ready.socket.mpn)).plugMm += READY_MM;
            say(`Let go: ${item.name} goes into ${press.ready.socket.name} on ${press.ready.body.name}.${near.fit.why ? ` ${near.fit.why}.` : ''}`);
        }
        else {
            const mount = this.bench.mounts[id];
            if (on) {
                const pose = poseOf(on.body);
                this.sit(id, on.body.id, snapped(pose.toBody(on.at)), this.square(pose.turnBack(on.out)));
            }
            else {
                const plane = new THREE.Plane().setFromNormalAndCoplanarPoint(this.camera.getWorldDirection(new THREE.Vector3()), v3(press.at)), at = this.ray.ray.intersectPlane(plane, new THREE.Vector3()), axis = poseOf(this.body(mount.bodyId)).turn(mount.axis), long = item.parts?.plug?.heightMm ?? 10;
                if (at)
                    this.bench.mounts[id] = { bodyId: null, position: snapped(add(plain(at), axis, -long / 2)), axis, plugMm: long, ...(mount.rollDeg ? { rollDeg: mount.rollDeg } : {}) };
            }
            say(near ? `${near.fit.why}.` : `${item.name}: drag it to a green connector and let go.`);
        }
        this.drawConnector(item);
        this.follow();
    }
    pointerUp(event) {
        const press = this.press;
        this.press = null;
        if (!this.gizmo.dragging)
            this.orbit.enabled = true;
        if (!press || event.button !== 0)
            return;
        this.showMarks(null);
        if (press.folding && press.what?.kind === 'connector' && press.ready) {
            this.push(press.what.id, press.ready);
            return;
        }
        if (press.folding) {
            this.selected = press.what;
            this.paintSelection();
            this.commit(press.what?.kind === 'connector' ? 'move a connector on the 3D bench' : 'fold a cable on the 3D bench');
            return;
        }
        if (Math.hypot(event.clientX - press.x, event.clientY - press.y) > 4)
            return;
        if (this.placing) {
            this.putConnector(this.placing, event);
            return;
        }
        this.select(press.what);
    }
    /** An axis that is square to the body but for a rounding error is made exactly so. */
    square(axis) { const a = unit(axis), hit = AXES.find(([, way]) => way.x * a.x + way.y * a.y + way.z * a.z > 0.9999); return hit ? { ...hit[1] } : a; }
    putConnector(id, event) {
        const near = this.isPlug(id) ? this.socketAt(id, event) : null;
        if (near) {
            if (near.fit.ok)
                this.placing = null;
            else
                this.showMarks(id);
            this.push(id, near.place);
            return;
        }
        const on = this.surface(event);
        if (!on) {
            this.on.status('Click on a panel or a model.', true);
            return;
        }
        const pose = poseOf(on.body);
        this.placing = null;
        this.selected = { kind: 'connector', id };
        this.change('place a connector on the 3D bench', () => this.sit(id, on.body.id, snapped(pose.toBody(on.at)), this.square(pose.turnBack(on.out))));
        this.on.status(`${this.nameOf(id)} sits on ${on.body.name}.`);
    }
    own(key) { return (this.bench.cables[key] ||= { clips: [] }); }
    addClip(key, at) {
        const own = this.own(key), id = newId(this.bench, 'clip'), points = this.shapes.get(key) || [], place = alongCable(points, at).index;
        const before = own.clips.filter((clip) => alongCable(points, poseOf(this.body(clip.bodyId)).toRoom(clip.position)).index < place).length;
        own.clips.splice(before, 0, { id, bodyId: null, position: snapped(at) });
        return id;
    }
    hold(key, at) { const id = this.addClip(key, at); this.selected = { kind: 'clip', id, cable: key }; this.rebuild(); this.commit('hold a cable on the 3D bench'); }
    attach() {
        const what = this.selected;
        this.gizmo.detach();
        this.pivot.rotation.set(0, 0, 0);
        if (!what || !this.exists(what) || what.kind === 'cable' || (what.kind === 'connector' && (this.bench.mounts[what.id].socket || (this.isPlug(what.id) && !this.arrows)))) {
            this.draw();
            return;
        }
        if (what.kind === 'body') {
            const body = this.body(what.id);
            this.pivot.position.copy(v3(body.position));
            this.pivot.rotation.set(...[body.rotationDeg.x, body.rotationDeg.y, body.rotationDeg.z].map((deg) => (deg * Math.PI) / 180));
        }
        else if (what.kind === 'connector') {
            const mount = this.bench.mounts[what.id];
            this.pivot.position.copy(v3(poseOf(this.body(mount.bodyId)).toRoom(mount.position)));
        }
        else {
            const clip = this.bench.cables[what.cable].clips.find((item) => item.id === what.id);
            this.pivot.position.copy(v3(poseOf(this.body(clip.bodyId)).toRoom(clip.position)));
            this.gizmo.setMode('translate');
        }
        this.gizmo.setTranslationSnap(0.5);
        this.gizmo.setRotationSnap(Math.PI / 36);
        this.pivot.updateMatrixWorld(true);
        this.gizmo.attach(this.pivot);
        this.draw();
    }
    gizmoMoved() {
        const what = this.selected;
        if (!what || !this.gizmoStart)
            return;
        if (what.kind === 'body') {
            const body = this.body(what.id), turn = new THREE.Euler().setFromQuaternion(this.pivot.quaternion, 'XYZ'), deg = (value) => Math.round((value * 180) / Math.PI * 100) / 100 + 0;
            body.position = plain(this.pivot.position);
            body.rotationDeg = { x: deg(turn.x), y: deg(turn.y), z: deg(turn.z) };
            this.placeBody(body);
            for (const [id, mount] of Object.entries(this.bench.mounts))
                if (mount.bodyId === body.id)
                    this.placeConnector(id);
        }
        else if (what.kind === 'connector') {
            const mount = this.bench.mounts[what.id], pose = poseOf(this.body(mount.bodyId)), start = this.gizmoStart.mount;
            mount.position = pose.toBody(plain(this.pivot.position));
            mount.axis = this.square(pose.turnBack(plain(v3(pose.turn(start.axis)).applyQuaternion(this.pivot.quaternion.clone().multiply(this.gizmoStart.quaternion.clone().invert())))));
            this.placeConnector(what.id);
        }
        else if (what.kind === 'clip') {
            const clip = this.bench.cables[what.cable].clips.find((item) => item.id === what.id);
            clip.position = poseOf(this.body(clip.bodyId)).toBody(plain(this.pivot.position));
        }
        this.follow(what.kind === 'clip' ? what.cable : undefined);
    }
    select(what) {
        if (what?.kind !== 'connector' || this.selected?.kind !== 'connector' || what.id !== this.selected.id)
            this.arrows = false;
        this.selected = what;
        if (this.placing && what?.kind !== 'connector')
            this.placing = null;
        this.showMarks(this.placing);
        this.attach();
        this.paintSelection();
        this.showPanel();
    }
    /** Ends what is being done; true when there was something. */
    cancel() {
        if (this.placing) {
            this.placing = null;
            this.showMarks(null);
            this.on.status('Placing cancelled.');
            this.showPanel();
            return true;
        }
        const before = this.press?.folding ? this.press.before : this.gizmoStart?.before;
        if (!before)
            return false;
        this.press = null;
        this.showMarks(null);
        this.gizmoStart = null;
        this.gizmo.reset();
        this.gizmo.detach();
        this.orbit.enabled = true;
        this.bench = JSON.parse(before);
        this.shapes.clear();
        this.widths.clear();
        this.rebuild();
        this.testAll();
        this.select(null);
        return true;
    }
    key(event) {
        if (event.ctrlKey || event.metaKey || event.altKey)
            return false;
        const name = { g: 'move', r: 'turn', p: 'place', i: 'plug', u: 'unplug', f: 'fit', delete: 'remove', backspace: 'remove' }[event.key.toLowerCase()];
        if (event.key === 'Escape') {
            if (!this.cancel())
                this.select(null);
            return true;
        }
        if (event.key === 'ContextMenu' || (event.key === 'F10' && event.shiftKey)) {
            const box = this.host.getBoundingClientRect();
            this.on.menu(box.left + box.width / 2, box.top + box.height / 2, this.menuFor());
            return true;
        }
        if (!name)
            return false;
        void this.act(name, '');
        return true;
    }
    // --- what can be done -------------------------------------------------------------------------------------------------------
    menuFor(at) {
        const what = this.selected, line = { separator: true }, go = (label, name, shortcut = '', disabled = false) => ({ label, shortcut, disabled, action: () => this.act(name, '') });
        if (!what)
            return [go('Add a panel', 'panel'), go('Add a bare circuit board', 'pcb'), go('Add a model (.glb, .stl)', 'model'), go('Add a board of the Lab', 'board'), line, go('Put the missing connectors on a panel', 'auto', '', !this.connectors.some((item) => !this.bench.mounts[item.id])), go('Test all cables', 'retest'), go('Set all lengths in the drawing', 'take-all'), line, go('Show everything', 'fit', 'F'), go('Picture as PNG', 'picture')];
        if (what.kind === 'body') {
            const body = this.body(what.id);
            return [go('Move', 'move', 'G'), go('Turn', 'turn', 'R'), go('Lay flat', 'flat'), go('Stand it up', 'stand'), line, ...(body.panel ? [{ label: 'Cut-out here', disabled: !at, action: () => this.cutAt(body, at) }, go('Save as DXF', 'dxf')] : []), go(body.hinge ? 'Remove the hinge' : 'Make it a door (hinge)', 'hinge'), line, go('Duplicate', 'copy'), go('Hide', 'hide'), go('Delete', 'remove', 'Del')];
        }
        if (what.kind === 'connector' && this.bench.mounts[what.id]?.socket)
            return [go('Unplug', 'unplug', 'U'), line, go('Show it in the drawing', 'drawing'), go('Take it off the bench', 'remove', 'Del')];
        if (what.kind === 'connector')
            return [...this.fits(what.id).filter(({ fit }) => fit.ok).sort((a, b) => Number(b.fit.home) - Number(a.fit.home)).slice(0, 8).map(({ place, fit }) => ({ label: `Plug into ${place.socket.name} on ${place.body.name}${fit.why ? ' (wired to another)' : ''}`, shortcut: fit.home ? 'I' : '', action: () => this.push(what.id, place) })), ...(this.isPlug(what.id) ? [line] : []), go('Move', 'move', 'G'), go('Turn its direction', 'turn', 'R'), go('Place by a click', 'place', 'P'), go(this.bench.mounts[what.id] && liesFlat(this.bench.mounts[what.id]) ? 'Stand it up' : 'Lay it flat on the surface', 'lie'), go('Turn it around', 'around'), go('Quarter turn about its axis', 'quarter'), go('Cut-out in the panel for it', 'cutout', '', !this.body(this.bench.mounts[what.id]?.bodyId)?.panel), line, go('Show it in the drawing', 'drawing'), go('Take it off the bench', 'remove', 'Del')];
        if (what.kind === 'cable')
            return [{ label: 'Hold it here', disabled: !at, action: () => this.hold(what.id, at) }, go('Let it loose (remove all clips)', 'loose', '', !this.bench.cables[what.id]?.clips.length), line, go('Set the needed length in the drawing', 'take', '', !this.reports.has(what.id)), go('Show it in the drawing', 'drawing')];
        return [go('Move', 'move', 'G'), go('Let go here (remove the clip)', 'remove', 'Del'), { label: 'Select its cable', action: () => this.select({ kind: 'cable', id: what.cable }) }];
    }
    cutAt(body, at) { const p = snapped(poseOf(body).toBody(at)); this.change('cut-out in a panel', () => { body.panel.cutouts.push({ x: p.x, z: p.z, width: 20, height: 12 }); }); }
    save(name, data) { const link = document.createElement('a'); link.href = typeof data === 'string' ? data : URL.createObjectURL(data); link.download = name; link.click(); if (typeof data !== 'string')
        setTimeout(() => URL.revokeObjectURL(link.href), 5000); }
    toCut(report) { return lengthToCut(report, this.bench.settings.sparePercent); }
    async act(name, value) {
        const what = this.selected, body = what?.kind === 'body' ? this.body(what.id) : undefined, mount = what?.kind === 'connector' ? this.bench.mounts[what.id] : undefined, key = what?.kind === 'cable' ? what.id : what?.kind === 'clip' ? what.cable : '';
        const cable = this.cables.find((item) => item.key === key);
        if (name === 'fit')
            this.fit();
        else if (name === 'view-top')
            this.fit({ x: 0, y: 1, z: 0.0001 });
        else if (name === 'view-front')
            this.fit({ x: 0, y: 0, z: 1 });
        else if (name === 'view-side')
            this.fit({ x: 1, y: 0, z: 0 });
        else if (name === 'picture')
            this.save('bench.png', this.screenshot());
        else if (name === 'retest') {
            this.shapes.clear();
            this.widths.clear();
            this.testAll();
        }
        else if (name === 'gravity')
            this.change('gravity on the 3D bench', () => { this.bench.settings.gravity = !this.bench.settings.gravity; });
        else if (name === 'panel') {
            const made = newPanel(this.bench);
            this.change('add a panel', () => { this.bench.bodies.push(made); this.selected = { kind: 'body', id: made.id }; });
        }
        else if (name === 'pcb') {
            const made = newBoard(this.bench);
            this.change('add a circuit board', () => { this.bench.bodies.push(made); this.selected = { kind: 'body', id: made.id }; });
        }
        else if (name === 'cabinet') {
            const wanted = await this.on.cabinet(new Set(this.bench.bodies.map((body) => body.device || '').filter(Boolean)));
            if (wanted) {
                this.change('add a mounting plate', () => { this.selected = { kind: 'body', id: mountDevices(this.bench, wanted.devices, wanted.rules).id }; });
                this.on.status(`${wanted.devices.length} devices on a mounting plate.`);
            }
        }
        else if (name === 'model')
            this.chooseModel();
        else if (name === 'board')
            await this.chooseBoard();
        else if (name === 'fit-part') {
            const what = this.selected;
            if (what?.kind === 'connector')
                this.change('take the size of the part', () => this.fitToPart(what.id));
        }
        else if (name === 'lab-board')
            await this.addLabBoard(value);
        else if (name === 'auto')
            this.change('put connectors on a panel', () => { placeConnectors(this.bench, this.connectors, this.cables); });
        else if (name === 'plug') {
            if (what?.kind !== 'connector') {
                const done = plugAll(this.bench, this.connectors, (mpn) => this.halfOf(mpn));
                if (done) {
                    this.rebuild();
                    this.commit('plug everything in');
                }
                this.on.status(done ? `${done} plug${done === 1 ? '' : 's'} went into ${done === 1 ? 'its connector' : 'their connectors'}.` : 'No plug waits for a free connector.', !done);
            }
            else if (mount?.socket)
                this.on.status(`${this.nameOf(what.id)} is plugged in already.`);
            else {
                const ways = this.fits(what.id).filter(({ fit }) => fit.ok), way = ways.find(({ fit }) => fit.home) || (ways.length === 1 ? ways[0] : undefined);
                if (way)
                    this.push(what.id, way.place);
                else if (ways.length)
                    await this.act('put', what.id);
                else
                    this.on.status(this.fits(what.id)[0]?.fit.why || 'No board on the bench has a connector for it.', true);
            }
        }
        else if (name === 'plug-all') {
            this.selected = null;
            await this.act('plug', '');
        }
        else if (name === 'plug-into') {
            const place = what?.kind === 'connector' ? this.fits(what.id)[Number(value)]?.place : undefined;
            if (place && what)
                this.push(what.id, place);
        }
        else if (name === 'unplug') {
            if (what?.kind === 'connector' && mount?.socket)
                this.pull(what.id);
            else
                this.on.status('Select a plug that is in a connector first.', true);
        }
        else if (mount?.socket && ['move', 'turn', 'around', 'lie', 'quarter', 'axis'].includes(name))
            this.on.status('It is plugged in. Pull it out first: drag it away, or press U.', true);
        else if (name === 'move' || name === 'turn') {
            if (what?.kind === 'connector' && !this.arrows) {
                this.arrows = true;
                this.attach();
            }
            if (!what || what.kind === 'cable')
                this.on.status('Select a panel, model or connector first.', true);
            else {
                this.gizmo.setMode(name === 'move' || what.kind === 'clip' ? 'translate' : 'rotate');
                this.draw();
            }
            this.markBar();
        }
        else if (name === 'place') {
            if (what?.kind !== 'connector')
                this.on.status('Select a connector first: in the list at the right or on the bench.', true);
            else if (!this.bench.bodies.length)
                this.on.status('Add a panel or a model first.', true);
            else {
                this.placing = what.id;
                this.showMarks(this.isPlug(what.id) ? what.id : null);
                this.on.status(this.isPlug(what.id) ? `Click the green connector for ${this.nameOf(what.id)}, or a surface to lay it on. Esc: cancel.` : `Click where ${this.nameOf(what.id)} shall sit. Esc: cancel.`);
                this.showPanel();
            }
        }
        else if (name === 'put') {
            this.placing = value;
            this.selected = { kind: 'connector', id: value };
            if (!this.bench.bodies.length) {
                this.placing = null;
                this.on.status('Add a panel or a model first.', true);
            }
            else {
                this.showMarks(this.isPlug(value) ? value : null);
                this.on.status(this.isPlug(value) ? `Click the green connector for ${this.nameOf(value)}, or a surface to lay it on. Esc: cancel.` : `Click where ${this.nameOf(value)} shall sit. Esc: cancel.`);
            }
            this.showPanel();
        }
        else if (name === 'pick-connector')
            this.select({ kind: 'connector', id: value });
        else if (name === 'pick-body')
            this.select({ kind: 'body', id: value });
        else if (name === 'pick-cable')
            this.select({ kind: 'cable', id: value });
        else if (name === 'drawing' && what) {
            if (what.kind === 'connector')
                this.on.showInDrawing('component', what.id);
            else if (cable)
                this.on.showInDrawing('wire', cable.wireIds[0]);
        }
        else if (name === 'take' && cable) {
            const report = this.reports.get(key);
            if (report) {
                if (this.bench.cables[key])
                    delete this.bench.cables[key].lengthMm;
                this.on.changed(structuredClone(this.bench), 'use the needed length');
                this.on.takeLengths([{ cable, lengthMm: this.toCut(report) }]);
            }
        }
        else if (name === 'take-all') {
            const list = this.cables.flatMap((item) => { const report = this.reports.get(item.key); return report ? [{ cable: item, lengthMm: this.toCut(report) }] : []; });
            if (!list.length || this.busy) {
                this.on.status(list.length ? 'Still testing: try again in a moment.' : 'No cable has both of its connectors on the bench.', true);
                return;
            }
            for (const item of Object.values(this.bench.cables))
                delete item.lengthMm;
            this.on.changed(structuredClone(this.bench), 'use the needed lengths');
            this.on.takeLengths(list);
        }
        else if (name === 'remove' && what)
            this.change(what.kind === 'connector' ? 'take a connector off the 3D bench' : `delete a ${what.kind} on the 3D bench`, () => {
                if (what.kind === 'connector')
                    delete this.bench.mounts[what.id];
                else if (what.kind === 'clip')
                    this.own(what.cable).clips = this.own(what.cable).clips.filter((clip) => clip.id !== what.id);
                else if (body) { // what sat on it stays where it is, free in the room
                    const pose = poseOf(body);
                    for (const item of Object.values(this.bench.mounts))
                        if (item.bodyId === body.id) {
                            Object.assign(item, { bodyId: null, position: pose.toRoom(item.position), axis: pose.turn(item.axis) });
                            delete item.socket;
                            if (item.up)
                                item.up = pose.turn(item.up);
                        }
                    for (const item of Object.values(this.bench.cables))
                        for (const clip of item.clips)
                            if (clip.bodyId === body.id)
                                Object.assign(clip, { bodyId: null, position: pose.toRoom(clip.position) });
                    this.bench.bodies = this.bench.bodies.filter((item) => item !== body);
                }
                if (what.kind !== 'cable')
                    this.selected = null;
            });
        else if (name === 'loose' && key)
            this.change('remove the clips of a cable', () => { this.own(key).clips = []; this.selected = { kind: 'cable', id: key }; });
        else if (name === 'around' && mount)
            this.change('turn a connector around', () => { mount.axis = { x: -mount.axis.x + 0, y: -mount.axis.y + 0, z: -mount.axis.z + 0 }; });
        else if (name === 'lie' && mount && what)
            this.change('lay a connector flat', () => { if (liesFlat(mount))
                mount.axis = { ...mount.up };
            else
                layFlat(mount, this.otherEnd(what.id) || { x: 1000, y: 0, z: 0 }); });
        else if (name === 'quarter' && mount)
            this.change('turn a connector by a quarter', () => { mount.rollDeg = ((mount.rollDeg || 0) + 90) % 360; });
        else if (name === 'axis' && mount)
            this.change('direction of a connector', () => { mount.axis = { ...AXES[Number(value)][1] }; });
        else if (name === 'cutout' && mount && what) {
            const panel = this.body(mount.bodyId)?.panel, item = this.connectors.find((entry) => entry.id === what.id);
            if (panel)
                this.change('cut-out for a connector', () => { panel.cutouts.push({ x: mount.position.x, z: mount.position.z, width: Math.max(6, Math.ceil(item.ports / (item.ports > 6 ? 2 : 1)) * 2.54 + 3) + 1, height: (item.ports > 6 ? 8 : 6) + 1 }); });
        }
        else if (body && name === 'flat')
            this.change('lay a body flat', () => { body.rotationDeg = { x: 0, y: 0, z: 0 }; });
        else if (body && name === 'stand')
            this.change('stand a body up', () => { body.rotationDeg = { x: 90, y: 0, z: 0 }; if (body.panel)
                body.position.y = body.panel.height / 2; });
        else if (body && name === 'hide')
            this.change(body.hidden ? 'show a body' : 'hide a body', () => { body.hidden = !body.hidden; });
        else if (body && name === 'hinge')
            this.change(body.hinge ? 'remove a hinge' : 'add a hinge', () => { if (body.hinge)
                delete body.hinge;
            else
                body.hinge = { at: { x: -(body.panel?.width ?? 0) / 2, y: 0, z: 0 }, axis: 'z', fromDeg: 0, toDeg: 100, angleDeg: 0 }; });
        else if (body && name === 'copy')
            this.change('duplicate a body', () => { const id = newId(this.bench, body.panel ? 'panel' : 'model'); this.bench.bodies.push({ ...structuredClone(body), ...(body.sockets ? { sockets: body.sockets.map(({ plug: _plug, ...socket }) => structuredClone(socket)) } : {}), id, name: `${body.name} copy`, position: add(body.position, { x: 0, y: 40, z: 0 }) }); this.selected = { kind: 'body', id }; });
        else if (body?.panel && name === 'cut')
            this.change('cut-out in a panel', () => { body.panel.cutouts.push({ x: 0, z: 0, width: 20, height: 12 }); });
        else if (body?.panel && name === 'uncut')
            this.change('remove a cut-out', () => { body.panel.cutouts.splice(Number(value), 1); });
        else if (body?.panel && name === 'dxf')
            this.save(`${body.name.replace(/[^\w.-]+/g, '-')}.dxf`, new Blob([panelDxf(body.panel)], { type: 'application/dxf' }));
    }
    chooseModel() {
        const input = document.createElement('input');
        input.type = 'file';
        input.accept = '.glb,.stl';
        input.onchange = () => { const file = input.files?.[0]; if (file)
            void file.arrayBuffer().then((data) => this.addModel(data, file.name)).catch((error) => this.on.status(error instanceof Error ? error.message : String(error), true)); };
        input.click();
    }
    async addModel(data, fileName) {
        const stl = /\.stl$/i.test(fileName);
        if (!stl && !/\.glb$/i.test(fileName))
            throw new Error('Use a .glb or .stl model. A STEP file: export it as one of them in the CAD program.');
        if (data.byteLength > 16 * 1024 * 1024)
            throw new Error('The model must be 16 MB or smaller: export it coarser.');
        if (stl)
            readStl(data); // say it now, not after it is stored
        const asset = await this.on.store(new Blob([data], { type: stl ? 'model/stl' : 'model/gltf-binary' }), fileName), id = newId(this.bench, 'model');
        this.change('add a model', () => { this.bench.bodies.push({ id, name: fileName.replace(/\.(glb|stl)$/i, ''), position: { x: 0, y: 0, z: 0 }, rotationDeg: { x: 0, y: 0, z: 0 }, color: '#9aa8ba', opacity: 1, model: { assetId: asset.id, name: fileName, contentHash: asset.sha256, unitMm: stl ? 1 : 1000 } }); this.selected = { kind: 'body', id }; });
        await this.model(this.body(id).model).catch(() => undefined);
        this.fit();
    }
    async chooseBoard() {
        const asked = this.on.labBoards();
        if (!asked) {
            this.on.status('Boards come from the embeddyn Lab: open RouteCore there (Harness workspace). Or write one with "embeddyn mechatronics board model <id>" and add the .glb.', true);
            return;
        }
        const boards = await asked, box = this.bar.querySelector('[data-bench="board"]').getBoundingClientRect();
        if (!boards.length)
            this.on.status('The Lab has no board with a picture.', true);
        this.on.menu(box.left, box.bottom + 4, boards.map((board) => ({ label: board.name, action: () => this.addLabBoard(board.id) })));
    }
    async addLabBoard(id) { const board = await this.on.labBoard(id); await this.addModel(board.glb, `${board.name.replace(/[\\/:*?"<>|]+/g, '-')}.glb`); }
    // --- the panel at the right -----------------------------------------------------------------------------------------------------
    markBar() {
        for (const button of this.bar.querySelectorAll('[data-bench]')) {
            const name = button.dataset.bench;
            button.classList.toggle('active', (name === 'gravity' && this.bench.settings.gravity) || (name === 'place' && Boolean(this.placing)) || (Boolean(this.gizmo.object) && !this.placing && (name === 'move' ? this.gizmo.mode === 'translate' : name === 'turn' && this.gizmo.mode === 'rotate')));
        }
        this.host.classList.toggle('placing', Boolean(this.placing));
    }
    showPanel() {
        const root = this.on.panel();
        if (this.boundPanel !== root) {
            this.boundPanel = root;
            root.addEventListener('click', (event) => { const button = event.target.closest('button[data-bench]'); if (button)
                void this.act(button.dataset.bench, button.dataset.value || '').catch((error) => this.on.status(error instanceof Error ? error.message : String(error), true)); });
            root.addEventListener('change', (event) => { const input = event.target; if (input.dataset.set)
                this.entered(input.dataset.set, input); });
        }
        this.markBar();
        const focus = document.activeElement?.dataset?.set, scroll = root.scrollTop;
        const section = (title, inner, count = '') => `<section class="panel-section"><div class="panel-section-header">${title}${count ? ` <span class="count">${count}</span>` : ''}</div><div class="panel-section-body form-grid">${inner}</div></section>`;
        const missing = this.connectors.filter((item) => !this.bench.mounts[item.id]), loose = this.connectors.filter((item) => !this.bench.mounts[item.id]?.socket && homeOf(this.bench, item.id) && !homeOf(this.bench, item.id).taken);
        root.innerHTML = this.details(section)
            + section('Cables', '<div id="bench-results"></div>', String(this.cables.length))
            + section('Connectors', `${loose.length ? `<div class="button-row start"><button class="primary-button" data-bench="plug-all">Plug in ${loose.length === 1 ? 'the loose plug' : `all ${loose.length} loose plugs`}</button></div>` : ''}${missing.length ? `<div class="button-row start"><button class="${loose.length ? 'secondary' : 'primary'}-button" data-bench="auto">Put ${missing.length === 1 ? 'it' : `all ${missing.length}`} on a panel</button></div>` : ''}<div class="bench-list">${this.connectors.map((item) => { const at = this.bench.mounts[item.id]; return `<button data-bench="${at ? 'pick-connector' : 'put'}" data-value="${escapeAttribute(item.id)}"${this.selected?.kind === 'connector' && this.selected.id === item.id ? ' class="active"' : ''}><b>${escapeHtml(item.name)}</b><span>${escapeHtml(this.whereIs(item.id))}</span></button>`; }).join('') || '<div class="panel-empty">The drawing has no wired connectors.</div>'}</div>`, String(this.connectors.length))
            + section('Panels, boards and models', `<div class="bench-list">${this.bench.bodies.map((body) => `<button data-bench="pick-body" data-value="${escapeAttribute(body.id)}"${this.selected?.kind === 'body' && this.selected.id === body.id ? ' class="active"' : ''}><b>${escapeHtml(body.name)}</b><span>${body.hidden ? 'hidden' : body.panel ? `${body.panel.width} × ${body.panel.height} × ${body.panel.thickness} mm` : 'model'}${body.hinge ? ` · door at ${body.hinge.angleDeg}°` : ''}</span></button>`).join('') || '<div class="panel-empty">Add a panel, a model or a Lab board above the bench.</div>'}</div>`, String(this.bench.bodies.length))
            + section('Test settings', `${this.field('Wanted spare %', 'sparePercent', this.bench.settings.sparePercent)}${this.field('Straight at a connector mm', 'straightMm', this.bench.settings.straightMm)}<div class="button-row start"><button class="secondary-button" data-bench="picture">Picture as PNG</button></div>`);
        this.showResults();
        root.scrollTop = scroll;
        if (focus)
            root.querySelector(`[data-set="${focus}"]`)?.focus();
    }
    whereIs(id) {
        const mount = this.bench.mounts[id], place = socketOf(this.bench, id), home = homeOf(this.bench, id);
        if (place)
            return `in ${place.socket.name} on ${place.body.name}${home && home.socket !== place.socket ? ` · the drawing wires it to ${home.socket.name}` : ''}`;
        if (home)
            return `not plugged in: belongs in ${home.socket.name} on ${home.body.name}`;
        return mount ? this.body(mount.bodyId)?.name || 'free in the room' : 'not placed: click, then click a surface';
    }
    field(label, name, value, type = 'number', hint = '') { return `<label class="form-row"><span class="form-label">${escapeHtml(label)}</span><input class="form-control" type="${type}" step="any" data-set="${name}" value="${escapeAttribute(String(typeof value === 'number' ? Math.round(value * 100) / 100 : value ?? ''))}" placeholder="${escapeAttribute(hint)}"></label>`; }
    three(label, name, value) { return `<div class="form-row"><span class="form-label">${label}</span><div class="bench-three">${['x', 'y', 'z'].map((a) => `<input class="form-control" type="number" step="any" title="${a.toUpperCase()}" aria-label="${label} ${a.toUpperCase()}" data-set="${name}.${a}" value="${Math.round(value[a] * 100) / 100}">`).join('')}</div></div>`; }
    details(section) {
        const what = this.selected, buttons = (...list) => `<div class="button-row start">${list.map(([name, label, value]) => `<button class="secondary-button" data-bench="${name}" data-value="${value ?? ''}">${label}</button>`).join('')}</div>`;
        if (this.placing)
            return section('Place a connector', `<div class="callout">Click where <b>${escapeHtml(this.nameOf(this.placing))}</b> shall sit. It will look out of that surface. Esc cancels.</div>`);
        if (!what)
            return section('3D bench', `<div class="callout">${this.connectors.length && Object.keys(this.bench.mounts).length ? 'Drag a cable to fold it: it is held where you let go, on a panel or in the room. Drag a connector over a surface to move it, and a plug to a green connector to plug it in. Right-click anything for more.' : 'Add the real parts (panels, models, Lab boards), then put the connectors on them. The cables are laid at their length of the drawing.'}</div>`);
        if (what.kind === 'body') {
            const body = this.body(what.id);
            if (!body)
                return '';
            const p = body.panel, note = this.notes.get(body.id);
            return section(p ? 'Panel' : 'Model', `${note ? `<div class="callout warning">${escapeHtml(note)}</div>` : ''}${this.field('Name', 'name', body.name, 'text')}
        ${p ? `<div class="form-row"><span class="form-label">Width, height, thick mm</span><div class="bench-three">${['width', 'height', 'thickness'].map((a) => `<input class="form-control" type="number" step="any" aria-label="${a}" title="${a}" data-set="panel.${a}" value="${p[a]}">`).join('')}</div></div>` : this.field('One unit of the file, mm', 'unitMm', body.model?.unitMm)}
        ${this.three('Position mm', 'position', body.position)}${this.three('Turned °', 'rotationDeg', body.rotationDeg)}
        ${this.field('Opacity', 'opacity', body.opacity)}${p ? this.field('Colour', 'color', body.color, 'color') : ''}
        ${buttons(['flat', 'Lay flat'], ['stand', 'Stand up'], ['hide', body.hidden ? 'Show' : 'Hide'])}${buttons(['copy', 'Duplicate'], ['hinge', body.hinge ? 'No hinge' : 'Make a door'], ['remove', 'Delete'])}`)
                + (body.hinge ? section('Hinge', `<label class="form-row"><span class="form-label">Open ${Math.round(body.hinge.angleDeg)}°</span><input type="range" min="${body.hinge.fromDeg}" max="${body.hinge.toDeg}" step="1" data-set="hinge.angleDeg" value="${body.hinge.angleDeg}"></label>${this.field('Closed °', 'hinge.fromDeg', body.hinge.fromDeg)}${this.field('Open °', 'hinge.toDeg', body.hinge.toDeg)}
          <label class="form-row"><span class="form-label">Turns about</span><select class="form-control" data-set="hinge.axis">${['x', 'y', 'z'].map((a) => `<option value="${a}"${body.hinge.axis === a ? ' selected' : ''}>${a.toUpperCase()} of the body</option>`).join('')}</select></label>${this.three('Hinge line at mm', 'hinge.at', body.hinge.at)}<div class="callout">Cables between it and the rest are tested in all its positions.</div>`) : '')
                + (p ? section('Cut-outs', `${p.cutouts.map((cut, k) => `<div class="bench-cut"><input class="form-control" type="number" step="any" title="X of its middle" aria-label="Cut-out ${k + 1} X" data-set="cut.${k}.x" value="${cut.x}"><input class="form-control" type="number" step="any" title="Z of its middle" aria-label="Cut-out ${k + 1} Z" data-set="cut.${k}.z" value="${cut.z}"><input class="form-control" type="number" step="any" title="Width" aria-label="Cut-out ${k + 1} width" data-set="cut.${k}.width" value="${cut.width}"><input class="form-control" type="number" step="any" title="Height" aria-label="Cut-out ${k + 1} height" data-set="cut.${k}.height" value="${cut.height}"><label title="Round"><input type="checkbox" data-set="cut.${k}.round"${cut.round ? ' checked' : ''}>○</label><button class="secondary-button" data-bench="uncut" data-value="${k}" title="Remove">×</button></div>`).join('')}${buttons(['cut', 'Add a cut-out'], ['dxf', 'Save as DXF'])}`) : '');
        }
        if (what.kind === 'connector') {
            const mount = this.bench.mounts[what.id];
            if (!mount)
                return '';
            const place = socketOf(this.bench, what.id), ways = this.fits(what.id), taken = place && plugFits(this.connectors.find((item) => item.id === what.id), place, (id) => this.nameOf(id), homeOf(this.bench, what.id));
            if (place)
                return section(`Plug ${escapeHtml(this.nameOf(what.id))}`, `<div class="callout ${taken?.why ? 'warning' : 'success'}">Plugged into <b>${escapeHtml(place.socket.name)}</b> on ${escapeHtml(place.body.name)}.${taken?.why ? ` ${escapeHtml(taken.why)}.` : ''}${place.socket.assumed ? ' Where this connector is on the board is assumed.' : ''}</div>${this.partRow(what.id, mount)}
        ${buttons(['unplug', 'Unplug'], ['drawing', 'In the drawing'], ['remove', 'Take off'])}`);
            const into = ways.some(({ fit }) => fit.ok) ? section(`Plug ${escapeHtml(this.nameOf(what.id))} in`, `<div class="callout">Drag it to a green connector and let go, or choose one here.</div><div class="bench-list">${ways.map(({ place: way, fit }, k) => ({ way, fit, k })).filter(({ fit }) => fit.ok).sort((a, b) => Number(b.fit.home) - Number(a.fit.home)).map(({ way, fit, k }) => `<button data-bench="plug-into" data-value="${k}" data-level="${fit.why ? 'warning' : 'ok'}"><b>${escapeHtml(way.socket.name)}</b><span>on ${escapeHtml(way.body.name)}${fit.home ? ' · as in the drawing' : fit.why ? ' · the drawing wires it to another' : ''}</span></button>`).join('')}</div>`) : '';
            return into + section(`Connector ${escapeHtml(this.nameOf(what.id))}`, `<div class="readout">on ${escapeHtml(this.body(mount.bodyId)?.name || 'nothing: free in the room')}</div>${this.three('Position mm', 'mount', mount.position)}
        <div class="form-row"><span class="form-label">Its cable leaves to</span><div class="bench-axes">${AXES.map(([label, way], k) => `<button class="secondary-button${size(sub(way, mount.axis)) < 0.01 ? ' active' : ''}" data-bench="axis" data-value="${k}">${label}</button>`).join('')}</div></div>${this.field('Turned about its axis °', 'rollDeg', mount.rollDeg || 0)}${this.field('Mated plug length mm', 'plugMm', mount.plugMm)}${this.partRow(what.id, mount)}
        ${buttons(['place', 'Place by a click'], ['lie', liesFlat(mount) ? 'Stand it up' : 'Lay it flat'], ['around', 'Turn around'], ['quarter', 'Quarter turn'])}${buttons(['cutout', 'Cut-out for it'], ['drawing', 'In the drawing'], ['remove', 'Take off'])}`);
        }
        const key = what.kind === 'cable' ? what.id : what.cable, cable = this.cables.find((item) => item.key === key), own = this.bench.cables[key], dress = cable && dressOf(cable, { ...own, clips: [], diameterMm: undefined, bendRadiusMm: undefined }), report = this.reports.get(key);
        if (!cable || !dress)
            return '';
        return section(`Cable ${escapeHtml(cable.name)}`, `<div id="bench-cable"></div>${this.field('Try a length of mm', 'cable.lengthMm', own?.lengthMm, 'number', cable.lengthMm ? `${cable.lengthMm} (drawing)` : 'none in the drawing')}
      <label class="form-row"><span class="form-label">Kind of cable</span><select class="form-control" data-set="cable.look"><option value="">As in the drawing (${{ ribbon: 'ribbon', ffc: 'FFC', round: 'jacketed', wires: 'loose wires' }[cable.look || 'wires']})</option>${[['ribbon', 'Flat ribbon cable'], ['ffc', 'FFC (flexible flat cable)'], ['round', 'Round, with a jacket'], ['wires', 'Loose wires']].map(([value, label]) => `<option value="${value}"${own?.look === value ? ' selected' : ''}>${label}</option>`).join('')}</select></label>${dress.look === 'round' ? this.field('Jacket', 'cable.jacket', dress.jacket, 'color') : ''}
      ${dress.look === 'ribbon' || dress.look === 'ffc' ? `${this.field('Pitch mm', 'cable.pitchMm', own?.pitchMm, 'number', String(dress.pitchMm))}<div class="readout">${cable.wireIds.length} conductors: ${Math.round(dress.widthMm * 10) / 10} mm wide</div>` : ''}${this.field(dress.look === 'ribbon' || dress.look === 'ffc' ? 'Thickness mm' : 'Diameter mm', 'cable.diameterMm', own?.diameterMm, 'number', `${Math.round(dress.diameterMm * 100) / 100} (assumed)`)}${this.field('Smallest bend radius mm', 'cable.bendRadiusMm', own?.bendRadiusMm, 'number', `${Math.round(dress.bendRadiusMm * 10) / 10} (assumed)`)}
      <div class="readout">${own?.clips.length || 0} clip${own?.clips.length === 1 ? '' : 's'} · ${cable.wireIds.length} wire${cable.wireIds.length === 1 ? '' : 's'}${cable.mixed ? ' · the wires have different lengths: the shortest counts' : ''}</div>
      <div class="button-row start"><button class="primary-button" data-bench="take"${report ? '' : ' disabled'}>Set the needed length in the drawing</button></div>${buttons(['loose', 'Remove clips'], ['drawing', 'In the drawing'], ...(what.kind === 'clip' ? [['remove', 'Remove this clip']] : []))}`);
    }
    showResults() {
        const root = this.on.panel(), list = root.querySelector('#bench-results'), one = root.querySelector('#bench-cable');
        const bad = this.cables.filter((cable) => this.level(cable.key) === 'error').length, unsure = this.cables.filter((cable) => this.level(cable.key) === 'warning').length, open = this.cables.filter((cable) => !this.bench.mounts[cable.a] || !this.bench.mounts[cable.b]).length, loose = this.connectors.filter((item) => homeOf(this.bench, item.id) && this.bench.mounts[item.id] && !this.bench.mounts[item.id].socket).length;
        this.badge.textContent = this.busy ? `Testing ${this.busy} cable${this.busy === 1 ? '' : 's'}…` : `${this.cables.length} cable${this.cables.length === 1 ? '' : 's'}: ${bad} with errors, ${unsure} with warnings${open ? `, ${open} without both connectors` : ''}${loose ? `, ${loose} plug${loose === 1 ? '' : 's'} not plugged in` : ''}`;
        this.badge.dataset.level = bad ? 'error' : unsure || open || loose ? 'warning' : 'ok';
        if (list)
            list.innerHTML = `<div class="bench-list">${this.cables.map((cable) => { const report = this.reports.get(cable.key), level = this.level(cable.key); return `<button data-bench="pick-cable" data-value="${escapeAttribute(cable.key)}" data-level="${level}"${this.selected?.kind === 'cable' && this.selected.id === cable.key ? ' class="active"' : ''}><b>${escapeHtml(cable.name)}</b><span>${report ? `${mm(report.lengthMm)} given · ${mm(report.neededMm)} needed${report.worst && report.worst.neededMm > report.neededMm + 1 ? ` · ${mm(report.worst.neededMm)} with the door at ${Math.round(report.worst.angleDeg)}°` : ''}` : this.waiting.has(cable.key) || this.testing?.key === cable.key ? 'testing…' : 'put both connectors on the bench'}</span></button>`; }).join('') || '<div class="panel-empty">Wire two connectors in the drawing first.</div>'}</div>${this.reports.size ? '<div class="button-row start"><button class="secondary-button" data-bench="take-all">Set all needed lengths in the drawing</button></div>' : ''}`;
        const key = this.selected?.kind === 'cable' ? this.selected.id : this.selected?.kind === 'clip' ? this.selected.cable : '', report = this.reports.get(key);
        if (one)
            one.innerHTML = report ? `<div class="spatial-metrics"><div><strong>${mm(report.lengthMm)}</strong><span>given</span></div><div><strong>${mm(report.neededMm)}</strong><span>needed as it lies</span></div><div class="${report.spareMm === null || report.spareMm < 0 ? 'invalid' : 'valid'}"><strong>${mm(report.spareMm)}</strong><span>spare</span></div><div class="${report.bendMm < report.bendRadiusMm * 0.85 ? 'invalid' : 'valid'}"><strong>${report.bendMm > 9999 ? 'straight' : `${report.bendMm.toFixed(1)} mm`}</strong><span>tightest bend</span></div></div>${report.findings.map((item) => `<div class="callout ${item.level === 'error' ? 'danger' : 'warning'}">${escapeHtml(item.text)}</div>`).join('') || '<div class="callout success">It fits: long enough, no bend too tight, both plugs can be reached.</div>'}<div class="readout">To cut: ${mm(this.toCut(report))} (with ${this.bench.settings.sparePercent} % spare, next 10 mm)</div>${report.contacts ? `<div class="readout">FFC to buy: contacts on ${report.contacts === 'same' ? 'the same side' : 'opposite sides'} at its ends (when both connectors touch it from below)</div>` : ''}` : '<div class="panel-empty">Put both of its connectors on the bench.</div>';
    }
    entered(name, input) {
        const what = this.selected, body = what?.kind === 'body' ? this.body(what.id) : undefined, number = Number(input.value), path = name.split('.');
        const least = { width: 1, height: 1, thickness: 0.1, plugMm: 0, sparePercent: 0, straightMm: 0, opacity: 0.05, unitMm: 1e-6, lengthMm: 1, diameterMm: 0.1, bendRadiusMm: 0.1, pitchMm: 0.1 }, low = least[path[path.length - 1]];
        const text = name === 'name' || name === 'color' || name === 'hinge.axis' || name === 'cable.look' || name === 'cable.jacket' || input.type === 'checkbox', empty = input.value.trim() === '';
        if (!text && ((empty && path[0] !== 'cable') || !Number.isFinite(number) || (!empty && low !== undefined && number < low))) {
            this.on.status(low === undefined ? 'Enter a number.' : `Enter a number of at least ${low}.`, true);
            this.showPanel();
            return;
        }
        this.change('edit the 3D bench', () => {
            const set = (at, key, value) => { at[key] = value; };
            if (name === 'sparePercent' || name === 'straightMm')
                this.bench.settings[name] = number;
            else if (path[0] === 'cable' && what && what.kind !== 'body' && what.kind !== 'connector') {
                const own = this.own(what.kind === 'cable' ? what.id : what.cable);
                if (path[1] === 'look') {
                    if (input.value)
                        own.look = input.value;
                    else
                        delete own.look;
                    const cable = this.cables.find((item) => this.bench.cables[item.key] === own);
                    if (input.value === 'ffc' && cable)
                        for (const id of [cable.a, cable.b]) {
                            const mount = this.bench.mounts[id];
                            if (mount) {
                                mount.plugMm = 5;
                                if (!liesFlat(mount))
                                    layFlat(mount, this.otherEnd(id));
                            }
                        } // its connectors lie on their boards
                }
                else if (path[1] === 'jacket')
                    own.jacket = input.value;
                else if (empty)
                    delete own[path[1]];
                else
                    own[path[1]] = number;
            }
            else if (what?.kind === 'connector') {
                const mount = this.bench.mounts[what.id];
                if (name === 'plugMm' || name === 'rollDeg')
                    mount[name] = number;
                else
                    set(mount.position, path[1], number);
            }
            else if (body) {
                if (name === 'name')
                    body.name = input.value.trim() || body.name;
                else if (name === 'color')
                    body.color = input.value;
                else if (name === 'opacity')
                    body.opacity = Math.min(1, number);
                else if (name === 'unitMm' && body.model)
                    body.model.unitMm = number;
                else if (path[0] === 'cut')
                    set(body.panel.cutouts[Number(path[1])], path[2], input.type === 'checkbox' ? input.checked : number);
                else if (name === 'hinge.axis')
                    body.hinge.axis = input.value;
                else if (path.length === 3)
                    set(body.hinge.at, path[2], number);
                else
                    set(body[path[0]], path[1], number);
            }
        });
    }
}
//# sourceMappingURL=workbench-view.js.map