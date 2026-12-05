import * as THREE from 'three';
import { ViewHelper } from 'three/addons/helpers/ViewHelper.js';
import { modelRootOf, showBox, syncModelSelection } from './common.js';

const VERTEX_SNAP_PX = 10;
const _statusPos = new THREE.Vector3();
const _statusSize = new THREE.Vector3();
const _statusBox = new THREE.Box3();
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
const viewRay = new THREE.Raycaster();
const viewMouse = new THREE.Vector2();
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
let pointerOverView = null;
let pointerDownPos = null;
let vertexMarker = null;
let axisOn = true;
let gridOn = true;
let bboxOn = true;
let vertexOn = false;
let background = 0xf0ffff;
let upAxis = 'y';

// deps: getScene, getCamera, getRenderer, getControls, getContainer, getGridSize,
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
    document.getElementById('viewBbox').addEventListener('change', (e) => {
        bboxOn = e.target.checked;
        const box = app.getBox();
        if (box) box.visible = bboxOn;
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
    createVertexMarker();
    const el = renderer.domElement;
    el.addEventListener('pointerdown', onPointerDownCapture, true);
    el.addEventListener('pointerup', onPointerUp);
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
    const selected = app.getSelected();
    const nameEl = document.getElementById('sbName');
    const posEl = document.getElementById('sbPos');
    const sizeEl = document.getElementById('sbSize');
    if (!selected) {
        nameEl.textContent = '—';
        posEl.textContent = '—';
        sizeEl.textContent = '—';
        return;
    }
    nameEl.textContent = selected.name || '—';
    selected.getWorldPosition(_statusPos);
    posEl.textContent = fmtVec(_statusPos);
    _statusBox.makeEmpty();
    _statusBox.setFromObject(selected);
    if (_statusBox.isEmpty()) sizeEl.textContent = '—';
    else sizeEl.textContent = fmtVec(_statusBox.getSize(_statusSize));
}

export function refreshTree() {
    const body = document.getElementById('treeBody');
    if (document.getElementById('treeDialog').hidden) return;
    body.innerHTML = '';
    const selected = app.getSelected();
    if (!selected) {
        const empty = document.createElement('div');
        empty.className = 'tree-row';
        empty.textContent = 'No model selected';
        body.appendChild(empty);
        return;
    }
    const mark = highlightUuid();
    body.appendChild(buildTreeNode(selected, 0, mark));
}

export function openTreeForSelection() {
    if (!treeDismissed && app.getSelected()) openTree();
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
    const divisions = 10;
    grid = new THREE.GridHelper(app.getGridSize(), divisions, 0x000000, 0x000000);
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
    axesHelper = new THREE.AxesHelper(app.getGridSize() * 0.45);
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
    label.textContent = fmtVec(_snapBest);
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
    if (vertexOn && pointerOverView && cameraMoved()) updateVertexSnap();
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
    camera.position.lerpVectors(viewAnim.start, viewAnim.end, s);
    camera.up.copy(viewAnim.up);
    camera.lookAt(viewAnim.focus);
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
    renderer.autoClear = false;
    viewHelper.render(renderer);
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

function fmt3(n) {
    if (!Number.isFinite(n)) return '—';
    if (Math.abs(n) < 5e-4) n = 0;
    const a = Math.abs(n);
    if (a !== 0 && (a < 1e-3 || a >= 1e5)) return n.toExponential(2);
    return n.toFixed(3);
}

function fmtVec(v) {
    return 'X ' + fmt3(v.x) + '   Y ' + fmt3(v.y) + '   Z ' + fmt3(v.z);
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

function buildTreeNode(obj, depth, mark) {
    const wrap = document.createElement('div');
    const row = document.createElement('div');
    row.className = 'tree-row' + (obj.uuid === mark ? ' selected' : '');
    row.style.paddingLeft = (8 + depth * 14) + 'px';
    row.textContent = (obj.name || '*no-name*') + ' [' + obj.type + ']';
    row.addEventListener('click', () => onTreePick(obj));
    wrap.appendChild(row);
    obj.children.forEach((child) => {
        if (child.name === 'joint-marker' || child.name === 'HierarchyHelper') return;
        wrap.appendChild(buildTreeNode(child, depth + 1, mark));
    });
    return wrap;
}

function onTreePick(obj) {
    const model = (obj.userData && obj.userData.isModel) ? obj : modelRootOf(obj);
    if (!model) return;
    if (model !== app.getSelected()) {
        app.setSelected(model);
        syncModelSelection(model.name);
        app.onchangeSelected();
    }
    if (app.getAppMode() === 'pose' && app.poseTreePick(obj, model)) return;
    app.setFocusObject(obj);
    showBox(obj, 0xff0000);
    setStatus((obj.name || '*no-name*') + ' [' + obj.type + ']');
    refreshTree();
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
    if (vertexOn) updateVertexSnap();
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

function onPointerDownCapture(event) {
    pointerDownPos = { x: event.clientX, y: event.clientY };
    if (inViewGizmo(event)) {
        gizmoPointer = true;
        const controls = app.getControls();
        if (controls) controls.enabled = false;
    }
}

function onPointerUp(event) {
    if (!gizmoPointer) return;
    gizmoPointer = false;
    const type = pickViewAxis(event);
    if (type && VIEW_AXIS[type]) {
        const pair = VIEW_AXIS[type];
        setWorkPlane(pair[0], pair[1]);
    } else {
        const controls = app.getControls();
        if (controls && !viewAnim) controls.enabled = true;
    }
}

function inViewGizmo(event) {
    const renderer = app.getRenderer();
    if (!renderer) return false;
    const rect = renderer.domElement.getBoundingClientRect();
    return event.clientX >= rect.right - 128 && event.clientY >= rect.bottom - 128;
}

function pickViewAxis(event) {
    if (!viewHelper || !inViewGizmo(event)) return null;
    const renderer = app.getRenderer();
    const camera = app.getCamera();
    const rect = renderer.domElement.getBoundingClientRect();
    const dim = 128;
    const offsetX = rect.right - dim;
    const offsetY = rect.bottom - dim;
    viewMouse.x = ((event.clientX - offsetX) / dim) * 2 - 1;
    viewMouse.y = -((event.clientY - offsetY) / dim) * 2 + 1;
    viewHelper.quaternion.copy(camera.quaternion).invert();
    viewHelper.updateMatrixWorld(true);
    viewRay.setFromCamera(viewMouse, viewOrtho);
    const hits = viewRay.intersectObjects(viewHelper.children, false);
    if (!hits.length) return null;
    return hits[0].object.userData.type || null;
}

function planViewPosition(focus, axis, sign, radius) {
    const phi = 0.02;
    const dir = new THREE.Vector3();
    dir.setComponent(axis, sign);
    const side = new THREE.Vector3();
    if (axis === 2) side.set(0, 1, 0);
    else side.set(0, 0, 1);
    return focus.clone()
        .addScaledVector(dir, radius * Math.cos(phi))
        .addScaledVector(side, radius * Math.sin(phi));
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
    viewAnim = {
        start: camera.position.clone(),
        end: planViewPosition(focus, axis, sign, radius),
        focus: focus,
        up: camera.up.clone(),
        t: 0
    };
    if (controls) controls.enabled = false;
    app.adaptToModels(false);
}

function onWindowResize() {
    const size = viewportSize();
    const camera = app.getCamera();
    const renderer = app.getRenderer();
    camera.aspect = size.w / size.h;
    camera.updateProjectionMatrix();
    renderer.setSize(size.w, size.h);
    placeViewport();
}
