import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import {
    ADDITION,
    SUBTRACTION,
    REVERSE_SUBTRACTION,
    INTERSECTION,
    DIFFERENCE,
    HOLLOW_SUBTRACTION,
    HOLLOW_INTERSECTION,
    Brush,
    Evaluator
} from 'three-bvh-csg';
import { modelRootOf } from './common.js?v=10';

const OPERATIONS = [
    { id: 'ADDITION', label: 'Addition', name: 'Union', code: ADDITION },
    { id: 'SUBTRACTION', label: 'Subtraction', name: 'Subtraction', code: SUBTRACTION },
    { id: 'REVERSE_SUBTRACTION', label: 'Reverse subtraction', name: 'Reverse', code: REVERSE_SUBTRACTION },
    { id: 'INTERSECTION', label: 'Intersection', name: 'Intersection', code: INTERSECTION },
    { id: 'DIFFERENCE', label: 'Difference', name: 'Difference', code: DIFFERENCE },
    { id: 'HOLLOW_SUBTRACTION', label: 'Hollow subtraction', name: 'Hollow', code: HOLLOW_SUBTRACTION },
    { id: 'HOLLOW_INTERSECTION', label: 'Hollow intersection', name: 'Hollow', code: HOLLOW_INTERSECTION }
];

let app;
let ray = null;
let previewMesh = null;
let readyMesh = null;
const evaluator = new Evaluator();
evaluator.attributes = ['position', 'normal'];
evaluator.useGroups = false;

const _bake = new THREE.Vector3();
const _volA = new THREE.Vector3();
const _volB = new THREE.Vector3();
const _volC = new THREE.Vector3();
const _volBox = new THREE.Box3();
const _volSize = new THREE.Vector3();

// deps: getScene, getCamera, getRenderer, getSelection, setSelection, addModel,
// setStatus, detachGizmo, pointerInViewGizmo, closeLathe, closeSweep, closeLoft,
// closeFill, cancelExtrude
export function bindCsg(deps) {
    app = deps;
    const select = document.getElementById('csgOp');
    OPERATIONS.forEach((op) => {
        const option = document.createElement('option');
        option.value = op.id;
        option.textContent = op.label;
        select.appendChild(option);
    });
    select.value = 'SUBTRACTION';
    select.addEventListener('change', refreshCsg);
    document.getElementById('toolCsg').addEventListener('click', onCsgClick);
    document.getElementById('csgCancel').addEventListener('click', () => closeCsg());
    document.getElementById('csgClear').addEventListener('click', () => {
        if (app.setSelection) app.setSelection([]);
        else refreshCsg();
    });
    document.getElementById('csgCreate').addEventListener('click', commitCsg);
    document.getElementById('csgBase').addEventListener('click', (event) => removeRow(event));
    document.getElementById('csgList').addEventListener('click', (event) => removeRow(event));
}

export function csgOpen() {
    const dialog = document.getElementById('csgDialog');
    return !!(dialog && !dialog.hidden);
}

export function closeCsg(silent) {
    const was = csgOpen();
    disposeReady();
    const dialog = document.getElementById('csgDialog');
    if (dialog) dialog.hidden = true;
    const btn = document.getElementById('toolCsg');
    if (btn) btn.classList.remove('active');
    const list = document.getElementById('csgList');
    if (list) list.textContent = '';
    const base = document.getElementById('csgBase');
    if (base) base.textContent = '';
    if (was && !silent && app && app.setStatus) app.setStatus('Boolean canceled.');
}

export function csgClick(event) {
    if (!csgOpen()) return false;
    const canvas = app.getRenderer().domElement;
    if (event.target !== canvas) return false;
    if (app.pointerInViewGizmo && app.pointerInViewGizmo(event)) return false;
    const hit = csgRaycast(event);
    if (!hit) {
        if (!event.shiftKey && app.setSelection) app.setSelection([]);
        return true;
    }
    const model = modelRootOf(hit) || hit;
    const cur = app.getSelection ? app.getSelection().filter(Boolean) : [];
    let next;
    if (event.shiftKey) {
        const has = cur.some((obj) => obj === model);
        next = has ? cur.filter((obj) => obj !== model) : cur.concat([model]);
    } else {
        next = [model];
    }
    if (app.setSelection) app.setSelection(next);
    else refreshCsg();
    return true;
}

function csgRaycast(event) {
    const renderer = app.getRenderer();
    const camera = app.getCamera();
    const rect = renderer.domElement.getBoundingClientRect();
    if (!ray) ray = new THREE.Raycaster();
    ray.setFromCamera(new THREE.Vector2(
        ((event.clientX - rect.left) / rect.width) * 2 - 1,
        -((event.clientY - rect.top) / rect.height) * 2 + 1
    ), camera);
    const objects = [];
    app.getScene().traverse((obj) => {
        if (!obj.isMesh || obj.isLine2 || obj.isLineSegments2) return;
        if (isTransformControl(obj)) return;
        const data = obj.userData || {};
        if (data.csgPreview || data.outlineProxy || data.extrudePreview || data.lathePreview || data.sweepPreview || data.loftPreview || data.fillPreview) return;
        if (obj.name === 'joint-marker') return;
        objects.push(obj);
    });
    const hits = ray.intersectObjects(objects, false);
    return hits.length ? hits[0].object : null;
}

function isTransformControl(obj) {
    let node = obj;
    while (node) {
        if (node.isTransformControlsRoot || node.isTransformControlsPlane || node.isTransformControlsGizmo) return true;
        node = node.parent;
    }
    return false;
}

export function csgNoteSelection() {
    if (!csgOpen()) return;
    refreshCsg();
}

function onCsgClick() {
    const tools = document.getElementById('objectTools');
    if (!tools || tools.hidden) return;
    if (csgOpen()) {
        closeCsg();
        return;
    }
    if (app.cancelExtrude) app.cancelExtrude(true);
    if (app.closeLathe) app.closeLathe(true);
    if (app.closeSweep) app.closeSweep(true);
    if (app.closeLoft) app.closeLoft(true);
    if (app.closeFill) app.closeFill(true);
    if (app.detachGizmo) app.detachGizmo();
    document.getElementById('csgDialog').hidden = false;
    document.getElementById('toolCsg').classList.add('active');
    refreshCsg();
}

function removeRow(event) {
    const row = event.target.closest('button[data-uuid]');
    if (!row || !csgOpen() || !app.setSelection) return;
    const cur = app.getSelection ? app.getSelection().filter(Boolean) : [];
    app.setSelection(cur.filter((obj) => obj.uuid !== row.dataset.uuid));
}

function chosenOp() {
    const id = document.getElementById('csgOp').value;
    return OPERATIONS.find((op) => op.id === id) || OPERATIONS[1];
}

function refreshCsg() {
    if (!csgOpen()) return;
    disposeReady();
    const picked = solidsFromSelection();
    const hint = document.getElementById('csgHint');
    const create = document.getElementById('csgCreate');
    const op = chosenOp();
    paintRows(picked.base, picked.tools);
    let ready = false;
    if (!picked.base) {
        if (hint) hint.textContent = picked.nonSolid
            ? 'Pick meshes with volume. Planes and open surfaces are not solids.'
            : 'Pick a mesh with volume, then one or more others. Shift-click adds meshes.';
    } else if (!picked.tools.length) {
        if (hint) hint.textContent = picked.skipped
            ? 'Planes and open surfaces were left out. Pick meshes with volume to combine with the base.'
            : 'Pick one or more meshes with volume to combine with the base.';
    } else {
        const built = combineSolids(picked.base, picked.tools, op);
        if (built.mesh) {
            readyMesh = built.mesh;
            showPreview(built.mesh);
            ready = true;
            if (hint) hint.textContent = picked.skipped
                ? op.label + ' runs on the meshes with volume, in list order.'
                : op.label + ' runs on the base with each mesh, in list order.';
        } else if (hint) {
            hint.textContent = built.error || 'Those solids could not be combined.';
        }
    }
    if (create) create.disabled = !ready;
}

function paintRows(base, tools) {
    const baseEl = document.getElementById('csgBase');
    const list = document.getElementById('csgList');
    if (baseEl) {
        baseEl.textContent = '';
        if (base) baseEl.appendChild(rowButton(base, 'Base'));
    }
    if (!list) return;
    list.textContent = '';
    tools.forEach((obj) => list.appendChild(rowButton(obj, 'Solid')));
}

function rowButton(obj, role) {
    const row = document.createElement('button');
    row.type = 'button';
    row.dataset.uuid = obj.uuid;
    row.textContent = role + '  ' + (obj.name || 'Solid');
    return row;
}

function commitCsg() {
    const mesh = readyMesh;
    if (!mesh) return;
    const name = chosenOp().name;
    readyMesh = null;
    clearPreview();
    closeCsg(true);
    app.addModel(mesh, name);
    if (app.setStatus) app.setStatus(mesh.name);
}

function solidsFromSelection() {
    const list = rootsOf(app.getSelection ? app.getSelection().filter(Boolean) : []);
    const solids = [];
    let nonSolid = false;
    list.forEach((obj) => {
        if (hasVolume(obj)) solids.push(obj);
        else nonSolid = true;
    });
    return {
        base: solids[0] || null,
        tools: solids.slice(1),
        nonSolid: nonSolid && !solids.length,
        skipped: nonSolid && solids.length > 0
    };
}

function rootsOf(list) {
    return list.filter((obj) => {
        let parent = obj.parent;
        while (parent) {
            if (list.indexOf(parent) >= 0) return false;
            parent = parent.parent;
        }
        return true;
    });
}

function isTriangleMesh(obj) {
    if (!obj || !obj.isMesh || obj.isLine2 || obj.isLineSegments2) return false;
    const data = obj.userData || {};
    if (data.outlineProxy || data.csgPreview || data.extrudePreview || data.lathePreview || data.sweepPreview || data.loftPreview || data.fillPreview) return false;
    if (data.sketch && !data.imagePlane) return false;
    const geo = obj.geometry;
    const pos = geo && geo.getAttribute && geo.getAttribute('position');
    if (!pos || pos.count < 3) return false;
    const count = geo.index ? geo.index.count : pos.count;
    return count >= 3 && count % 3 === 0;
}

function triangleMeshes(root) {
    const found = [];
    const take = (obj) => { if (isTriangleMesh(obj)) found.push(obj); };
    take(root);
    if (root && root.traverse) root.traverse((node) => { if (node !== root) take(node); });
    return found;
}

function hasVolume(obj) {
    const meshes = triangleMeshes(obj);
    if (!meshes.length) return false;
    for (let i = 0; i < meshes.length; i++) {
        if (!meshEnclosesVolume(meshes[i])) return false;
    }
    return true;
}

function meshEnclosesVolume(mesh) {
    const geo = mesh && mesh.geometry;
    const pos = geo && geo.getAttribute && geo.getAttribute('position');
    if (!pos) return false;
    const index = geo.index ? geo.index.array : null;
    const triCount = (index ? index.length : pos.count) / 3;
    if (triCount < 4) return false;
    mesh.updateWorldMatrix(true, false);
    if (!geo.boundingBox) geo.computeBoundingBox();
    _volBox.copy(geo.boundingBox).applyMatrix4(mesh.matrixWorld);
    _volBox.getSize(_volSize);
    const scale = Math.max(_volSize.x, _volSize.y, _volSize.z);
    if (!(scale > 0)) return false;
    const quantum = Math.max(scale * 1e-6, 1e-12);
    const edges = new Map();
    let volume = 0;
    for (let t = 0; t < triCount; t++) {
        const i0 = index ? index[t * 3] : t * 3;
        const i1 = index ? index[t * 3 + 1] : t * 3 + 1;
        const i2 = index ? index[t * 3 + 2] : t * 3 + 2;
        _volA.fromBufferAttribute(pos, i0).applyMatrix4(mesh.matrixWorld);
        _volB.fromBufferAttribute(pos, i1).applyMatrix4(mesh.matrixWorld);
        _volC.fromBufferAttribute(pos, i2).applyMatrix4(mesh.matrixWorld);
        volume += _volA.x * (_volB.y * _volC.z - _volB.z * _volC.y)
            + _volA.y * (_volB.z * _volC.x - _volB.x * _volC.z)
            + _volA.z * (_volB.x * _volC.y - _volB.y * _volC.x);
        countEdge(edges, _volA, _volB, quantum);
        countEdge(edges, _volB, _volC, quantum);
        countEdge(edges, _volC, _volA, quantum);
    }
    volume /= 6;
    for (const count of edges.values()) {
        if (count !== 2) return false;
    }
    return Math.abs(volume) > 1e-8 * scale * scale * scale;
}

function countEdge(edges, a, b, quantum) {
    const ax = Math.round(a.x / quantum);
    const ay = Math.round(a.y / quantum);
    const az = Math.round(a.z / quantum);
    const bx = Math.round(b.x / quantum);
    const by = Math.round(b.y / quantum);
    const bz = Math.round(b.z / quantum);
    let key;
    if (ax < bx || (ax === bx && (ay < by || (ay === by && az <= bz)))) {
        key = ax + ',' + ay + ',' + az + '|' + bx + ',' + by + ',' + bz;
    } else {
        key = bx + ',' + by + ',' + bz + '|' + ax + ',' + ay + ',' + az;
    }
    edges.set(key, (edges.get(key) || 0) + 1);
}

function bakeSolid(root) {
    const parts = [];
    root.updateWorldMatrix(true, true);
    const take = (obj) => {
        if (!isTriangleMesh(obj) || !meshEnclosesVolume(obj)) return;
        const src = obj.geometry.index ? obj.geometry.toNonIndexed() : obj.geometry;
        const pos = src.getAttribute('position');
        const arr = new Float32Array(pos.count * 3);
        for (let i = 0; i < pos.count; i++) {
            _bake.fromBufferAttribute(pos, i).applyMatrix4(obj.matrixWorld);
            arr[i * 3] = _bake.x;
            arr[i * 3 + 1] = _bake.y;
            arr[i * 3 + 2] = _bake.z;
        }
        const geo = new THREE.BufferGeometry();
        geo.setAttribute('position', new THREE.BufferAttribute(arr, 3));
        geo.computeVertexNormals();
        parts.push(geo);
        if (src !== obj.geometry) src.dispose();
    };
    take(root);
    if (root.traverse) root.traverse((node) => { if (node !== root) take(node); });
    if (!parts.length) return null;
    if (parts.length === 1) return parts[0];
    const merged = mergeGeometries(parts, false);
    parts.forEach((geo) => geo.dispose());
    return merged;
}

function solidMaterial(root) {
    let color = null;
    const take = (obj) => {
        if (color || !obj.isMesh || !obj.material || !obj.material.color) return;
        color = obj.material.color;
    };
    take(root);
    if (root.traverse) root.traverse((node) => { if (node !== root) take(node); });
    return new THREE.MeshStandardMaterial({
        color: color ? color.clone() : 0xb7c0c4,
        roughness: 0.7,
        metalness: 0.04
    });
}

function combineSolids(base, tools, op) {
    const baseGeo = bakeSolid(base);
    if (!baseGeo) return { error: 'Pick a mesh with volume for the base.' };
    const material = solidMaterial(base);
    let acc = new Brush(baseGeo, material);
    acc.updateMatrixWorld(true);
    for (let i = 0; i < tools.length; i++) {
        const toolGeo = bakeSolid(tools[i]);
        if (!toolGeo) {
            dropBrush(acc);
            material.dispose();
            return { error: 'Pick meshes with volume.' };
        }
        const tool = new Brush(toolGeo, material);
        tool.updateMatrixWorld(true);
        let next = null;
        try {
            next = evaluator.evaluate(acc, tool, op.code);
        } catch (err) {
            dropBrush(tool);
            dropBrush(acc);
            material.dispose();
            return { error: 'Those solids could not be combined.' };
        }
        dropBrush(tool);
        if (next !== acc) dropBrush(acc);
        if (!next) {
            material.dispose();
            return { error: 'Those solids could not be combined.' };
        }
        acc = next;
        acc.updateMatrixWorld(true);
    }
    const mesh = takeResult(acc, material);
    if (!mesh) {
        dropBrush(acc);
        material.dispose();
        return { error: 'Those solids do not overlap.' };
    }
    return { mesh: mesh };
}

function takeResult(brush, material) {
    const geo = brush.geometry;
    const pos = geo && geo.getAttribute && geo.getAttribute('position');
    if (!pos || pos.count < 3) return null;
    geo.computeBoundingBox();
    const box = geo.boundingBox;
    if (!box || box.isEmpty()) return null;
    const center = new THREE.Vector3();
    box.getCenter(center);
    geo.translate(-center.x, -center.y, -center.z);
    geo.computeVertexNormals();
    const mesh = new THREE.Mesh(geo, material);
    mesh.position.copy(center);
    mesh.userData.csg = true;
    return mesh;
}

function dropBrush(brush) {
    if (brush && brush.geometry) brush.geometry.dispose();
}

function showPreview(mesh) {
    clearPreview();
    const mat = mesh.material.clone();
    mat.transparent = true;
    mat.opacity = 0.45;
    mat.depthWrite = false;
    mat.polygonOffset = true;
    mat.polygonOffsetFactor = -1;
    mat.polygonOffsetUnits = -1;
    const preview = new THREE.Mesh(mesh.geometry, mat);
    preview.position.copy(mesh.position);
    preview.quaternion.copy(mesh.quaternion);
    preview.scale.copy(mesh.scale);
    preview.userData.csgPreview = true;
    preview.raycast = function () {};
    app.getScene().add(preview);
    previewMesh = preview;
}

function clearPreview() {
    if (!previewMesh) return;
    if (previewMesh.parent) previewMesh.parent.remove(previewMesh);
    if (previewMesh.material) previewMesh.material.dispose();
    previewMesh = null;
}

function disposeReady() {
    clearPreview();
    if (!readyMesh) return;
    if (readyMesh.geometry) readyMesh.geometry.dispose();
    if (readyMesh.material) readyMesh.material.dispose();
    readyMesh = null;
}
