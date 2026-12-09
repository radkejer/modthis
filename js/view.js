import * as THREE from 'three';
import { ViewHelper } from 'three/addons/helpers/ViewHelper.js';
import { formatSceneVec, getDisplayUnit, modelRootOf, setDisplayUnit, syncModelSelection, unitToMeters } from './common.js?v=10';
import { applyDisplayUnit, writeObjectBounds } from './sketch.js?v=13';

const VERTEX_SNAP_PX = 10;
const _statusPos = new THREE.Vector3();
const _statusSize = new THREE.Vector3();
const _statusBox = new THREE.Box3();
const _statusPart = new THREE.Box3();
const _snapPos = new THREE.Vector3();
const _snapBest = new THREE.Vector3();
const _snapView = new THREE.Vector3();
const _snapNdc = new THREE.Vector3();
const _snapSphere = new THREE.Sphere();
const _snapClient = { x: 0, y: 0, depth: 0 };
const _lastCam = new THREE.Vector3();
const _lastQuat = new THREE.Quaternion();
const viewOrtho = new THREE.OrthographicCamera(-2, 2, 2, -2, 0, 4);
viewOrtho.position.set(0, 0, 2);
const GIZMO_CSS = 128;
const GIZMO_PICK_NDC = 0.26;
const GIZMO_SHAFT_NDC = 0.12;
const _gizmoHit = new THREE.Vector3();
const _gizmoViewport = new THREE.Vector4();
const _viewOffset = new THREE.Vector3();
const _spin = new THREE.Quaternion();
const _origin = new THREE.Vector3();
const VIEW_AXIS = {
    posX: [0, 1], negX: [0, -1],
    posY: [1, 1], negY: [1, -1],
    posZ: [2, 1], negZ: [2, -1]
};

let app;
let up = [0, 1, 0];
let grid = null;
let axesHelper = null;
let viewHelper = null;
let viewAnim = null;
let gizmoPointer = false;
let treeDismissed = false;
const collapsedNodes = new Set();
let collapseHold = null;
let pointerOverView = null;
let pointerDownPos = null;
let vertexMarker = null;
let axisOn = true;
let gridOn = true;
let bboxOn = true;
let vertexOn = false;
let background = 0xf0ffff;
let upAxis = 'y';
let autoGrid = true;
let gridSpanM = 10;
let gridTicM = 1;
let ticEdited = false;

// deps: getScene, getCamera, getRenderer, getControls, getContainer,
// getBox, getSelected, setSelected, getFocusObject, setFocusObject, getAppMode,
// getSelectedJoint, poseTreePick, onchangeSelected, adaptToModels, makeOrbitControls,
// closeMenus, isTransformObject
export function bindView(deps) {
    app = deps;
    document.getElementById('viewAxis').addEventListener('change', (e) => {
        axisOn = e.target.checked;
        rebuildAxes();
    });
    document.getElementById('viewGrid').addEventListener('change', (e) => {
        gridOn = e.target.checked;
        rebuildGrid();
    });
    document.getElementById('viewVertex').addEventListener('change', (e) => {
        vertexOn = e.target.checked;
        if (!vertexOn) hideVertexSnap();
        else updateVertexSnap();
    });
    document.getElementById('viewBackground').addEventListener('input', (e) => {
        background = e.target.value;
        app.getScene().background.set(e.target.value);
    });
    document.getElementById('viewUnits').addEventListener('change', (e) => {
        const previous = unitToMeters();
        setDisplayUnit(e.target.value);
        applyDisplayUnit(previous);
        syncGridFields(true);
        updateSelectionReadout();
        if (vertexOn) updateVertexSnap();
    });
    document.getElementById('viewGridAuto').addEventListener('change', (e) => {
        autoGrid = e.target.checked;
        syncGridFields(true);
        app.adaptToModels(false);
    });
    document.getElementById('gridTic').addEventListener('change', commitGridTic);
    document.getElementById('gridSize').addEventListener('change', commitGridSize);
    syncGridFields(true);
    document.querySelectorAll('input[name="workPlane"]').forEach((el) => {
        el.addEventListener('change', () => {
            if (!el.checked) return;
            setWorkPlane('xyz'.indexOf(el.value), 1);
        });
    });
    document.getElementById('menuTree').addEventListener('click', () => {
        app.closeMenus();
        if (document.getElementById('treeDialog').hidden) openTree();
        else dismissTree();
    });
    document.getElementById('treeClose').addEventListener('click', dismissTree);
    setupTreeDrag();
}

export function attachView() {
    const camera = app.getCamera();
    const renderer = app.getRenderer();
    const controls = app.getControls();
    viewHelper = new ViewHelper(camera, renderer.domElement);
    viewHelper.center = controls.target;
    viewHelper.setLabels('X', 'Y', 'Z');
    tuneGizmoSprites();
    viewOrtho.updateProjectionMatrix();
    createVertexMarker();
    const el = renderer.domElement;
    el.addEventListener('pointerdown', onPointerDownCapture, true);
    window.addEventListener('pointerup', onPointerUp);
    window.addEventListener('pointercancel', onPointerUp);
    el.addEventListener('pointermove', onViewPointerMove);
    el.addEventListener('pointerleave', onViewPointerLeave);
    window.addEventListener('resize', onWindowResize, false);
}

export function getUp() {
    return up;
}

export function bboxVisible() {
    return bboxOn;
}

export function vertexSnapEnabled() {
    return vertexOn;
}

export function isViewAnimating() {
    return !!viewAnim;
}

export function setStatus(text) {
    document.getElementById('status').textContent = text || '';
}

export function updateSelectionReadout() {
    const list = currentSelection();
    const nameEl = document.getElementById('sbName');
    const posEl = document.getElementById('sbPos');
    const sizeEl = document.getElementById('sbSize');
    if (!list.length) {
        nameEl.textContent = '—';
        posEl.textContent = '—';
        sizeEl.textContent = '—';
        return;
    }
    nameEl.textContent = list.length === 1 ? (list[0].name || '—') : (list.length + ' objects');
    _statusBox.makeEmpty();
    if (list.length === 1) {
        list[0].getWorldPosition(_statusPos);
        posEl.textContent = formatSceneVec(_statusPos);
        writeObjectBounds(list[0], _statusBox);
    } else {
        list.forEach((obj) => {
            writeObjectBounds(obj, _statusPart);
            if (!_statusPart.isEmpty()) _statusBox.union(_statusPart);
        });
        if (_statusBox.isEmpty()) posEl.textContent = '—';
        else posEl.textContent = formatSceneVec(_statusBox.getCenter(_statusPos));
    }
    if (_statusBox.isEmpty()) sizeEl.textContent = '—';
    else sizeEl.textContent = formatSceneVec(_statusBox.getSize(_statusSize));
}

export function refreshTree() {
    const body = document.getElementById('treeBody');
    if (document.getElementById('treeDialog').hidden) return;
    body.innerHTML = '';
    const selection = currentSelection();
    const roots = modelRoots();
    if (!roots.length) {
        const empty = document.createElement('div');
        empty.className = 'tree-row';
        empty.textContent = 'No objects';
        body.appendChild(empty);
        return;
    }
    selection.forEach((obj) => revealTreePath(obj));
    const marks = new Set(selection.map((obj) => obj.uuid));
    roots.forEach((obj) => body.appendChild(buildTreeNode(obj, 0, marks)));
}

export function openTreeForSelection() {
    if (!treeDismissed && app.getSelected()) openTree();
}

export function gridSizeMeters() {
    return gridSpanM;
}

export function gridTicMeters() {
    return gridTicM;
}

export function assignAutoGridSize(sizeMeters) {
    if (!autoGrid) return;
    const size = Math.min(1e7, Math.max(sizeMeters, 1e-6));
    if (!isFinite(size)) return;
    gridSpanM = size;
    if (!ticEdited) gridTicM = gridSpanM / 10;
    else if (gridTicM > gridSpanM) gridTicM = gridSpanM;
    syncGridFields(false);
}

export function rebuildGrid() {
    const scene = app.getScene();
    if (grid) {
        scene.remove(grid);
        grid.geometry.dispose();
        grid.material.dispose();
        grid = undefined;
    }
    if (!gridOn || !scene) return;
    grid = new THREE.GridHelper(gridSpanM, gridDivisions(), 0x000000, 0x000000);
    grid.material.opacity = 0.35;
    grid.material.transparent = true;
    orientGrid(grid);
    scene.add(grid);
}

export function rebuildAxes() {
    const scene = app.getScene();
    if (axesHelper) {
        scene.remove(axesHelper);
        if (axesHelper.geometry) axesHelper.geometry.dispose();
        axesHelper = undefined;
    }
    if (!axisOn || !scene) return;
    axesHelper = new THREE.AxesHelper(gridSpanM * 0.45);
    scene.add(axesHelper);
}

export function viewportSize() {
    const c = chromeSize();
    return {
        w: Math.max(1, window.innerWidth - c.side),
        h: Math.max(1, window.innerHeight - c.top - c.bottom)
    };
}

export function placeViewport() {
    const c = chromeSize();
    const container = app.getContainer();
    container.style.left = c.side + 'px';
    container.style.top = c.top + 'px';
    container.style.bottom = c.bottom + 'px';
}

export function updateVertexSnap() {
    const camera = app.getCamera();
    const renderer = app.getRenderer();
    if (!vertexOn || !pointerOverView || !vertexMarker || !camera) {
        hideVertexSnap();
        return;
    }
    const px = pointerOverView.x;
    const py = pointerOverView.y;
    const rect = renderer.domElement.getBoundingClientRect();
    if (px < rect.left || px > rect.right || py < rect.top || py > rect.bottom) {
        hideVertexSnap();
        return;
    }
    const scene = app.getScene();
    scene.updateMatrixWorld(true);
    camera.updateMatrixWorld(true);
    const limit = VERTEX_SNAP_PX * VERTEX_SNAP_PX;
    let bestD2 = limit;
    let bestDepth = Infinity;
    let found = false;
    scene.traverse(obj => {
        if (!isModelGeometry(obj)) return;
        if (!meshNearPointer(obj, px, py)) return;
        const count = obj.geometry.attributes.position.count;
        for (let i = 0; i < count; i++) {
            worldVertex(obj, i, _snapPos);
            if (!projectToClient(_snapPos, _snapClient)) continue;
            const dx = _snapClient.x - px;
            const dy = _snapClient.y - py;
            const d2 = dx * dx + dy * dy;
            if (d2 > limit) continue;
            if (!found || d2 < bestD2 - 1e-6 || (d2 <= bestD2 + 1e-6 && _snapClient.depth < bestDepth)) {
                found = true;
                bestD2 = d2;
                bestDepth = _snapClient.depth;
                _snapBest.copy(_snapPos);
            }
        }
    });
    if (!found) {
        hideVertexSnap();
        return;
    }
    vertexMarker.position.copy(_snapBest);
    vertexMarker.visible = true;
    const label = document.getElementById('vertexLabel');
    label.hidden = false;
    label.textContent = formatSceneVec(_snapBest);
    if (!projectToClient(_snapBest, _snapClient)) {
        label.hidden = true;
        return;
    }
    const width = label.offsetWidth || 160;
    const height = label.offsetHeight || 18;
    let left = _snapClient.x + 12;
    let top = _snapClient.y - height - 8;
    if (top < rect.top) top = _snapClient.y + 14;
    if (left + width > rect.right - 4) left = _snapClient.x - width - 12;
    if (left < rect.left) left = rect.left + 4;
    label.style.left = left + 'px';
    label.style.top = top + 'px';
}

export function trackVertexSnap() {
    if (app.getAppMode() === 'sketch') {
        hideVertexSnap();
        return;
    }
    if (vertexOn && pointerOverView && cameraMoved()) updateVertexSnap();
}

export function pointerInViewGizmo(event) {
    return inViewGizmo(event);
}

export function shouldIgnoreClick(event) {
    if (inViewGizmo(event)) return true;
    if (!pointerDownPos) return false;
    const dx = event.clientX - pointerDownPos.x;
    const dy = event.clientY - pointerDownPos.y;
    return dx * dx + dy * dy > 9;
}

export function stepView(dt) {
    const camera = app.getCamera();
    viewAnim.t += dt / 0.45;
    const k = Math.min(viewAnim.t, 1);
    const s = k * k * (3 - 2 * k);
    _spin.setFromAxisAngle(viewAnim.spinAxis, viewAnim.angle * s);
    _viewOffset.copy(viewAnim.startDir).applyQuaternion(_spin).multiplyScalar(viewAnim.radius);
    camera.position.copy(viewAnim.focus).add(_viewOffset);
    camera.up.copy(viewAnim.screenUp);
    camera.lookAt(viewAnim.focus);
    camera.up.copy(viewAnim.planeUp);
    if (k >= 1) {
        const focus = viewAnim.focus;
        viewAnim = null;
        app.makeOrbitControls(focus);
    }
}

export function syncViewHelperCenter(target) {
    if (viewHelper) viewHelper.center = target;
}

export function renderViewHelper() {
    if (!viewHelper) return;
    const renderer = app.getRenderer();
    const camera = app.getCamera();
    const pr = renderer.getPixelRatio();
    viewHelper.quaternion.copy(camera.quaternion).invert();
    viewHelper.updateMatrixWorld(true);
    orderGizmoSprites();
    const x = (renderer.domElement.offsetWidth - GIZMO_CSS) * pr;
    renderer.clearDepth();
    renderer.getViewport(_gizmoViewport);
    renderer.setViewport(x, 0, GIZMO_CSS * pr, GIZMO_CSS * pr);
    renderer.autoClear = false;
    renderer.render(viewHelper, viewOrtho);
    renderer.setViewport(_gizmoViewport.x, _gizmoViewport.y, _gizmoViewport.z, _gizmoViewport.w);
    renderer.autoClear = true;
}

function chromeSize() {
    const s = getComputedStyle(document.documentElement);
    return {
        top: parseFloat(s.getPropertyValue('--bar-h')) || 32,
        side: parseFloat(s.getPropertyValue('--side-w')) || 250,
        bottom: parseFloat(s.getPropertyValue('--status-h')) || 28
    };
}

function openTree() {
    treeDismissed = false;
    document.getElementById('treeDialog').hidden = false;
    refreshTree();
}

function dismissTree() {
    treeDismissed = true;
    document.getElementById('treeDialog').hidden = true;
}

function setupTreeDrag() {
    const head = document.getElementById('treeHead');
    const dlg = document.getElementById('treeDialog');
    let drag = null;
    head.addEventListener('pointerdown', (e) => {
        if (e.target.closest('button')) return;
        const rect = dlg.getBoundingClientRect();
        drag = { dx: e.clientX - rect.left, dy: e.clientY - rect.top };
        head.setPointerCapture(e.pointerId);
    });
    head.addEventListener('pointermove', (e) => {
        if (!drag) return;
        dlg.style.left = (e.clientX - drag.dx) + 'px';
        dlg.style.top = (e.clientY - drag.dy) + 'px';
        dlg.style.right = 'auto';
    });
    head.addEventListener('pointerup', () => { drag = null; });
}

function highlightUuid() {
    const joint = app.getSelectedJoint();
    if (app.getAppMode() === 'pose' && joint) return joint.uuid;
    const focusObject = app.getFocusObject();
    if (focusObject) return focusObject.uuid;
    const selected = app.getSelected();
    if (selected) return selected.uuid;
    return null;
}

function isTreeHidden(obj) {
    if (!obj) return true;
    if (obj.name === 'joint-marker' || obj.name === 'HierarchyHelper' || obj.name === 'vertex-snap') return true;
    if (obj.name === 'Vertex') return true;
    const data = obj.userData;
    if (data && data.outlineProxy) return true;
    if (data && data.sketch && data.type === 'point' && data.freeStanding === false) return true;
    return false;
}

function treeChildren(obj) {
    const kids = [];
    obj.children.forEach((child) => {
        if (!isTreeHidden(child)) kids.push(child);
    });
    return kids;
}

function revealTreePath(mark) {
    let node = mark && mark.parent;
    while (node) {
        if (node.uuid !== collapseHold) collapsedNodes.delete(node.uuid);
        node = node.parent;
    }
}

function currentSelection() {
    const list = app.getSelection ? app.getSelection() : null;
    if (list && list.length) return list.filter(Boolean);
    const selected = app.getSelected();
    return selected ? [selected] : [];
}

function modelRoots() {
    const scene = app.getScene();
    const roots = [];
    const take = (obj) => {
        if (obj && obj.userData && obj.userData.isModel) roots.push(obj);
    };
    if (scene) scene.children.forEach(take);
    if (app.getSelectionPivot) {
        const pivot = app.getSelectionPivot();
        if (pivot) pivot.children.forEach(take);
    }
    return roots;
}

function buildTreeNode(obj, depth, marks) {
    const wrap = document.createElement('div');
    const kids = treeChildren(obj);
    const collapsed = kids.length > 0 && collapsedNodes.has(obj.uuid);
    const row = document.createElement('div');
    row.className = 'tree-row' + (marks.has(obj.uuid) ? ' selected' : '');
    row.style.paddingLeft = (6 + depth * 14) + 'px';
    const twist = document.createElement('span');
    twist.className = 'tree-twist';
    twist.textContent = kids.length ? (collapsed ? '\u25b8' : '\u25be') : '';
    const label = document.createElement('span');
    label.className = 'tree-label';
    label.textContent = (obj.name || '*no-name*') + ' [' + obj.type + ']';
    row.appendChild(twist);
    row.appendChild(label);
    row.addEventListener('click', (e) => {
        if (kids.length && !e.shiftKey) {
            if (collapsedNodes.has(obj.uuid)) collapsedNodes.delete(obj.uuid);
            else {
                collapsedNodes.add(obj.uuid);
                collapseHold = obj.uuid;
            }
        }
        onTreePick(obj, e.shiftKey);
        refreshTree();
        collapseHold = null;
    });
    wrap.appendChild(row);
    if (!collapsed) kids.forEach((child) => wrap.appendChild(buildTreeNode(child, depth + 1, marks)));
    return wrap;
}

function onTreePick(obj, shift) {
    const model = (obj.userData && obj.userData.isModel) ? obj : modelRootOf(obj);
    if (app.getAppMode() === 'pose' && model && app.poseTreePick(obj, model)) return;
    if (!app.setSelection) return;
    const cur = currentSelection();
    let next;
    if (shift) {
        const has = cur.some((item) => item.uuid === obj.uuid);
        next = has ? cur.filter((item) => item.uuid !== obj.uuid) : cur.concat([obj]);
    } else {
        next = [obj];
    }
    app.setSelection(next);
    if (model) syncModelSelection(model.name);
}

function orientGrid(helper) {
    helper.rotation.set(0, 0, 0);
    if (up[2]) helper.rotation.x = Math.PI * 0.5;
    if (up[0]) helper.rotation.z = Math.PI * 0.5;
}

function createVertexMarker() {
    const renderer = app.getRenderer();
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute([0, 0, 0], 3));
    const mat = new THREE.PointsMaterial({
        color: 0xe23b1a,
        size: 8 * (renderer ? renderer.getPixelRatio() : 1),
        sizeAttenuation: false,
        depthTest: false,
        depthWrite: false
    });
    vertexMarker = new THREE.Points(geo, mat);
    vertexMarker.name = 'vertex-snap';
    vertexMarker.renderOrder = 999;
    vertexMarker.frustumCulled = false;
    vertexMarker.visible = false;
    app.getScene().add(vertexMarker);
}

function hideVertexSnap() {
    if (vertexMarker) vertexMarker.visible = false;
    document.getElementById('vertexLabel').hidden = true;
}

function onViewPointerMove(event) {
    pointerOverView = { x: event.clientX, y: event.clientY };
    if (vertexOn && app.getAppMode() !== 'sketch') updateVertexSnap();
}

function onViewPointerLeave() {
    pointerOverView = null;
    hideVertexSnap();
}

function cameraMoved() {
    const camera = app.getCamera();
    const moved = !camera.position.equals(_lastCam) || camera.quaternion.dot(_lastQuat) < 1 - 1e-10;
    _lastCam.copy(camera.position);
    _lastQuat.copy(camera.quaternion);
    return moved;
}

function projectToClient(world, out) {
    const camera = app.getCamera();
    const renderer = app.getRenderer();
    _snapView.copy(world).applyMatrix4(camera.matrixWorldInverse);
    if (_snapView.z >= 0) return false;
    _snapNdc.copy(world).project(camera);
    const rect = renderer.domElement.getBoundingClientRect();
    out.x = (_snapNdc.x * 0.5 + 0.5) * rect.width + rect.left;
    out.y = (-_snapNdc.y * 0.5 + 0.5) * rect.height + rect.top;
    out.depth = -_snapView.z;
    return true;
}

function worldVertex(obj, index, target) {
    if (obj.isMesh && typeof obj.getVertexPosition === 'function') obj.getVertexPosition(index, target);
    else target.fromBufferAttribute(obj.geometry.attributes.position, index);
    return target.applyMatrix4(obj.matrixWorld);
}

function isShown(obj) {
    let p = obj;
    while (p) {
        if (!p.visible) return false;
        p = p.parent;
    }
    return true;
}

function isModelGeometry(obj) {
    if (!(obj.isMesh || obj.isLine || obj.isPoints)) return false;
    if (obj.userData && obj.userData.sketch) return false;
    if (!obj.geometry || !obj.geometry.attributes || !obj.geometry.attributes.position) return false;
    if (obj.name === 'joint-marker' || obj.name === 'vertex-snap') return false;
    if (!isShown(obj) || app.isTransformObject(obj)) return false;
    return !!modelRootOf(obj);
}

function meshNearPointer(obj, px, py) {
    const camera = app.getCamera();
    const renderer = app.getRenderer();
    if (obj.isSkinnedMesh) return true;
    const geom = obj.geometry;
    const morphs = obj.morphTargetInfluences;
    if (morphs && morphs.some(w => w)) return true;
    if (!geom.boundingSphere) geom.computeBoundingSphere();
    if (!geom.boundingSphere) return true;
    _snapSphere.copy(geom.boundingSphere).applyMatrix4(obj.matrixWorld);
    const radius = _snapSphere.radius;
    const centerZ = _snapView.copy(_snapSphere.center).applyMatrix4(camera.matrixWorldInverse).z;
    if (centerZ > radius) return false;
    if (!projectToClient(_snapSphere.center, _snapClient)) return centerZ <= radius;
    const camDist = camera.position.distanceTo(_snapSphere.center);
    const dist = Math.max(camDist - radius, camera.near);
    const vFov = camera.fov * Math.PI / 180;
    const screenR = (radius / (Math.tan(vFov * 0.5) * dist)) * (renderer.domElement.clientHeight * 0.5) * 1.25;
    const dx = _snapClient.x - px;
    const dy = _snapClient.y - py;
    const reach = screenR + VERTEX_SNAP_PX;
    return dx * dx + dy * dy <= reach * reach;
}

function lengthStep() {
    const steps = { m: '0.001', mm: '0.5', cm: '0.1', ft: '0.01', in: '0.01' };
    return steps[getDisplayUnit()] || '0.001';
}

function formatLength(meters) {
    if (!isFinite(meters)) return '';
    const n = meters / unitToMeters();
    if (!isFinite(n)) return '';
    return String(Number(n.toPrecision(6)));
}

function parseLength(text) {
    const n = parseFloat(text);
    if (!isFinite(n) || n <= 0) return null;
    return n * unitToMeters();
}

function gridDivisions() {
    const tic = Math.min(Math.max(gridTicM, 1e-9), gridSpanM);
    return Math.max(1, Math.min(2000, Math.round(gridSpanM / tic)));
}

function syncGridFields(force) {
    const unit = getDisplayUnit();
    ['gridTicUnit', 'gridSizeUnit'].forEach((id) => {
        const el = document.getElementById(id);
        if (el) el.textContent = unit;
    });
    const step = lengthStep();
    const autoEl = document.getElementById('viewGridAuto');
    const ticEl = document.getElementById('gridTic');
    const sizeEl = document.getElementById('gridSize');
    if (autoEl) autoEl.checked = autoGrid;
    if (ticEl) {
        ticEl.step = step;
        if (force || document.activeElement !== ticEl) ticEl.value = formatLength(gridTicM);
    }
    if (sizeEl) {
        sizeEl.step = step;
        sizeEl.disabled = autoGrid;
        if (force || document.activeElement !== sizeEl) sizeEl.value = formatLength(gridSpanM);
    }
}

function commitGridTic() {
    const el = document.getElementById('gridTic');
    const meters = parseLength(el.value);
    if (meters == null) {
        syncGridFields(true);
        return;
    }
    ticEdited = true;
    gridTicM = Math.min(Math.max(meters, 1e-9), gridSpanM);
    syncGridFields(true);
    app.adaptToModels(false);
}

function commitGridSize() {
    if (autoGrid) return;
    const el = document.getElementById('gridSize');
    const meters = parseLength(el.value);
    if (meters == null) {
        syncGridFields(true);
        return;
    }
    gridSpanM = Math.min(1e7, Math.max(meters, 1e-6));
    if (gridTicM > gridSpanM) gridTicM = gridSpanM;
    syncGridFields(true);
    app.adaptToModels(false);
}

function tuneGizmoSprites() {
    viewHelper.children.forEach((child) => {
        const type = child.userData && child.userData.type;
        if (!type || !VIEW_AXIS[type]) return;
        child.material.depthTest = false;
        child.material.depthWrite = false;
        child.material.transparent = true;
        if (String(type).startsWith('neg')) child.material.opacity = 0.8;
    });
}

function orderGizmoSprites() {
    viewHelper.children.forEach((child) => {
        const type = child.userData && child.userData.type;
        if (!type || !VIEW_AXIS[type]) return;
        child.renderOrder = Math.round(1000 + child.getWorldPosition(_gizmoHit).z * 100);
    });
}

function onPointerDownCapture(event) {
    pointerDownPos = { x: event.clientX, y: event.clientY };
    if (event.button !== 0 || !inViewGizmo(event)) return;
    gizmoPointer = true;
    event.preventDefault();
    event.stopPropagation();
    const controls = app.getControls();
    if (controls) controls.enabled = false;
}

function onPointerUp(event) {
    if (!gizmoPointer) return;
    gizmoPointer = false;
    const type = pickViewAxis(event);
    if (type && VIEW_AXIS[type]) {
        let axis = VIEW_AXIS[type][0];
        let sign = VIEW_AXIS[type][1];
        // Head-on, the far cap sits behind the near one, so a click on the facing cap flips the view.
        if (viewingSign(axis) === sign) sign = -sign;
        setWorkPlane(axis, sign);
    } else {
        const controls = app.getControls();
        if (controls && !viewAnim) controls.enabled = true;
    }
}

function inViewGizmo(event) {
    const renderer = app.getRenderer();
    if (!renderer) return false;
    const rect = renderer.domElement.getBoundingClientRect();
    return event.clientX >= rect.right - GIZMO_CSS && event.clientY >= rect.bottom - GIZMO_CSS;
}

function pickViewAxis(event) {
    if (!viewHelper || !inViewGizmo(event)) return null;
    const renderer = app.getRenderer();
    const camera = app.getCamera();
    const rect = renderer.domElement.getBoundingClientRect();
    const offsetX = rect.right - GIZMO_CSS;
    const offsetY = rect.bottom - GIZMO_CSS;
    const x = ((event.clientX - offsetX) / GIZMO_CSS) * 2 - 1;
    const y = -((event.clientY - offsetY) / GIZMO_CSS) * 2 + 1;
    viewHelper.quaternion.copy(camera.quaternion).invert();
    viewHelper.updateMatrixWorld(true);
    viewOrtho.updateMatrixWorld(true);
    const caps = [];
    for (let i = 0; i < viewHelper.children.length; i++) {
        const child = viewHelper.children[i];
        const type = child.userData && child.userData.type;
        if (!type || !VIEW_AXIS[type]) continue;
        child.getWorldPosition(_gizmoHit);
        _gizmoHit.project(viewOrtho);
        caps.push({
            type: type,
            axis: VIEW_AXIS[type][0],
            sign: VIEW_AXIS[type][1],
            x: _gizmoHit.x,
            y: _gizmoHit.y,
            z: _gizmoHit.z
        });
    }
    let best = null;
    let bestDist = Infinity;
    let bestZ = Infinity;
    for (let i = 0; i < caps.length; i++) {
        const cap = caps[i];
        const dist = Math.hypot(cap.x - x, cap.y - y);
        if (dist > GIZMO_PICK_NDC) continue;
        if (dist < bestDist - 0.03 || (Math.abs(dist - bestDist) <= 0.03 && cap.z < bestZ)) {
            bestDist = dist;
            bestZ = cap.z;
            best = cap.type;
        }
    }
    if (best) return best;
    // A click on the arm misses the round caps. Use the nearest axis line, and keep its facing end.
    let shaftDist = Infinity;
    let shaftZ = Infinity;
    let shaftType = null;
    for (let axis = 0; axis < 3; axis++) {
        const pos = caps.find((cap) => cap.axis === axis && cap.sign > 0);
        const neg = caps.find((cap) => cap.axis === axis && cap.sign < 0);
        if (!pos || !neg) continue;
        const hit = distanceToSegment(x, y, pos.x, pos.y, neg.x, neg.y);
        if (hit > GIZMO_SHAFT_NDC) continue;
        const facing = pos.z <= neg.z ? pos : neg;
        if (hit < shaftDist - 0.02 || (Math.abs(hit - shaftDist) <= 0.02 && facing.z < shaftZ)) {
            shaftDist = hit;
            shaftZ = facing.z;
            shaftType = facing.type;
        }
    }
    return shaftType;
}

function distanceToSegment(px, py, ax, ay, bx, by) {
    const abx = bx - ax;
    const aby = by - ay;
    const len2 = abx * abx + aby * aby;
    let t = len2 < 1e-8 ? 0 : ((px - ax) * abx + (py - ay) * aby) / len2;
    t = Math.max(0, Math.min(1, t));
    return Math.hypot(px - (ax + abx * t), py - (ay + aby * t));
}

function viewingSign(axis) {
    const camera = app.getCamera();
    const controls = app.getControls();
    const focus = controls ? controls.target : _origin;
    _viewOffset.copy(camera.position).sub(focus);
    if (_viewOffset.lengthSq() < 1e-10) return 0;
    _viewOffset.normalize();
    const along = _viewOffset.getComponent(axis);
    if (along > 0.985) return 1;
    if (along < -0.985) return -1;
    return 0;
}

function planDirection(axis, sign, target) {
    const phi = 0.02;
    target.set(0, 0, 0);
    target.setComponent(axis, sign * Math.cos(phi));
    if (axis === 2) target.y += Math.sin(phi);
    else target.z += Math.sin(phi);
    return target.normalize();
}

export function frameWorkPlane() {
    setWorkPlane('xyz'.indexOf(upAxis), 1);
}

function setWorkPlane(axis, sign) {
    up = [0, 0, 0];
    up[axis] = 1;
    upAxis = 'xyz'[axis];
    const camera = app.getCamera();
    camera.up.set(up[0], up[1], up[2]);
    const radio = document.querySelector('input[name="workPlane"][value="' + upAxis + '"]');
    if (radio) radio.checked = true;
    const controls = app.getControls();
    const focus = controls ? controls.target.clone() : new THREE.Vector3();
    const radius = Math.max(camera.position.distanceTo(focus), 0.5);
    const startDir = camera.position.clone().sub(focus);
    if (startDir.lengthSq() < 1e-10) startDir.set(1, 1, 1);
    startDir.normalize();
    const endDir = planDirection(axis, sign, new THREE.Vector3());
    const spinAxis = new THREE.Vector3().crossVectors(startDir, endDir);
    const dot = THREE.MathUtils.clamp(startDir.dot(endDir), -1, 1);
    let angle = Math.acos(dot);
    if (spinAxis.lengthSq() < 1e-10) {
        spinAxis.set(0, 1, 0);
        if (Math.abs(startDir.dot(spinAxis)) > 0.9) spinAxis.set(1, 0, 0);
        spinAxis.normalize();
        angle = dot < 0 ? Math.PI : 0;
    } else {
        spinAxis.normalize();
    }
    const screenUp = spinAxis.clone();
    viewAnim = {
        focus: focus,
        radius: radius,
        startDir: startDir,
        spinAxis: spinAxis,
        angle: angle,
        screenUp: screenUp,
        planeUp: camera.up.clone(),
        t: 0
    };
    if (controls) controls.enabled = false;
    app.adaptToModels(false);
    if (app.onWorkPlaneChanged) app.onWorkPlaneChanged();
}

function onWindowResize() {
    const size = viewportSize();
    const camera = app.getCamera();
    const renderer = app.getRenderer();
    camera.aspect = size.w / size.h;
    camera.updateProjectionMatrix();
    renderer.setSize(size.w, size.h);
    placeViewport();
    if (app.onViewportResize) app.onViewportResize();
}
