import * as THREE from 'three';
import { Line2 } from 'three/addons/lines/Line2.js';
import { LineMaterial } from 'three/addons/lines/LineMaterial.js';
import { LineGeometry } from 'three/addons/lines/LineGeometry.js';
import { formatSceneVec, getDisplayUnit, unitToMeters } from './common.js?v=10';

const GREEN = 0x00cc44;
const HOVER_COLOR = 0x66aaff;
const SNAP_COLOR = 0xffaa00;
const PREVIEW_COLOR = 0xaaaaaa;

const TOOL_HINTS = {
    select: 'Click a point or stroke. Shift adds points. Delete removes the selection.',
    point: 'Click the grid plane to place a point.',
    line: 'Click points. Right-click to finish the line.',
    spline: 'Click points. Right-click to finish the spline.',
    polygon: 'Click points. Click the start point to close.',
    rectangle: 'Drag from one corner to the opposite corner.',
    circle: 'Drag from the center to the edge.'
};

let app;
let active = false;
let currentTool = 'select';
let toolHint = TOOL_HINTS.select;
let snapEdited = false;
let refreshingUI = false;
let sketchRoot = null;
let pointTexture = null;
let raycaster = null;
let points = [];
let lines = [];
let curves = [];
let polygons = [];
let rectangles = [];
let circles = [];
let tempPoints = [];
let tempLine = null;
let previewLine = null;
let shapeDrag = null;
let selected = [];
let imageWidthEdited = false;
let imageLoading = false;
let highlightedLinePoints = [];
let hoveredPoint = null;
let snapTarget = null;
const _plane = new THREE.Plane();
const _normal = new THREE.Vector3();
const _hit = new THREE.Vector3();
const _proj = new THREE.Vector3();
const _segA = new THREE.Vector3();
const _segB = new THREE.Vector3();

// deps: getScene, getCamera, getRenderer, getTransformControls, getUp, getGridCell,
// pointerInViewGizmo, setStatus, highlightXform, getSelected, setSelected, addModel,
// syncModelSelection, showBox, adaptToModels
export function bindSketch(deps) {
    app = deps;
    raycaster = new THREE.Raycaster();
    raycaster.params.Line2 = { threshold: 4 };

    const snap = document.getElementById('sketchSnap');
    if (!snapEdited && app.getGridCell) snap.value = formatSnap(app.getGridCell() * 0.1);

    document.getElementById('sketchTools').addEventListener('click', (e) => {
        const btn = e.target.closest('button[data-tool]');
        if (!btn) return;
        if (btn.dataset.tool === 'image') {
            cancelDraft();
            openImageDialog();
            return;
        }
        setTool(btn.dataset.tool);
    });
    document.getElementById('imageCancel').addEventListener('click', closeImageDialog);
    document.getElementById('imageLoad').addEventListener('click', loadSketchImage);
    document.getElementById('imageWidth').addEventListener('input', () => { imageWidthEdited = true; });
    const units = document.getElementById('viewUnits');
    if (units) {
        units.addEventListener('change', () => {
            const label = document.getElementById('imageWidthUnit');
            if (label) label.textContent = getDisplayUnit();
            if (!imageWidthEdited && !document.getElementById('imageDialog').hidden) fillImageWidth();
        });
    }
    document.getElementById('sketchColor').addEventListener('input', (e) => {
        if (refreshingUI) return;
        applyActiveStyle({ color: e.target.value });
    });
    document.getElementById('sketchOpacity').addEventListener('input', (e) => {
        if (refreshingUI) return;
        const opacity = parseFloat(e.target.value);
        document.getElementById('sketchOpacityVal').textContent = Math.round(opacity * 100) + '%';
        applyActiveStyle({ opacity: opacity });
    });
    document.getElementById('sketchPointSize').addEventListener('input', (e) => {
        if (refreshingUI) return;
        const pointSize = parseFloat(e.target.value);
        document.getElementById('sketchPointVal').textContent = String(pointSize);
        applyActiveStyle({ pointSize: pointSize });
        updateLineResolutions();
    });
    snap.addEventListener('input', () => { snapEdited = true; });

    const el = app.getRenderer().domElement;
    el.addEventListener('pointerdown', onPointerDown);
    el.addEventListener('pointermove', onPointerMove);
    el.addEventListener('contextmenu', (e) => e.preventDefault());
    window.addEventListener('pointerup', onPointerUp);
    window.addEventListener('pointercancel', onPointerUp);
    window.addEventListener('resize', updateLineResolutions);
}

export function setSketchActive(on) {
    active = !!on;
    if (!active) {
        closeImageDialog();
        cancelDraft();
        clearSelection();
        detachIfSketch();
        return;
    }
    ensureWorkspace();
    if (app.showBox) app.showBox(null);
    setTool('select');
}

export function refreshSketchHosts() {}

export function forgetSketch(model) {
    if (!app || !model || !model.userData || !model.userData.sketch) return;
    removeSketchObject(model);
}

export function adoptSketchHost() {}

export function sketchSnapshot(model) {
    const empty = { points: [], lines: [], splines: [], polygons: [], rectangles: [], circles: [] };
    if (!model || !model.userData || !model.userData.sketch) return empty;
    const worldPoint = (obj) => obj.getWorldPosition(new THREE.Vector3());
    const type = model.userData.type;
    const pts = model.userData.points || [];
    if (type === 'point') {
        empty.points.push(worldPoint(model));
        return empty;
    }
    if (type === 'line' && pts.length >= 2) empty.lines.push(pts.map(worldPoint));
    else if (type === 'spline' && pts.length >= 2) {
        const curve = new THREE.CatmullRomCurve3(pts.map((p) => p.getWorldPosition(new THREE.Vector3())));
        empty.splines.push(curve.getPoints(120));
    } else if (type === 'polygon' && pts.length >= 3) empty.polygons.push(pts.map(worldPoint));
    else if (type === 'rectangle' && pts.length >= 4) empty.rectangles.push(pts.map(worldPoint));
    else if (type === 'circle') {
        const data = model.userData;
        const center = data.points && data.points[0];
        if (center && data.axisU && data.axisV && data.radius > 0) {
            const axisU = worldOffset(model, data.axisU);
            const axisV = worldOffset(model, data.axisV);
            const normal = new THREE.Vector3().crossVectors(axisU, axisV);
            if (normal.lengthSq() > 1e-12) {
                empty.circles.push({
                    center: worldPoint(center),
                    radius: axisU.length() * data.radius,
                    normal: normal.normalize()
                });
            }
        }
    }
    return empty;
}

export function importSketchSnapshot(model, data) {
    if (!app || !data) return 0;
    ensureWorkspace();
    let count = 0;
    (data.points || []).forEach((p) => {
        publishItem(createPoint(p, true), 'Point');
        count++;
    });
    (data.lines || []).forEach((verts) => { if (addImportedVertices('line', verts)) count++; });
    (data.splines || []).forEach((verts) => { if (addImportedSpline(verts)) count++; });
    (data.polygons || []).forEach((verts) => { if (addImportedVertices('polygon', verts)) count++; });
    (data.rectangles || []).forEach((verts) => { if (addImportedVertices('rectangle', verts)) count++; });
    (data.circles || []).forEach((c) => {
        if (c && addImportedCircle(c.center, c.radius, c.normal || new THREE.Vector3(0, 0, 1))) count++;
    });
    if (count && app.adaptToModels) app.adaptToModels();
    if (active && app.showBox) app.showBox(null);
    return count;
}

export function sketchExportStandIns(model) {
    if (!model || !model.userData || !model.userData.sketch) return [];
    const color = model.userData.originalColor !== undefined ? model.userData.originalColor : 0x0066ff;
    if (model.userData.type === 'point') return [pointMarker(new THREE.Vector3(), color)];
    const owned = model.userData.points || [];
    const locals = owned.map((p) => p.position.clone());
    const addRibbon = (name, vectors) => {
        if (!vectors || vectors.length < 2) return null;
        return ribbonMesh(name, vectors, color);
    };
    let mesh = null;
    const type = model.userData.type;
    if (type === 'spline' && locals.length >= 2) {
        const curve = new THREE.CatmullRomCurve3(locals);
        mesh = addRibbon('Spline', curve.getPoints(120));
    } else if (type === 'circle') {
        const data = model.userData;
        const center = data.points && data.points[0];
        if (center && data.axisU && data.axisV && data.radius > 0) {
            mesh = addRibbon('Circle', circleSamples(center.position, data.radius, data.axisU, data.axisV));
        }
    } else if ((type === 'polygon' || type === 'rectangle') && locals.length >= 2) {
        mesh = addRibbon(type === 'polygon' ? 'Polygon' : 'Rectangle', closedLoop(locals));
    } else if (locals.length >= 2) {
        mesh = addRibbon(model.name || 'Line', locals);
    }
    return mesh ? [mesh] : [];
}

function ribbonWidth(points) {
    const box = new THREE.Box3();
    points.forEach((p) => box.expandByPoint(p));
    const size = new THREE.Vector3();
    box.getSize(size);
    const span = Math.max(size.x, size.y, size.z);
    if (!(span > 1e-6)) return 0.02;
    return Math.min(Math.max(span * 0.012, 0.02), span * 0.05);
}

function ribbonMesh(name, points, color) {
    const positions = [];
    const half = ribbonWidth(points) * 0.5;
    const dir = new THREE.Vector3();
    const side = new THREE.Vector3();
    const lift = new THREE.Vector3();
    const worldUp = new THREE.Vector3(0, 1, 0);
    const fallback = new THREE.Vector3(1, 0, 0);
    const corners = [0, 1, 2, 3].map(() => new THREE.Vector3());
    const next = [0, 1, 2, 3].map(() => new THREE.Vector3());
    const place = (point, out) => {
        out[0].copy(point).add(side).add(lift);
        out[1].copy(point).add(side).sub(lift);
        out[2].copy(point).sub(side).sub(lift);
        out[3].copy(point).sub(side).add(lift);
    };
    const pushTri = (a, b, c) => positions.push(a.x, a.y, a.z, b.x, b.y, b.z, c.x, c.y, c.z);
    for (let i = 0; i < points.length - 1; i++) {
        dir.subVectors(points[i + 1], points[i]);
        if (dir.lengthSq() < 1e-16) continue;
        dir.normalize();
        side.crossVectors(dir, worldUp);
        if (side.lengthSq() < 1e-12) side.crossVectors(dir, fallback);
        side.normalize().multiplyScalar(half);
        lift.crossVectors(dir, side).normalize().multiplyScalar(half);
        place(points[i], corners);
        place(points[i + 1], next);
        for (let k = 0; k < 4; k++) {
            const j = (k + 1) % 4;
            pushTri(corners[k], next[k], next[j]);
            pushTri(corners[k], next[j], corners[j]);
        }
    }
    if (!positions.length) return null;
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geo.computeVertexNormals();
    const material = new THREE.MeshBasicMaterial({
        color: color === undefined ? 0x0066ff : color,
        side: THREE.DoubleSide
    });
    const mesh = new THREE.Mesh(geo, material);
    mesh.name = name;
    return mesh;
}

function pointMarker(position, color) {
    const mesh = new THREE.Mesh(
        new THREE.OctahedronGeometry(0.04, 0),
        new THREE.MeshBasicMaterial({
            color: color === undefined ? 0x0066ff : color,
            side: THREE.DoubleSide
        })
    );
    mesh.name = 'Point';
    mesh.position.copy(position);
    return mesh;
}

export function cancelSketchDraft() {
    if (!app) return;
    cancelDraft();
}

export function applyDisplayUnit(prevMetersPerUnit) {
    const el = document.getElementById('sketchSnap');
    const prev = prevMetersPerUnit > 0 ? prevMetersPerUnit : 1;
    if (el) {
        const display = parseFloat(el.value);
        if (isFinite(display) && display >= 0) el.value = formatSnap(display * prev);
        const steps = { m: '0.001', mm: '0.5', cm: '0.1', ft: '0.01', in: '0.01' };
        el.step = steps[getDisplayUnit()] || '0.001';
    }
    const unitEl = document.getElementById('sketchSnapUnit');
    if (unitEl) unitEl.textContent = getDisplayUnit();
}

export function syncSketchGrid(cell) {
    if (!app || snapEdited) return;
    const el = document.getElementById('sketchSnap');
    if (!el || document.activeElement === el) return;
    el.value = formatSnap(cell * 0.1);
}

export function updateSketchFrame() {
    if (!app) return;
    points.forEach((p) => {
        if (p.mesh && p.mesh.visible) updatePointScale(p.mesh, pointScaleMultiplier(p.mesh));
    });
    sketchStrokes().forEach(syncOutlineTransform);
    points.forEach((p) => { if (p.mesh) syncOutlineTransform(p.mesh); });
}

export function updateSketchDependents() {
    if (!app) return;
    updateDependents();
}

export function transformSketchPoint(mode) {
    if (selected.length !== 1 || selected[0].userData.type !== 'point') return false;
    const tc = app.getTransformControls();
    if (!tc) return false;
    tc.attach(selected[0]);
    tc.setMode(mode);
    app.highlightXform(mode);
    return true;
}

export function handleSketchKey(event) {
    const key = event.key;
    if (key === 'Delete' || key === 'Backspace') {
        event.preventDefault();
        deleteSketchSelection();
        return true;
    }
    if (key === 'Escape') {
        cancelDraft();
        clearSelection();
        detachIfSketch();
        return true;
    }
    const lower = key.toLowerCase();
    if (lower === 't' || lower === 'r' || lower === 's') {
        const mode = lower === 't' ? 'translate' : lower === 'r' ? 'rotate' : 'scale';
        if (!transformSketchPoint(mode)) app.setStatus('Select a point to transform.');
        return true;
    }
    return false;
}

function formatSnap(meters) {
    if (!isFinite(meters) || meters < 0) return '1';
    if (meters === 0) return '0';
    const display = meters / unitToMeters();
    if (!isFinite(display)) return '1';
    return String(Number(display.toPrecision(6)));
}

function noteSketchChange() {
    if (app.refreshTree) app.refreshTree();
}

function ensureWorkspace() {
    const scene = app.getScene();
    if (!scene) return null;
    if (sketchRoot && sketchRoot.parent === scene) return sketchRoot;
    const root = new THREE.Group();
    root.name = 'sketch-workspace';
    root.userData.sketchWorkspace = true;
    scene.add(root);
    sketchRoot = root;
    return root;
}

function isPublished(obj) {
    let node = obj;
    while (node) {
        if (node.userData && node.userData.isModel) return true;
        node = node.parent;
    }
    return false;
}

function publishItem(obj, name) {
    if (!obj || (obj.userData && obj.userData.isModel)) return obj;
    const owned = (obj.userData && obj.userData.points) || [];
    owned.forEach((pt) => {
        if (!pt || pt === obj || !pt.userData || pt.userData.freeStanding) return;
        if (pt.parent !== obj) obj.attach(pt);
        hideConstructionPoint(pt);
    });
    if (app.addModel) app.addModel(obj, obj.name || name || 'Sketch', { quiet: true });
    syncOutlineProxy(obj);
    noteSketchChange();
    return obj;
}

function draftPoint(pos, snap) {
    if (snap && (tempPoints.indexOf(snap) >= 0 || (!isPublished(snap) && snap.userData && snap.userData.freeStanding === false))) return snap;
    return createPoint(pos, false);
}

function toLocal(world) {
    sketchRoot.updateWorldMatrix(true, false);
    return sketchRoot.worldToLocal(world.clone());
}

function setFromWorld(obj, world) {
    obj.parent.updateWorldMatrix(true, false);
    obj.position.copy(obj.parent.worldToLocal(world.clone()));
    obj.updateMatrixWorld(true);
}

function meshWorld(mesh) {
    return mesh.getWorldPosition(new THREE.Vector3());
}

function worldOffset(root, localVec) {
    root.updateWorldMatrix(true, false);
    const origin = root.localToWorld(new THREE.Vector3());
    return root.localToWorld(localVec.clone()).sub(origin);
}

function vectorToLocal(vec) {
    sketchRoot.updateWorldMatrix(true, false);
    const origin = sketchRoot.localToWorld(new THREE.Vector3());
    return sketchRoot.worldToLocal(origin.add(vec));
}

function parentScale(obj) {
    if (!obj.parent) return 1;
    obj.parent.updateWorldMatrix(true, false);
    const s = new THREE.Vector3();
    obj.parent.getWorldScale(s);
    const avg = (Math.abs(s.x) + Math.abs(s.y) + Math.abs(s.z)) / 3;
    return avg > 1e-8 ? avg : 1;
}

function axesFromNormal(normal) {
    const n = normal.clone();
    if (n.lengthSq() < 1e-12) n.set(0, 0, 1);
    n.normalize();
    const ax = new THREE.Vector3();
    if (Math.abs(n.x) < 1 / 64 && Math.abs(n.y) < 1 / 64) ax.crossVectors(new THREE.Vector3(0, 1, 0), n);
    else ax.crossVectors(new THREE.Vector3(0, 0, 1), n);
    ax.normalize();
    const ay = new THREE.Vector3().crossVectors(n, ax).normalize();
    return { ax: ax, ay: ay, az: n };
}

function fillImageWidth() {
    const meters = app.getGridSize ? app.getGridSize() : 10;
    document.getElementById('imageWidthUnit').textContent = getDisplayUnit();
    document.getElementById('imageWidth').value = formatSnap(meters);
}

function openImageDialog() {
    imageWidthEdited = false;
    imageLoading = false;
    fillImageWidth();
    const file = document.getElementById('imageFile');
    file.value = '';
    document.getElementById('imageDialog').hidden = false;
    document.getElementById('imageWidth').focus();
}

function closeImageDialog() {
    const dialog = document.getElementById('imageDialog');
    if (dialog) dialog.hidden = true;
}

function loadSketchImage() {
    if (imageLoading) return;
    const file = document.getElementById('imageFile').files[0];
    const widthDisplay = parseFloat(document.getElementById('imageWidth').value);
    if (!file) {
        app.setStatus('Choose an image file.');
        return;
    }
    if (!isFinite(widthDisplay) || widthDisplay <= 0) {
        app.setStatus('Enter a width greater than zero.');
        return;
    }
    const widthM = widthDisplay * unitToMeters();
    const url = URL.createObjectURL(file);
    const img = new Image();
    imageLoading = true;
    img.onload = () => {
        imageLoading = false;
        URL.revokeObjectURL(url);
        placeSketchImage(img, file.name, widthM);
        closeImageDialog();
    };
    img.onerror = () => {
        imageLoading = false;
        URL.revokeObjectURL(url);
        app.setStatus('Could not read that image.');
    };
    img.src = url;
}

function placeSketchImage(img, filename, widthM) {
    const aspect = img.naturalWidth / Math.max(img.naturalHeight, 1);
    const heightM = widthM / Math.max(aspect, 1e-8);
    const geo = new THREE.PlaneGeometry(widthM, heightM);
    const tex = new THREE.Texture(img);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.needsUpdate = true;
    const renderer = app.getRenderer && app.getRenderer();
    if (renderer && renderer.capabilities) tex.anisotropy = renderer.capabilities.getMaxAnisotropy();
    const hasAlpha = /\.(png|webp|gif)$/i.test(filename);
    const mat = new THREE.MeshBasicMaterial({
        map: tex,
        side: THREE.DoubleSide,
        transparent: hasAlpha,
        depthWrite: true
    });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.userData.imagePlane = true;
    mesh.renderOrder = 1;
    const up = app.getUp ? app.getUp() : [0, 1, 0];
    const normal = new THREE.Vector3(up[0], up[1], up[2]);
    if (normal.lengthSq() < 1e-8) normal.set(0, 1, 0);
    normal.normalize();
    const widthAxis = new THREE.Vector3(1, 0, 0);
    if (Math.abs(normal.dot(widthAxis)) > 0.9) widthAxis.set(0, 0, 1);
    widthAxis.addScaledVector(normal, -normal.dot(widthAxis)).normalize();
    const heightAxis = new THREE.Vector3().crossVectors(normal, widthAxis).normalize();
    mesh.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(widthAxis, heightAxis, normal));
    const lift = Math.max(widthM, heightM) * 1e-4;
    mesh.position.copy(normal).multiplyScalar(lift);
    app.addModel(mesh, filename || 'Image');
    app.setStatus(mesh.name);
}

function setTool(tool) {
    currentTool = tool;
    toolHint = TOOL_HINTS[tool] || TOOL_HINTS.select;
    document.querySelectorAll('#sketchTools button').forEach((btn) => {
        btn.classList.toggle('active', btn.dataset.tool === tool);
    });
    cancelDraft();
    app.setStatus(toolHint);
}

function snapSize() {
    const value = parseFloat(document.getElementById('sketchSnap').value);
    if (!isFinite(value) || value <= 0) return 0;
    return value * unitToMeters();
}

function activeDrawStyle() {
    const opacity = parseFloat(document.getElementById('sketchOpacity').value);
    const pointSize = parseFloat(document.getElementById('sketchPointSize').value);
    return {
        color: document.getElementById('sketchColor').value || '#0066ff',
        opacity: isFinite(opacity) ? opacity : 1,
        pointSize: isFinite(pointSize) ? pointSize : 3
    };
}

function styleSource() {
    if (selected.length === 0) return null;
    return selected[selected.length - 1];
}

function refreshStyleControls() {
    const src = styleSource();
    const style = activeDrawStyle();
    const color = src && src.userData.color ? src.userData.color : style.color;
    const opacity = src && src.userData.opacity !== undefined ? src.userData.opacity : style.opacity;
    const pointSize = src && src.userData.pointPixels ? src.userData.pointPixels : style.pointSize;
    refreshingUI = true;
    document.getElementById('sketchColor').value = color;
    document.getElementById('sketchOpacity').value = String(opacity);
    document.getElementById('sketchOpacityVal').textContent = Math.round(opacity * 100) + '%';
    document.getElementById('sketchPointSize').value = String(pointSize);
    document.getElementById('sketchPointVal').textContent = String(pointSize);
    refreshingUI = false;
}

function styleMaterial(material, color, opacity) {
    if (!material) return;
    if (color) material.color.set(color);
    if (opacity !== undefined) {
        material.opacity = opacity;
        material.transparent = true;
        material.depthWrite = opacity >= 0.999 && material.depthTest !== false;
    }
    material.needsUpdate = true;
}

function applyStyleToObject(obj, change) {
    if (!obj || !obj.userData || !obj.userData.type) return;
    if (change.color !== undefined && obj.material && obj.material.color) {
        const c = new THREE.Color(change.color);
        obj.userData.originalColor = c.getHex();
        obj.userData.color = '#' + c.getHexString();
        const highlightOnly = obj.userData.highlighted && !selected.includes(obj);
        if (!highlightOnly) obj.material.color.copy(c);
    }
    if (change.opacity !== undefined && obj.material) {
        obj.userData.opacity = change.opacity;
        styleMaterial(obj.material, null, change.opacity);
    }
    if (change.pointSize !== undefined && (obj.userData.type === 'point' || isStrokeType(obj.userData.type))) {
        obj.userData.pointPixels = change.pointSize;
        if (obj.userData.type === 'point') updatePointScale(obj, pointScaleMultiplier(obj));
        if (obj.material && obj.material.linewidth !== undefined) obj.material.linewidth = change.pointSize;
        (obj.userData.points || []).forEach((pt) => {
            if (!pt || !pt.userData) return;
            pt.userData.pointPixels = change.pointSize;
            updatePointScale(pt, pointScaleMultiplier(pt));
        });
    }
}

function applyActiveStyle(change) {
    selected.forEach((obj) => applyStyleToObject(obj, change));
    tempPoints.forEach((pt) => {
        if (pt && pt.userData && pt.userData.freeStanding === false) applyStyleToObject(pt, change);
    });
    if (tempLine && (change.color !== undefined || change.opacity !== undefined || change.pointSize !== undefined)) updateTempLine();
}

function drawingPlane() {
    const up = app.getUp();
    _normal.set(up[0], up[1], up[2]);
    if (_normal.lengthSq() < 1e-8) _normal.set(0, 1, 0);
    _normal.normalize();
    _plane.setFromNormalAndCoplanarPoint(_normal, _hit.set(0, 0, 0));
    return _plane;
}

function workPlaneFrame() {
    const plane = drawingPlane();
    const normal = plane.normal.clone();
    const origin = normal.clone().multiplyScalar(-plane.constant);
    const tangent = new THREE.Vector3(1, 0, 0);
    if (Math.abs(normal.dot(tangent)) > 0.9) tangent.set(0, 1, 0);
    const u = new THREE.Vector3().crossVectors(tangent, normal).normalize();
    const v = new THREE.Vector3().crossVectors(normal, u).normalize();
    return { origin, normal, u, v };
}

function snapToGrid(pos) {
    const snap = snapSize();
    if (snap <= 0) return pos;
    const frame = workPlaneFrame();
    const rel = pos.clone().sub(frame.origin);
    const su = Math.round(rel.dot(frame.u) / snap) * snap;
    const sv = Math.round(rel.dot(frame.v) / snap) * snap;
    return frame.origin.clone().addScaledVector(frame.u, su).addScaledVector(frame.v, sv);
}

function getPointTexture() {
    if (pointTexture) return pointTexture;
    const canvas = document.createElement('canvas');
    canvas.width = 64;
    canvas.height = 64;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(4, 4, 56, 56);
    pointTexture = new THREE.CanvasTexture(canvas);
    return pointTexture;
}

function createPoint(pos, freeStanding) {
    if (!sketchRoot) ensureWorkspace();
    const style = activeDrawStyle();
    const color = new THREE.Color(style.color);
    const mat = new THREE.SpriteMaterial({
        map: getPointTexture(),
        color: color,
        transparent: true,
        opacity: style.opacity,
        depthTest: false,
        depthWrite: false
    });
    const sprite = new THREE.Sprite(mat);
    sprite.name = freeStanding ? 'Point' : 'Vertex';
    sprite.userData = {
        sketch: true,
        type: 'point',
        originalColor: color.getHex(),
        color: '#' + color.getHexString(),
        opacity: style.opacity,
        pointPixels: style.pointSize,
        freeStanding: !!freeStanding
    };
    sprite.visible = !!freeStanding;
    sprite.renderOrder = 3;
    sprite.frustumCulled = false;
    sketchRoot.add(sprite);
    setFromWorld(sprite, pos);
    points.push({ mesh: sprite, freeStanding: !!freeStanding });
    updatePointScale(sprite);
    return sprite;
}

function pointScaleMultiplier(mesh) {
    if (mesh.userData.highlighted) return 3;
    if (mesh === snapTarget) return 1.45;
    if (mesh === hoveredPoint && !selected.includes(mesh)) return 1.25;
    if (selected.includes(mesh)) return 1.3;
    return 1;
}

function worldPerPixel(worldPos) {
    const camera = app.getCamera();
    const renderer = app.getRenderer();
    const height = Math.max(renderer.domElement.clientHeight, 1);
    if (camera.isOrthographicCamera) return ((camera.top - camera.bottom) / camera.zoom) / height;
    const dist = Math.max(camera.position.distanceTo(worldPos), camera.near);
    const vFOV = THREE.MathUtils.degToRad(camera.fov);
    return 2 * Math.tan(vFOV / 2) * dist / height;
}

function updatePointScale(sprite, multiplier) {
    if (!sprite || !sprite.visible) return;
    const pixels = sprite.userData.pointPixels || 3;
    const scale = multiplier === undefined ? 1 : multiplier;
    const worldSize = worldPerPixel(meshWorld(sprite)) * pixels * scale;
    sprite.scale.setScalar(worldSize / parentScale(sprite));
}

function restorePointAppearance(pt) {
    if (!pt || !pt.material) return;
    if (pt.userData.highlighted) pt.material.color.setHex(GREEN);
    else if (pt.userData.originalColor !== undefined) pt.material.color.setHex(pt.userData.originalColor);
    updatePointScale(pt, pointScaleMultiplier(pt));
}

function pointerSnapDistance(worldPos) {
    const pixels = worldPerPixel(worldPos) * 14;
    const snap = snapSize();
    return Math.max(pixels, snap > 0 ? snap : 0);
}

function findSnapPoint(worldPos, maxDist, ignore) {
    let closest = null;
    let minDist = maxDist === undefined ? pointerSnapDistance(worldPos) : maxDist;
    for (let i = 0; i < points.length; i++) {
        const mesh = points[i].mesh;
        if (!mesh.visible) continue;
        if (ignore && ignore.has(mesh)) continue;
        const d = meshWorld(mesh).distanceTo(worldPos);
        if (d < minDist) {
            minDist = d;
            closest = mesh;
        }
    }
    return closest;
}

function draftPointSet() {
    return new Set(tempPoints);
}

function isStrokeType(type) {
    return type === 'line' || type === 'spline' || type === 'polygon' || type === 'rectangle' || type === 'circle';
}

function onPointerDown(e) {
    if (!active) return;
    const tc = app.getTransformControls();
    if ((tc && tc.dragging) || e.button === 1) return;
    if (app.pointerInViewGizmo(e)) return;
    if (e.button === 2) {
        if ((currentTool === 'line' || currentTool === 'spline') && tempPoints.length >= 2) finishGeometry();
        updatePreviewLine(null);
        return;
    }
    if (e.button !== 0) return;
    if (currentTool === 'select') {
        handleSelect(e);
        return;
    }
    ensureWorkspace();
    if (!sketchRoot) return;
    const raw = getIntersection(e.clientX, e.clientY);
    if (!raw || shapeDrag) return;
    let pos = snapToGrid(raw);

    if (currentTool === 'point') {
        publishItem(createPoint(pos, true), 'Point');
        app.setStatus('Point');
        return;
    }

    if (currentTool === 'line' || currentTool === 'spline') {
        const snap = findSnapPoint(pos, undefined, draftPointSet());
        if (snap) pos = meshWorld(snap);
        const ptMesh = draftPoint(pos, snap);
        if (tempPoints.length && ptMesh === tempPoints[tempPoints.length - 1]) return;
        ptMesh.visible = true;
        tempPoints.push(ptMesh);
        updateTempLine();
        updatePreviewLine(null);
        return;
    }

    if (currentTool === 'polygon') {
        if (polygonCanClose(raw, pos)) {
            finishPolygon();
            updatePreviewLine(null);
            return;
        }
        const snap = findSnapPoint(pos, undefined, draftPointSet());
        if (snap) pos = meshWorld(snap);
        const ptMesh = draftPoint(pos, snap);
        if (tempPoints.length && ptMesh === tempPoints[tempPoints.length - 1]) return;
        ptMesh.visible = true;
        tempPoints.push(ptMesh);
        updateTempLine();
        updatePreviewLine(null);
        return;
    }

    if (currentTool === 'rectangle' || currentTool === 'circle') {
        const snap = findSnapPoint(pos);
        if (snap) pos = meshWorld(snap);
        shapeDrag = { tool: currentTool, origin: pos.clone(), pointerId: e.pointerId };
        const el = app.getRenderer().domElement;
        if (el.setPointerCapture && e.pointerId != null) {
            try { el.setPointerCapture(e.pointerId); } catch (err) { /* already released */ }
        }
        updatePreviewStroke(null);
    }
}

function onPointerUp(e) {
    if (!shapeDrag) return;
    if (e.type !== 'pointercancel' && e.button !== 0) return;
    const tool = shapeDrag.tool;
    const origin = shapeDrag.origin;
    shapeDrag = null;
    if (!active || e.type === 'pointercancel' || tool !== currentTool) {
        updatePreviewStroke(null);
        return;
    }
    const raw = getIntersection(e.clientX, e.clientY);
    if (!raw) {
        updatePreviewStroke(null);
        return;
    }
    let pos = snapToGrid(raw);
    const near = findSnapPoint(pos);
    if (near) pos = meshWorld(near);
    if (tool === 'rectangle') commitRectangle(origin, pos);
    else commitCircle(origin, pos);
    updatePreviewStroke(null);
}

function pickScreenPoint(clientX, clientY) {
    const renderer = app.getRenderer();
    const camera = app.getCamera();
    const rect = renderer.domElement.getBoundingClientRect();
    let best = null;
    let bestD = Infinity;
    for (let i = 0; i < points.length; i++) {
        const mesh = points[i].mesh;
        if (!mesh.visible) continue;
        const world = meshWorld(mesh);
        _proj.copy(world).project(camera);
        if (_proj.z < -1 || _proj.z > 1) continue;
        const x = (_proj.x * 0.5 + 0.5) * rect.width + rect.left;
        const y = (-_proj.y * 0.5 + 0.5) * rect.height + rect.top;
        const reach = pickReach(world, mesh.userData.pointPixels);
        const d = Math.hypot(x - clientX, y - clientY);
        if (d <= reach && d < bestD) {
            bestD = d;
            best = mesh;
        }
    }
    return best;
}

function projectClient(world, rect) {
    _proj.copy(world).project(app.getCamera());
    if (_proj.z < -1 || _proj.z > 1) return null;
    return {
        x: (_proj.x * 0.5 + 0.5) * rect.width + rect.left,
        y: (-_proj.y * 0.5 + 0.5) * rect.height + rect.top
    };
}

function pickReach(worldPos, pixels) {
    const marker = (pixels || 3) * 0.5 + 8;
    const snap = snapSize();
    const px = worldPerPixel(worldPos);
    const halfCell = snap > 0 && px > 0 ? (snap * 0.7071) / px + 2 : 0;
    return Math.max(marker, halfCell, 12);
}

function pickScreenStroke(clientX, clientY) {
    const renderer = app.getRenderer();
    const rect = renderer.domElement.getBoundingClientRect();
    const strokes = sketchStrokes();
    let best = null;
    let bestD = Infinity;
    for (let s = 0; s < strokes.length; s++) {
        const stroke = strokes[s];
        const geo = stroke.geometry;
        const attrS = geo && geo.attributes && geo.attributes.instanceStart;
        const attrE = geo && geo.attributes && geo.attributes.instanceEnd;
        if (!attrS || !attrE) continue;
        stroke.updateMatrixWorld(true);
        const count = Math.min(geo.instanceCount || attrS.count, attrS.count);
        for (let i = 0; i < count; i++) {
            _segA.fromBufferAttribute(attrS, i).applyMatrix4(stroke.matrixWorld);
            _segB.fromBufferAttribute(attrE, i).applyMatrix4(stroke.matrixWorld);
            const a = projectClient(_segA, rect);
            const b = projectClient(_segB, rect);
            if (!a || !b) continue;
            const abx = b.x - a.x;
            const aby = b.y - a.y;
            const ab2 = abx * abx + aby * aby;
            let t = ab2 > 0 ? ((clientX - a.x) * abx + (clientY - a.y) * aby) / ab2 : 0;
            t = Math.max(0, Math.min(1, t));
            const d = Math.hypot(clientX - (a.x + abx * t), clientY - (a.y + aby * t));
            const reach = pickReach(_segA, stroke.userData.pointPixels);
            if (d <= reach && d < bestD) {
                bestD = d;
                best = stroke;
            }
        }
    }
    return best;
}

function handleSelect(e) {
    if (!sketchRoot) return;
    sketchRoot.updateMatrixWorld(true);
    const pointHit = pickScreenPoint(e.clientX, e.clientY);
    const strokeHit = pointHit ? null : pickScreenStroke(e.clientX, e.clientY);

    if (pointHit || strokeHit) {
        const obj = pointHit || strokeHit;
        if (!e.shiftKey) clearSelection();
        if (isStrokeType(obj.userData.type)) {
            clearSelection();
            highlightLineVertices(obj);
        } else {
            toggleSelect(obj);
        }
        syncSketchGizmo();
        const count = selected.length;
        if (count === 1) app.setStatus(selected[0].name || selected[0].userData.type);
        else app.setStatus(count + ' selected');
    } else if (!e.shiftKey) {
        clearSelection();
        detachIfSketch();
    }
}

function syncSketchGizmo() {
    const tc = app.getTransformControls();
    if (!tc) return;
    if (selected.length === 1 && selected[0].userData.type === 'point') {
        tc.attach(selected[0]);
        app.highlightXform(tc.mode);
    } else if (tc.object && tc.object.userData && tc.object.userData.sketch) {
        tc.detach();
        app.highlightXform(null);
    }
}

function highlightLineVertices(lineOrSpline) {
    clearHighlightedVertices();
    const verts = lineOrSpline.userData.points || [];
    verts.forEach((pt) => {
        pt.visible = true;
        if (pt.material) pt.material.color.setHex(GREEN);
        pt.userData.highlighted = true;
        highlightedLinePoints.push(pt);
        updatePointScale(pt, 3);
    });
    selected.push(lineOrSpline);
    refreshStyleControls();
}

function clearHighlightedVertices() {
    highlightedLinePoints.forEach((pt) => {
        if (!pt.userData.freeStanding) pt.visible = false;
        if (pt.material && pt.userData.originalColor !== undefined) pt.material.color.setHex(pt.userData.originalColor);
        pt.userData.highlighted = false;
        updatePointScale(pt, 1);
    });
    highlightedLinePoints = [];
}

function toggleSelect(obj) {
    const idx = selected.indexOf(obj);
    if (idx >= 0) selected.splice(idx, 1);
    else selected.push(obj);
    refreshStyleControls();
}

function clearSelection() {
    selected = [];
    clearHighlightedVertices();
    refreshStyleControls();
    if (active) app.setStatus(toolHint);
}

function detachIfSketch() {
    const tc = app.getTransformControls();
    if (tc && tc.object && tc.object.userData && tc.object.userData.sketch) {
        tc.detach();
        app.highlightXform(null);
    }
}

function strokeResolution() {
    const el = app.getRenderer().domElement;
    return new THREE.Vector2(Math.max(el.clientWidth, 1), Math.max(el.clientHeight, 1));
}

function makeStrokeMaterial(color, opacity, pixels) {
    return new LineMaterial({
        color: color,
        linewidth: pixels,
        worldUnits: false,
        transparent: true,
        opacity: opacity,
        depthWrite: opacity >= 0.999,
        resolution: strokeResolution()
    });
}

function makeStroke(vectors, material) {
    const positions = [];
    vectors.forEach((v) => positions.push(v.x, v.y, v.z));
    const geo = new LineGeometry();
    geo.setPositions(positions);
    const line = new Line2(geo, material);
    line.userData.sketch = true;
    line.renderOrder = 2;
    line.frustumCulled = false;
    line.computeLineDistances();
    return line;
}

function setStrokePositions(stroke, vectors) {
    if (!stroke || vectors.length < 2) return;
    const positions = [];
    vectors.forEach((v) => positions.push(v.x, v.y, v.z));
    stroke.geometry.setPositions(positions);
    stroke.computeLineDistances();
}

function disposeStroke(stroke) {
    if (!stroke) return;
    if (stroke.parent) stroke.parent.remove(stroke);
    if (stroke.geometry) stroke.geometry.dispose();
    if (stroke.material) stroke.material.dispose();
}

function sketchStrokes() {
    return []
        .concat(lines.map((l) => l.line))
        .concat(curves.map((c) => c.spline))
        .concat(polygons.map((p) => p.line))
        .concat(rectangles.map((r) => r.line))
        .concat(circles.map((c) => c.line));
}

function updateLineResolutions() {
    if (!app) return;
    const size = strokeResolution();
    const visit = (obj) => {
        if (obj && obj.material && obj.material.resolution) obj.material.resolution.copy(size);
    };
    lines.forEach((l) => visit(l.line));
    curves.forEach((c) => visit(c.spline));
    polygons.forEach((p) => visit(p.line));
    rectangles.forEach((r) => visit(r.line));
    circles.forEach((c) => visit(c.line));
    visit(tempLine);
    visit(previewLine);
}

function updateTempLine() {
    disposeStroke(tempLine);
    tempLine = null;
    if (tempPoints.length < 2) return;
    const style = activeDrawStyle();
    const color = new THREE.Color(style.color);
    tempLine = makeStroke(tempPoints.map((m) => m.position), makeStrokeMaterial(color, style.opacity, style.pointSize));
    tempLine.userData.sketch = true;
    sketchRoot.add(tempLine);
}

function updatePreviewStroke(vectors) {
    disposeStroke(previewLine);
    previewLine = null;
    if (!vectors || vectors.length < 2) return;
    previewLine = makeStroke(vectors, makeStrokeMaterial(PREVIEW_COLOR, 0.7, activeDrawStyle().pointSize));
    previewLine.userData.sketch = true;
    sketchRoot.add(previewLine);
}

function updatePreviewLine(endPos) {
    if (!endPos || tempPoints.length === 0 || !sketchRoot) {
        updatePreviewStroke(null);
        return;
    }
    updatePreviewStroke([tempPoints[tempPoints.length - 1].position.clone(), toLocal(endPos)]);
}

function styleDataFrom(style, color) {
    return {
        originalColor: color.getHex(),
        color: '#' + color.getHexString(),
        opacity: style.opacity,
        pointPixels: style.pointSize
    };
}

function finishGeometry() {
    disposeStroke(tempLine);
    tempLine = null;
    disposeStroke(previewLine);
    previewLine = null;
    if (tempPoints.length < 2) {
        tempPoints = [];
        return;
    }
    const style = activeDrawStyle();
    const color = new THREE.Color(style.color);
    const styleData = styleDataFrom(style, color);
    tempPoints.forEach((pt) => {
        if (pt.userData && pt.userData.freeStanding === false) {
            pt.userData.pointPixels = style.pointSize;
            updatePointScale(pt, pointScaleMultiplier(pt));
        }
    });
    const positions = tempPoints.map((m) => m.position);
    if (currentTool === 'line') {
        const line = makeStroke(positions, makeStrokeMaterial(color, style.opacity, style.pointSize));
        line.name = 'Line';
        line.userData = Object.assign({ sketch: true, type: 'line', points: tempPoints.slice() }, styleData);
        sketchRoot.add(line);
        lines.push({ line: line, points: tempPoints.slice() });
        app.setStatus('Line');
    } else {
        const curve = new THREE.CatmullRomCurve3(tempPoints.map((m) => m.position.clone()));
        const spline = makeStroke(curve.getPoints(120), makeStrokeMaterial(color, style.opacity, style.pointSize));
        spline.name = 'Spline';
        spline.userData = Object.assign({
            sketch: true,
            type: 'spline',
            points: tempPoints.slice(),
            curve: curve
        }, styleData);
        sketchRoot.add(spline);
        curves.push({ spline: spline, points: tempPoints.slice(), curve: curve });
        app.setStatus('Spline');
    }
    const done = tempPoints.slice();
    tempPoints = [];
    done.forEach(hideConstructionPoint);
    const made = lines.length && currentTool === 'line' ? lines[lines.length - 1].line : (curves.length ? curves[curves.length - 1].spline : null);
    if (made) publishItem(made, made.name);
    else noteSketchChange();
}

function closedLoop(vectors) {
    if (!vectors.length) return vectors;
    const first = vectors[0];
    const last = vectors[vectors.length - 1];
    if (last !== first && last.distanceTo(first) < 1e-8) return vectors;
    return vectors.concat([first]);
}

function hideConstructionPoint(pt) {
    if (pt && pt.userData && pt.userData.freeStanding === false && !pt.userData.highlighted) pt.visible = false;
}

function cancelDraft() {
    tempPoints.forEach(hideConstructionPoint);
    tempPoints = [];
    disposeStroke(tempLine);
    tempLine = null;
    disposeStroke(previewLine);
    previewLine = null;
    shapeDrag = null;
}

function polygonCloseLimit(startPos) {
    const clickable = worldPerPixel(startPos) * 12;
    const snap = snapSize();
    if (snap > 0) return Math.max(snap, clickable);
    return clickable;
}

function polygonCanClose(raw, snapped) {
    if (tempPoints.length < 3) return false;
    const start = meshWorld(tempPoints[0]);
    const limit = polygonCloseLimit(start);
    if (raw && raw.distanceTo(start) <= limit) return true;
    return snapped.distanceTo(start) <= Math.max(limit * 0.5, 1e-8);
}

function pointAt(pos) {
    let best = null;
    let bestD = 1e-5;
    for (let i = 0; i < points.length; i++) {
        const mesh = points[i].mesh;
        if (!mesh || isPublished(mesh) || mesh.userData.freeStanding) continue;
        const d = meshWorld(mesh).distanceTo(pos);
        if (d < bestD) {
            bestD = d;
            best = mesh;
        }
    }
    return best || createPoint(pos, false);
}

function styledStroke(type, name, vectors, pointList, extra) {
    const style = activeDrawStyle();
    const color = new THREE.Color(style.color);
    pointList.forEach((pt) => {
        if (pt.userData && pt.userData.freeStanding === false) {
            pt.userData.pointPixels = style.pointSize;
            updatePointScale(pt, pointScaleMultiplier(pt));
        }
    });
    const stroke = makeStroke(vectors, makeStrokeMaterial(color, style.opacity, style.pointSize));
    stroke.name = name;
    stroke.userData = Object.assign({
        sketch: true,
        type: type,
        points: pointList.slice()
    }, styleDataFrom(style, color), extra || {});
    sketchRoot.add(stroke);
    return stroke;
}

function finishPolygon() {
    disposeStroke(tempLine);
    tempLine = null;
    disposeStroke(previewLine);
    previewLine = null;
    if (tempPoints.length < 3) {
        tempPoints.forEach(hideConstructionPoint);
        tempPoints = [];
        return;
    }
    const pts = tempPoints.slice();
    tempPoints = [];
    const line = styledStroke('polygon', 'Polygon', closedLoop(pts.map((p) => p.position)), pts);
    polygons.push({ line: line, points: pts });
    pts.forEach(hideConstructionPoint);
    publishItem(line, 'Polygon');
    app.setStatus('Polygon');
}

function rectangleCorners(a, b) {
    const frame = workPlaneFrame();
    const ra = a.clone().sub(frame.origin);
    const rb = b.clone().sub(frame.origin);
    const au = ra.dot(frame.u);
    const av = ra.dot(frame.v);
    const bu = rb.dot(frame.u);
    const bv = rb.dot(frame.v);
    const at = (su, sv) => frame.origin.clone().addScaledVector(frame.u, su).addScaledVector(frame.v, sv);
    return {
        corners: [at(au, av), at(bu, av), at(bu, bv), at(au, bv)],
        width: Math.abs(au - bu),
        height: Math.abs(av - bv)
    };
}

function commitRectangle(a, b) {
    const rect = rectangleCorners(a, b);
    if (rect.width < 1e-5 || rect.height < 1e-5) return;
    const pts = rect.corners.map(pointAt);
    const line = styledStroke('rectangle', 'Rectangle', closedLoop(pts.map((p) => p.position)), pts);
    rectangles.push({ line: line, points: pts });
    pts.forEach(hideConstructionPoint);
    publishItem(line, 'Rectangle');
    app.setStatus('Rectangle');
}

function planeDistance(a, b) {
    const normal = drawingPlane().normal.clone();
    const delta = b.clone().sub(a);
    delta.addScaledVector(normal, -delta.dot(normal));
    return delta.length();
}

function circleSamples(center, radius, axisU, axisV) {
    const curve = new THREE.EllipseCurve(0, 0, radius, radius, 0, Math.PI * 2, false, 0);
    return curve.getPoints(64).map((p) => center.clone().addScaledVector(axisU, p.x).addScaledVector(axisV, p.y));
}

function commitCircle(center, edge) {
    const radius = planeDistance(center, edge);
    if (radius < 1e-5) return;
    const frame = workPlaneFrame();
    const centerPt = pointAt(center);
    const axisU = vectorToLocal(frame.u);
    const axisV = vectorToLocal(frame.v);
    const line = styledStroke('circle', 'Circle', circleSamples(centerPt.position, radius, axisU, axisV), [centerPt], {
        radius: radius,
        axisU: axisU,
        axisV: axisV
    });
    circles.push({ line: line, points: [centerPt] });
    hideConstructionPoint(centerPt);
    publishItem(line, 'Circle');
    app.setStatus('Circle');
}

function updateDependents() {
    lines.forEach((l) => {
        if (l.points) setStrokePositions(l.line, l.points.map((p) => p.position));
    });
    curves.forEach((c) => {
        if (c.curve && c.points) {
            c.curve.points = c.points.map((p) => p.position.clone());
            setStrokePositions(c.spline, c.curve.getPoints(120));
        }
    });
    polygons.forEach((p) => {
        if (p.points && p.points.length >= 2) setStrokePositions(p.line, closedLoop(p.points.map((pt) => pt.position)));
    });
    rectangles.forEach((r) => {
        if (r.points && r.points.length >= 2) setStrokePositions(r.line, closedLoop(r.points.map((pt) => pt.position)));
    });
    circles.forEach((c) => {
        const ud = c.line.userData;
        const center = ud.points && ud.points[0];
        if (!center || !ud.axisU || !ud.axisV) return;
        setStrokePositions(c.line, circleSamples(center.position, ud.radius, ud.axisU, ud.axisV));
    });
    sketchStrokes().forEach(syncOutlineProxy);
    points.forEach((p) => { if (p.mesh) syncOutlineProxy(p.mesh); });
}

let outlineMaterial = null;

function getOutlineMaterial() {
    if (!outlineMaterial) {
        outlineMaterial = new THREE.MeshBasicMaterial({
            colorWrite: false,
            depthWrite: false,
            transparent: true,
            opacity: 0,
            side: THREE.DoubleSide
        });
    }
    return outlineMaterial;
}

const _boundsPoint = new THREE.Vector3();

function findOutlineProxy(obj) {
    return (obj && obj.userData && obj.userData.outlineMesh) || null;
}

function dropOutlineProxy(obj) {
    const proxy = findOutlineProxy(obj);
    if (!proxy) return;
    if (proxy.geometry) proxy.geometry.dispose();
    if (proxy.parent) proxy.parent.remove(proxy);
    obj.userData.outlineMesh = null;
}

function syncOutlineTransform(obj) {
    const proxy = findOutlineProxy(obj);
    if (!proxy) return;
    if (!obj.parent) {
        dropOutlineProxy(obj);
        return;
    }
    obj.updateWorldMatrix(true, false);
    obj.matrixWorld.decompose(proxy.position, proxy.quaternion, proxy.scale);
}

function mountOutlineProxy(obj, proxy) {
    const scene = app.getScene();
    if (!scene) return;
    proxy.name = 'outline';
    proxy.userData = { outlineProxy: true, sketch: true };
    proxy.frustumCulled = false;
    proxy.raycast = function () {};
    obj.userData.outlineMesh = proxy;
    if (proxy.parent !== scene) scene.add(proxy);
    syncOutlineTransform(obj);
}

export function writeObjectBounds(obj, box) {
    box.makeEmpty();
    if (!obj) return box;
    if (obj.userData && obj.userData.sketch && !obj.userData.outlineProxy && writeSketchBounds(obj, box)) return box;
    return box.setFromObject(obj);
}

function writeSketchBounds(obj, box) {
    if (obj.userData.type === 'point') {
        box.expandByPoint(obj.getWorldPosition(_boundsPoint));
        return true;
    }
    const samples = strokeLocalPoints(obj);
    if (!samples || !samples.length) return false;
    obj.updateWorldMatrix(true, false);
    for (let i = 0; i < samples.length; i++) {
        _boundsPoint.copy(samples[i]);
        obj.localToWorld(_boundsPoint);
        box.expandByPoint(_boundsPoint);
    }
    return !box.isEmpty();
}

function strokeLocalPoints(obj) {
    const data = obj.userData || {};
    const pts = data.points || [];
    if (data.type === 'spline' && pts.length >= 2) {
        return new THREE.CatmullRomCurve3(pts.map((p) => p.position.clone())).getPoints(64);
    }
    if (data.type === 'circle') {
        const center = pts[0];
        if (!center || !data.axisU || !data.axisV || !(data.radius > 0)) return null;
        return circleSamples(center.position, data.radius, data.axisU, data.axisV);
    }
    const locals = pts.map((p) => p.position.clone());
    if ((data.type === 'polygon' || data.type === 'rectangle') && locals.length >= 2) return closedLoop(locals);
    return locals.length >= 2 ? locals : null;
}

function outlineHalfWidth(obj, samples) {
    const box = new THREE.Box3();
    samples.forEach((p) => box.expandByPoint(p));
    const size = box.getSize(new THREE.Vector3());
    const span = Math.max(size.x, size.y, size.z);
    const pixel = worldPerPixel(obj.getWorldPosition(new THREE.Vector3())) * 4;
    if (!(span > 1e-6)) return Math.max(pixel, 0.01);
    return Math.min(Math.max(pixel, span * 0.004), span * 0.03);
}

function ribbonGeometry(samples, half) {
    const positions = [];
    const dir = new THREE.Vector3();
    const side = new THREE.Vector3();
    const lift = new THREE.Vector3();
    const worldUp = new THREE.Vector3(0, 1, 0);
    const fallback = new THREE.Vector3(1, 0, 0);
    const corners = [0, 1, 2, 3].map(() => new THREE.Vector3());
    const next = [0, 1, 2, 3].map(() => new THREE.Vector3());
    const place = (point, out) => {
        out[0].copy(point).add(side).add(lift);
        out[1].copy(point).add(side).sub(lift);
        out[2].copy(point).sub(side).sub(lift);
        out[3].copy(point).sub(side).add(lift);
    };
    const pushTri = (a, b, c) => positions.push(a.x, a.y, a.z, b.x, b.y, b.z, c.x, c.y, c.z);
    for (let i = 0; i < samples.length - 1; i++) {
        dir.subVectors(samples[i + 1], samples[i]);
        if (dir.lengthSq() < 1e-16) continue;
        dir.normalize();
        side.crossVectors(dir, worldUp);
        if (side.lengthSq() < 1e-12) side.crossVectors(dir, fallback);
        side.normalize().multiplyScalar(half);
        lift.crossVectors(dir, side).normalize().multiplyScalar(half);
        place(samples[i], corners);
        place(samples[i + 1], next);
        for (let k = 0; k < 4; k++) {
            const j = (k + 1) % 4;
            pushTri(corners[k], next[k], next[j]);
            pushTri(corners[k], next[j], corners[j]);
        }
    }
    if (!positions.length) return null;
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    return geo;
}

function syncOutlineProxy(obj) {
    if (!obj || !obj.userData || !obj.userData.sketch || obj.userData.outlineProxy) return;
    let proxy = findOutlineProxy(obj);
    if (obj.userData.type === 'point') {
        if (obj.userData.freeStanding === false) {
            dropOutlineProxy(obj);
            return;
        }
        if (!proxy) {
            proxy = new THREE.Mesh(new THREE.SphereGeometry(0.5, 12, 8), getOutlineMaterial());
            mountOutlineProxy(obj, proxy);
        } else syncOutlineTransform(obj);
        return;
    }
    const samples = strokeLocalPoints(obj);
    if (!samples) {
        dropOutlineProxy(obj);
        return;
    }
    const geo = ribbonGeometry(samples, outlineHalfWidth(obj, samples));
    if (!geo) {
        dropOutlineProxy(obj);
        return;
    }
    if (!proxy) {
        proxy = new THREE.Mesh(geo, getOutlineMaterial());
        mountOutlineProxy(obj, proxy);
    } else {
        proxy.geometry.dispose();
        proxy.geometry = geo;
        syncOutlineTransform(obj);
    }
}

function getIntersection(clientX, clientY) {
    const renderer = app.getRenderer();
    const camera = app.getCamera();
    const rect = renderer.domElement.getBoundingClientRect();
    if (rect.width < 1 || rect.height < 1) return null;
    const mouse = new THREE.Vector2(
        ((clientX - rect.left) / rect.width) * 2 - 1,
        -((clientY - rect.top) / rect.height) * 2 + 1
    );
    raycaster.setFromCamera(mouse, camera);
    const pt = new THREE.Vector3();
    if (raycaster.ray.intersectPlane(drawingPlane(), pt)) return pt;
    return null;
}

function onPointerMove(e) {
    if (!active) return;
    const raw = getIntersection(e.clientX, e.clientY);
    let snapped = raw;
    if (raw) {
        snapped = snapToGrid(raw);
        const cursor = document.getElementById('sketchCursor');
        cursor.textContent = formatSceneVec(snapped);
    }
    if (hoveredPoint && hoveredPoint !== snapTarget) restorePointAppearance(hoveredPoint);
    if (snapTarget && snapTarget !== hoveredPoint) restorePointAppearance(snapTarget);
    hoveredPoint = null;
    snapTarget = null;
    if (!snapped) {
        updatePreviewStroke(null);
        return;
    }

    const hover = findSnapPoint(snapped, undefined, currentTool === 'polygon' ? draftPointSet() : null);
    if (hover && hover.visible) {
        hoveredPoint = hover;
        if (!selected.includes(hover) && !hover.userData.highlighted) {
            hover.material.color.setHex(HOVER_COLOR);
            updatePointScale(hover, 1.25);
        }
    }

    if (shapeDrag && shapeDrag.tool === currentTool) {
        let end = snapped.clone();
        const near = findSnapPoint(end);
        if (near) end = meshWorld(near);
        if (shapeDrag.tool === 'rectangle') {
            const rect = rectangleCorners(shapeDrag.origin, end);
            updatePreviewStroke(rect.width > 1e-8 || rect.height > 1e-8 ? closedLoop(rect.corners.map((p) => toLocal(p))) : null);
        } else {
            const radius = planeDistance(shapeDrag.origin, end);
            const frame = workPlaneFrame();
            updatePreviewStroke(radius > 1e-6 ? circleSamples(toLocal(shapeDrag.origin), radius, vectorToLocal(frame.u), vectorToLocal(frame.v)) : null);
        }
        if (near) {
            snapTarget = near;
            near.material.color.setHex(SNAP_COLOR);
            updatePointScale(near, 1.4);
        }
        return;
    }

    const chainTool = currentTool === 'line' || currentTool === 'spline' || currentTool === 'polygon';
    const closing = currentTool === 'polygon' && polygonCanClose(raw, snapped);
    if (closing) {
        const start = tempPoints[0];
        snapTarget = start;
        start.material.color.setHex(SNAP_COLOR);
        updatePointScale(start, 1.4);
        updatePreviewLine(meshWorld(start));
        return;
    }
    if ((chainTool || currentTool === 'rectangle' || currentTool === 'circle') && hover) {
        snapTarget = hover;
        hover.material.color.setHex(SNAP_COLOR);
        updatePointScale(hover, 1.4);
    }
    if (chainTool && tempPoints.length > 0) updatePreviewLine(hover ? meshWorld(hover) : snapped);
    else updatePreviewLine(null);
}

function pointUsedByStroke(pt, except) {
    return sketchStrokes().some((stroke) => stroke !== except && (stroke.userData.points || []).indexOf(pt) >= 0);
}

function dropWhere(list, pred) {
    for (let i = list.length - 1; i >= 0; i--) {
        if (pred(list[i])) list.splice(i, 1);
    }
}

function dropStroke(obj) {
    dropOutlineProxy(obj);
    disposeStroke(obj);
    dropWhere(lines, (l) => l.line === obj);
    dropWhere(curves, (c) => c.spline === obj);
    dropWhere(polygons, (p) => p.line === obj);
    dropWhere(rectangles, (r) => r.line === obj);
    dropWhere(circles, (c) => c.line === obj);
}

function removePoint(pt) {
    dropOutlineProxy(pt);
    if (pt.parent) pt.parent.remove(pt);
    if (pt.material) {
        if (pt.material.map && pt.material.map !== pointTexture) pt.material.map.dispose();
        pt.material.dispose();
    }
    const idx = points.findIndex((p) => p.mesh === pt);
    if (idx >= 0) points.splice(idx, 1);
}

function removeSketchObject(obj) {
    if (!obj || !obj.userData) return;
    const type = obj.userData.type;
    if (type === 'point') {
        const strokes = sketchStrokes().slice();
        removePoint(obj);
        strokes.forEach((stroke) => {
            const list = stroke.userData.points || [];
            if (list.indexOf(obj) < 0) return;
            const next = list.filter((p) => p !== obj);
            stroke.userData.points = next;
            const rec = recordOf(stroke);
            if (rec) rec.points = next;
            const min = stroke.userData.type === 'polygon' ? 3
                : stroke.userData.type === 'rectangle' ? 4
                : stroke.userData.type === 'circle' ? 1
                : 2;
            if (next.length < min) removeSketchObject(stroke);
        });
        updateDependents();
        return;
    }
    if (!isStrokeType(type)) return;
    const owned = (obj.userData.points || []).slice();
    dropStroke(obj);
    owned.forEach((pt) => {
        if (!pt || !pt.userData || pt.userData.freeStanding) return;
        if (pointUsedByStroke(pt, null)) return;
        removePoint(pt);
    });
}

function recordOf(stroke) {
    return lines.find((l) => l.line === stroke)
        || curves.find((c) => c.spline === stroke)
        || polygons.find((p) => p.line === stroke)
        || rectangles.find((r) => r.line === stroke)
        || circles.find((c) => c.line === stroke)
        || null;
}

function deleteSketchSelection() {
    const doomed = selected.slice();
    clearSelection();
    detachIfSketch();
    if (!doomed.length) {
        app.setStatus('Nothing selected.');
        return;
    }
    doomed.forEach(removeSketchObject);
    app.setStatus(toolHint);
    noteSketchChange();
}

function addImportedVertices(type, vertices) {
    const min = (type === 'polygon' || type === 'rectangle') ? 3 : 2;
    if (!vertices || vertices.length < min) return false;
    const pts = vertices.map((v) => createPoint(v, false));
    const positions = pts.map((p) => p.position.clone());
    const name = type === 'polygon' ? 'Polygon' : type === 'rectangle' ? 'Rectangle' : 'Line';
    const loop = (type === 'polygon' || type === 'rectangle') ? closedLoop(positions) : positions;
    const stroke = styledStroke(type, name, loop, pts);
    if (type === 'line') lines.push({ line: stroke, points: pts });
    else if (type === 'polygon') polygons.push({ line: stroke, points: pts });
    else rectangles.push({ line: stroke, points: pts });
    pts.forEach(hideConstructionPoint);
    publishItem(stroke, name);
    return true;
}

function addImportedSpline(vertices) {
    if (!vertices || vertices.length < 2) return false;
    const pts = vertices.map((v) => createPoint(v, false));
    const curve = new THREE.CatmullRomCurve3(pts.map((p) => p.position.clone()));
    const stroke = styledStroke('spline', 'Spline', curve.getPoints(120), pts, { curve: curve });
    curves.push({ spline: stroke, points: pts, curve: curve });
    pts.forEach(hideConstructionPoint);
    publishItem(stroke, 'Spline');
    return true;
}

function addImportedCircle(center, radius, normal) {
    if (!center || !(radius > 1e-8)) return false;
    const axis = axesFromNormal(normal || new THREE.Vector3(0, 0, 1));
    const centerPt = createPoint(center, false);
    const axisU = vectorToLocal(axis.ax);
    const axisV = vectorToLocal(axis.ay);
    const stroke = styledStroke('circle', 'Circle', circleSamples(centerPt.position, radius, axisU, axisV), [centerPt], {
        radius: radius,
        axisU: axisU,
        axisV: axisV
    });
    circles.push({ line: stroke, points: [centerPt] });
    hideConstructionPoint(centerPt);
    publishItem(stroke, 'Circle');
    return true;
}
