import * as THREE from 'three';
import { Line2 } from 'three/addons/lines/Line2.js';
import { LineMaterial } from 'three/addons/lines/LineMaterial.js';
import { LineGeometry } from 'three/addons/lines/LineGeometry.js';
import { NURBSSurface } from 'three/addons/curves/NURBSSurface.js';
import { formatSceneLength, getDisplayUnit } from './common.js?v=10';

let app;
let armed = null;
let drag = null;
let preview = null;
let swallowUp = false;

const _axis = new THREE.Vector3();
const _camPoint = new THREE.Vector3();
const MIN_DISTANCE = 1e-4;

// deps: getScene, getCamera, getRenderer, getUp, getSelection, setSelection, addModel,
// setStatus, detachGizmo, sketchProfile, pointerInViewGizmo
export function bindSurface(deps) {
    app = deps;
    document.getElementById('toolExtrude').addEventListener('click', onExtrudeClick);
    document.getElementById('toolLathe').addEventListener('click', onLatheClick);
    document.getElementById('toolSweep').addEventListener('click', onSweepClick);
    document.getElementById('toolLoft').addEventListener('click', onLoftClick);
    document.getElementById('toolFill').addEventListener('click', onFillClick);
    document.getElementById('fillCancel').addEventListener('click', () => closeFill());
    document.getElementById('fillClear').addEventListener('click', clearFillPicks);
    document.getElementById('fillCreate').addEventListener('click', commitFill);
    document.getElementById('fillList').addEventListener('click', (event) => {
        const row = event.target.closest('button[data-index]');
        if (!row || !fillOpen()) return;
        const edge = fillEdges[Number(row.dataset.index)];
        if (!edge || !app.setSelection) return;
        const next = (app.getSelection ? app.getSelection() : []).filter((obj) => obj && obj !== edge.source);
        app.setSelection(next);
    });
    document.getElementById('loftCancel').addEventListener('click', () => closeLoft());
    document.getElementById('loftClear').addEventListener('click', clearLoftPicks);
    document.getElementById('loftCreate').addEventListener('click', commitLoft);
    document.getElementById('loftList').addEventListener('click', (event) => {
        const row = event.target.closest('button[data-index]');
        if (!row || !loftOpen()) return;
        const index = Number(row.dataset.index);
        if (index >= 0 && index < loftEdges.length) {
            loftEdges.splice(index, 1);
            refreshLoft();
        }
    });
    document.getElementById('sweepCancel').addEventListener('click', () => closeSweep());
    document.getElementById('sweepClear').addEventListener('click', clearSweepPicks);
    document.getElementById('sweepCreate').addEventListener('click', commitSweep);
    document.getElementById('latheCancel').addEventListener('click', () => closeLathe());
    document.getElementById('latheClear').addEventListener('click', clearLathePicks);
    document.getElementById('latheCreate').addEventListener('click', commitLathe);
    document.getElementById('latheAxes').addEventListener('click', (event) => {
        const btn = event.target.closest('button[data-axis]');
        if (btn) setWorldAxis(btn.dataset.axis);
    });
}

export function extrudeSource() {
    return armed ? armed.source : null;
}

export function cancelExtrude(silent) {
    const was = !!(armed || drag);
    const wasDrag = !!drag;
    disarm();
    if (wasDrag) swallowUp = true;
    if (was && !silent && app && app.setStatus) app.setStatus('Extrude canceled.');
    return was;
}

export function extrudePointerDown(event) {
    if (!armed || drag || event.button !== 0) return false;
    const canvas = app.getRenderer().domElement;
    if (event.target !== canvas) return false;
    if (app.pointerInViewGizmo && app.pointerInViewGizmo(event)) return false;
    const list = app.getSelection ? app.getSelection() : [];
    if (list.length !== 1 || list[0] !== armed.source) {
        cancelExtrude(true);
        return false;
    }
    const profile = app.sketchProfile(armed.source);
    if (!profile) {
        cancelExtrude(true);
        return false;
    }
    const up = app.getUp ? app.getUp() : [0, 1, 0];
    _axis.set(up[0] || 0, up[1] || 0, up[2] || 0);
    if (_axis.lengthSq() < 1e-12) _axis.set(0, 1, 0);
    _axis.normalize();
    drag = {
        pointerId: event.pointerId,
        x: event.clientX,
        y: event.clientY,
        axis: _axis.clone(),
        profile: profile,
        source: armed.source,
        distance: 0,
        origin: centroid(openRing(profile.points, profile.closed))
    };
    if (canvas.setPointerCapture && event.pointerId != null) {
        try { canvas.setPointerCapture(event.pointerId); } catch (err) { /* synthetic or already released */ }
    }
    showAt(0);
    return true;
}

export function extrudePointerMove(event) {
    if (!drag || event.pointerId !== drag.pointerId) return false;
    showAt(axisDistance(event.clientX, event.clientY));
    return true;
}

export function extrudePointerUp(event) {
    if (swallowUp) {
        swallowUp = false;
        return true;
    }
    if (!drag || (event.pointerId != null && event.pointerId !== drag.pointerId)) return false;
    if (event.type === 'pointercancel') {
        drag = null;
        clearPreview();
        hideDim();
        if (app.setStatus) app.setStatus('Drag up or down to set the extrusion. Escape cancels.');
        return true;
    }
    if (event.button !== 0) return false;
    const distance = drag.distance;
    const profile = drag.profile;
    const source = drag.source;
    const axis = drag.axis;
    drag = null;
    clearPreview();
    hideDim();
    if (!armed) return true;
    if (!(Math.abs(distance) > MIN_DISTANCE)) {
        if (app.setStatus) app.setStatus('Drag up or down to set the extrusion. Escape cancels.');
        return true;
    }
    const mesh = buildExtrusion(profile, source, distance, false, axis);
    disarm();
    if (!mesh) {
        if (app.setStatus) app.setStatus('Could not extrude that edge.');
        return true;
    }
    app.addModel(mesh, 'Extrusion');
    if (app.setStatus) app.setStatus(mesh.name);
    return true;
}

function onExtrudeClick() {
    const tools = document.getElementById('objectTools');
    if (!tools || tools.hidden) return;
    if (latheOpen()) closeLathe(true);
    if (sweepOpen()) closeSweep(true);
    if (loftOpen()) closeLoft(true);
    if (fillOpen()) closeFill(true);
    if (app.closeCsg) app.closeCsg(true);
    if (armed || drag) {
        cancelExtrude();
        return;
    }
    const list = app.getSelection ? app.getSelection().filter(Boolean) : [];
    const source = list.length === 1 ? list[0] : null;
    const profile = source && app.sketchProfile ? app.sketchProfile(source) : null;
    if (!profile) {
        if (app.setStatus) app.setStatus(list.length > 1
            ? 'Select one line or edge to extrude.'
            : 'Select a line or edge to extrude.');
        return;
    }
    armed = { source: source };
    document.getElementById('toolExtrude').classList.add('active');
    if (app.detachGizmo) app.detachGizmo();
    if (app.setStatus) app.setStatus('Drag up or down to set the extrusion. Escape cancels.');
}

function disarm() {
    armed = null;
    drag = null;
    clearPreview();
    hideDim();
    const btn = document.getElementById('toolExtrude');
    if (btn) btn.classList.remove('active');
}

function showAt(distance) {
    drag.distance = distance;
    clearPreview();
    const profile = drag.profile;
    const moved = openRing(profile.points, profile.closed).map((p) => p.clone().addScaledVector(drag.axis, distance));
    const group = new THREE.Group();
    group.name = 'extrude-preview';
    mute(group);
    app.getScene().add(group);
    preview = group;
    if (Math.abs(distance) > 1e-6) {
        const edge = makeEdge(loopPoints(moved, profile.closed));
        mute(edge);
        group.add(edge);
        const surf = buildExtrusion(profile, drag.source, distance, true, drag.axis);
        if (surf) {
            mute(surf);
            group.add(surf);
        }
        const leader = makeLeader(drag.origin, centroid(moved));
        mute(leader);
        group.add(leader);
    }
    const mid = drag.origin.clone().lerp(centroid(moved), 0.5);
    placeDim(formatSceneLength(distance) + ' ' + getDisplayUnit(), mid, drag.axis);
}

function buildExtrusion(profile, source, distance, asPreview, axis) {
    const depth = Math.abs(distance);
    if (!(depth > MIN_DISTANCE)) return null;
    const color = profileColor(source);
    const material = new THREE.MeshStandardMaterial({
        color: color,
        roughness: 0.7,
        metalness: 0.04,
        side: THREE.DoubleSide,
        transparent: !!asPreview,
        opacity: asPreview ? 0.35 : 1,
        depthWrite: !asPreview
    });
    const ring = openRing(profile.points, profile.closed);
    let mesh = null;
    if (profile.closed) mesh = extrudeSolid(ring, axis, distance, material);
    if (!mesh) mesh = ruledSurface(profile.points, profile.closed, axis, distance, material);
    if (!mesh) {
        material.dispose();
        return null;
    }
    mesh.userData.extrusion = true;
    mesh.userData.extrudeDistance = distance;
    if (asPreview) mesh.userData.extrudePreview = true;
    recenter(mesh);
    return mesh;
}

function recenter(mesh) {
    mesh.updateMatrixWorld(true);
    mesh.geometry.computeBoundingBox();
    const box = mesh.geometry.boundingBox;
    if (!box || box.isEmpty()) return;
    const local = box.getCenter(new THREE.Vector3());
    const world = mesh.localToWorld(local.clone());
    mesh.geometry.translate(-local.x, -local.y, -local.z);
    mesh.position.copy(world);
    mesh.geometry.computeBoundingBox();
}

function extrudeSolid(ring, axis, distance, material) {
    if (ring.length < 3) return null;
    const origin = ring[0];
    const basis = basisFromAxis(axis);
    for (let i = 1; i < ring.length; i++) {
        if (Math.abs(ring[i].clone().sub(origin).dot(basis.z)) > 1e-4) return null;
    }
    const flat = [];
    for (let i = 0; i < ring.length; i++) {
        const d = ring[i].clone().sub(origin);
        const p = new THREE.Vector2(d.dot(basis.x), d.dot(basis.y));
        if (!flat.length || flat[flat.length - 1].distanceTo(p) > 1e-6) flat.push(p);
    }
    if (flat.length > 1 && flat[0].distanceTo(flat[flat.length - 1]) < 1e-6) flat.pop();
    if (flat.length < 3 || Math.abs(polygonArea(flat)) < 1e-8) return null;
    if (polygonArea(flat) < 0) flat.reverse();
    let geo = null;
    try {
        geo = new THREE.ExtrudeGeometry(new THREE.Shape(flat), {
            depth: Math.abs(distance),
            bevelEnabled: false,
            steps: 1
        });
    } catch (err) {
        return null;
    }
    if (!geo.getAttribute('position') || geo.getAttribute('position').count < 3) {
        geo.dispose();
        return null;
    }
    if (distance < 0) geo.translate(0, 0, -Math.abs(distance));
    geo.computeVertexNormals();
    const mesh = new THREE.Mesh(geo, material);
    mesh.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(basis.x, basis.y, basis.z));
    mesh.position.copy(origin);
    return mesh;
}

function ruledSurface(points, closed, axis, distance, material) {
    const loop = loopPoints(points, closed);
    const offset = axis.clone().multiplyScalar(distance);
    const positions = [];
    const push = (a, b, c) => positions.push(a.x, a.y, a.z, b.x, b.y, b.z, c.x, c.y, c.z);
    for (let i = 0; i < loop.length - 1; i++) {
        const a = loop[i];
        const b = loop[i + 1];
        if (a.distanceToSquared(b) < 1e-12) continue;
        const c = b.clone().add(offset);
        const d = a.clone().add(offset);
        push(a, b, c);
        push(a, c, d);
    }
    if (positions.length < 9) return null;
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geo.computeVertexNormals();
    return new THREE.Mesh(geo, material);
}

function basisFromAxis(axis) {
    const z = axis.clone().normalize();
    const x = new THREE.Vector3(1, 0, 0);
    if (Math.abs(z.dot(x)) > 0.9) x.set(0, 0, 1);
    x.addScaledVector(z, -z.dot(x)).normalize();
    const y = new THREE.Vector3().crossVectors(z, x).normalize();
    return { x: x, y: y, z: z };
}

function polygonArea(pts) {
    let area = 0;
    for (let i = 0; i < pts.length; i++) {
        const j = (i + 1) % pts.length;
        area += pts[i].x * pts[j].y - pts[j].x * pts[i].y;
    }
    return area * 0.5;
}

function openRing(points, closed) {
    const out = points.map((p) => p.clone());
    if (closed && out.length > 1 && out[0].distanceTo(out[out.length - 1]) < 1e-6) out.pop();
    return out;
}

function loopPoints(points, closed) {
    const out = points.map((p) => p.clone());
    if (closed && out.length > 1 && out[0].distanceTo(out[out.length - 1]) > 1e-6) out.push(out[0].clone());
    return out;
}

function centroid(points) {
    const c = new THREE.Vector3();
    if (!points.length) return c;
    for (let i = 0; i < points.length; i++) c.add(points[i]);
    return c.multiplyScalar(1 / points.length);
}

function profileColor(source) {
    const data = source && source.userData;
    if (data && data.color) {
        try { return new THREE.Color(data.color); } catch (err) { /* use the default */ }
    }
    if (data && data.originalColor !== undefined) return new THREE.Color(data.originalColor);
    return new THREE.Color(0xb7c0c4);
}

function makeEdge(points) {
    const positions = [];
    points.forEach((p) => positions.push(p.x, p.y, p.z));
    const geo = new LineGeometry();
    geo.setPositions(positions);
    const el = app.getRenderer().domElement;
    const mat = new LineMaterial({
        color: 0x1a1a1a,
        linewidth: 3,
        worldUnits: false,
        depthTest: false,
        transparent: true,
        resolution: new THREE.Vector2(Math.max(el.clientWidth, 1), Math.max(el.clientHeight, 1))
    });
    const line = new Line2(geo, mat);
    line.renderOrder = 7;
    line.frustumCulled = false;
    line.computeLineDistances();
    return line;
}

function makeLeader(a, b) {
    const geo = new THREE.BufferGeometry().setFromPoints([a, b]);
    const mat = new THREE.LineBasicMaterial({ color: 0xc45a3a, depthTest: false, transparent: true });
    const line = new THREE.Line(geo, mat);
    line.renderOrder = 6;
    line.frustumCulled = false;
    return line;
}

function mute(obj) {
    obj.userData.extrudePreview = true;
    obj.raycast = function () {};
}

function clearPreview() {
    if (!preview) return;
    const group = preview;
    preview = null;
    group.traverse((obj) => {
        if (obj.geometry) obj.geometry.dispose();
        if (obj.material) {
            const list = Array.isArray(obj.material) ? obj.material : [obj.material];
            list.forEach((m) => { if (m && m.dispose) m.dispose(); });
        }
    });
    if (group.parent) group.parent.remove(group);
}

function hideDim() {
    const label = document.getElementById('extrudeDim');
    if (label) label.hidden = true;
}

function placeDim(text, worldMid, axis) {
    const label = document.getElementById('extrudeDim');
    const renderer = app.getRenderer();
    const camera = app.getCamera();
    if (!label || !renderer || !camera) return;
    label.hidden = false;
    label.textContent = text;
    const rect = renderer.domElement.getBoundingClientRect();
    const at = projectClient(worldMid, camera, rect);
    if (!at) {
        label.hidden = true;
        return;
    }
    const tip = projectClient(worldMid.clone().addScaledVector(axis, 0.25), camera, rect);
    let ox = 14;
    let oy = -18;
    if (tip) {
        const sx = tip.x - at.x;
        const sy = tip.y - at.y;
        const len = Math.hypot(sx, sy);
        if (len > 2) {
            ox = (-sy / len) * 16;
            oy = (sx / len) * 16;
        }
    }
    label.style.left = (at.x + ox) + 'px';
    label.style.top = (at.y + oy) + 'px';
}

function axisDistance(clientX, clientY) {
    const camera = app.getCamera();
    const renderer = app.getRenderer();
    const rect = renderer.domElement.getBoundingClientRect();
    const origin = drag.origin;
    const axis = drag.axis;
    const p0 = projectClient(origin, camera, rect);
    const p1 = projectClient(origin.clone().add(axis), camera, rect);
    const mx = clientX - drag.x;
    const my = clientY - drag.y;
    if (p0 && p1) {
        const sx = p1.x - p0.x;
        const sy = p1.y - p0.y;
        const len2 = sx * sx + sy * sy;
        if (len2 > 16) return (mx * sx + my * sy) / len2;
    }
    const facing = Math.sign(camera.position.clone().sub(origin).dot(axis)) || 1;
    return -my * worldPerPixel(origin, camera, renderer) * facing;
}

function worldPerPixel(origin, camera, renderer) {
    const height = Math.max(renderer.domElement.clientHeight, 1);
    const dist = Math.max(camera.position.distanceTo(origin), 1e-4);
    if (camera.isOrthographicCamera) return (camera.top - camera.bottom) / camera.zoom / height;
    return 2 * Math.tan(THREE.MathUtils.degToRad(camera.fov) * 0.5) * dist / height;
}

function projectClient(vec, camera, rect) {
    _camPoint.copy(vec).applyMatrix4(camera.matrixWorldInverse);
    if (_camPoint.z >= 0) return null;
    _camPoint.copy(vec).project(camera);
    return {
        x: (_camPoint.x * 0.5 + 0.5) * rect.width + rect.left,
        y: (-_camPoint.y * 0.5 + 0.5) * rect.height + rect.top
    };
}

let latheProfile = null;
let latheAxis = null;
let latheVerts = [];
let lathePreview = null;
let latheRay = null;
const LATHE_SEGMENTS = 32;
const VERTEX_PICK_PX = 14;

export function latheOpen() {
    const dialog = document.getElementById('latheDialog');
    return !!(dialog && !dialog.hidden);
}

export function closeLathe(silent) {
    const was = latheOpen();
    latheProfile = null;
    latheAxis = null;
    latheVerts = [];
    clearLathePreview();
    const dialog = document.getElementById('latheDialog');
    if (dialog) dialog.hidden = true;
    const btn = document.getElementById('toolLathe');
    if (btn) btn.classList.remove('active');
    if (was && !silent && app && app.setStatus) app.setStatus('Lathe canceled.');
}

export function latheClick(event) {
    if (!latheOpen()) return false;
    const canvas = app.getRenderer().domElement;
    if (event.target !== canvas) return false;
    const hit = latheRaycast(event);
    if (hit) applyLatheHit(hit, event.clientX, event.clientY);
    return true;
}

export function latheNoteSelection() {
    if (!latheOpen()) return;
    const list = app.getSelection ? app.getSelection().filter(Boolean) : [];
    if (list.length !== 1) return;
    applyLatheHit(list[0], null, null);
}

function onLatheClick() {
    const tools = document.getElementById('objectTools');
    if (!tools || tools.hidden) return;
    if (latheOpen()) {
        closeLathe();
        return;
    }
    if (sweepOpen()) closeSweep(true);
    if (loftOpen()) closeLoft(true);
    if (fillOpen()) closeFill(true);
    if (app.closeCsg) app.closeCsg(true);
    cancelExtrude(true);
    if (app.detachGizmo) app.detachGizmo();
    latheProfile = null;
    latheAxis = null;
    latheVerts = [];
    clearLathePreview();
    document.getElementById('latheDialog').hidden = false;
    document.getElementById('toolLathe').classList.add('active');
    const list = app.getSelection ? app.getSelection().filter(Boolean) : [];
    if (list.length === 1 && app.sketchProfile(list[0])) setLatheProfile(list[0], app.sketchProfile(list[0]));
    else refreshLathe();
}

function clearLathePicks() {
    latheProfile = null;
    latheAxis = null;
    latheVerts = [];
    refreshLathe();
}

function commitLathe() {
    if (!latheProfile || !latheAxis) return;
    const mesh = buildLathe(latheProfile, latheAxis, false);
    if (!mesh) {
        document.getElementById('latheHint').textContent = 'That edge lies on the axis.';
        return;
    }
    closeLathe(true);
    app.addModel(mesh, 'Lathe');
    if (app.setStatus) app.setStatus(mesh.name);
}

function applyLatheHit(obj, clientX, clientY) {
    if (!obj || !obj.userData) return;
    const data = obj.userData;
    if (data.lathePreview || data.extrudePreview || data.outlineProxy) return;
    if (data.sketch && data.type === 'point') {
        if (!latheProfile) {
            document.getElementById('latheHint').textContent = 'Pick an edge first.';
            return;
        }
        addLatheVertex(obj.getWorldPosition(new THREE.Vector3()));
        return;
    }
    const prof = app.sketchProfile(obj);
    if (!prof) {
        document.getElementById('latheHint').textContent = 'Pick an edge, a line, or a vertex.';
        return;
    }
    if (!latheProfile) {
        setLatheProfile(obj, prof);
        return;
    }
    const endpoint = clientX == null ? null : closestVertex(obj, clientX, clientY);
    if (latheProfile.source === obj) {
        if (endpoint) addLatheVertex(endpoint);
        return;
    }
    if (endpoint) addLatheVertex(endpoint);
    else setLatheAxisLine(obj, prof);
}

function setLatheProfile(obj, prof) {
    latheProfile = {
        source: obj,
        name: obj.name || 'Edge',
        points: prof.points.map((p) => p.clone())
    };
    refreshLathe();
}

function setLatheAxisLine(obj, prof) {
    const found = axisFromPoints(prof.points);
    if (!found) {
        document.getElementById('latheHint').textContent = 'That line is too short to be an axis.';
        return;
    }
    latheVerts = [];
    latheAxis = { kind: 'line', point: found.point, dir: found.dir, label: obj.name || 'Line' };
    refreshLathe();
}

function setWorldAxis(which) {
    if (!latheOpen()) return;
    const dir = new THREE.Vector3();
    if (which === 'x') dir.set(1, 0, 0);
    else if (which === 'z') dir.set(0, 0, 1);
    else dir.set(0, 1, 0);
    latheVerts = [];
    latheAxis = {
        kind: 'world',
        which: which,
        point: new THREE.Vector3(),
        dir: dir,
        label: which.toUpperCase() + ' axis'
    };
    refreshLathe();
}

function addLatheVertex(point) {
    if (latheVerts.length && latheVerts[latheVerts.length - 1].distanceTo(point) < 1e-4) return;
    if (latheVerts.length >= 2) latheVerts = [];
    latheVerts.push(point.clone());
    latheAxis = null;
    if (latheVerts.length === 2) {
        const dir = latheVerts[1].clone().sub(latheVerts[0]);
        if (dir.lengthSq() < 1e-8) latheVerts = [latheVerts[1].clone()];
        else {
            latheAxis = {
                kind: 'vertices',
                point: latheVerts[0].clone(),
                dir: dir.normalize(),
                label: 'Two vertices'
            };
        }
    }
    refreshLathe();
}

function refreshLathe() {
    const profileEl = document.getElementById('latheProfile');
    const axisEl = document.getElementById('latheAxis');
    const hint = document.getElementById('latheHint');
    const create = document.getElementById('latheCreate');
    if (profileEl) profileEl.textContent = latheProfile ? latheProfile.name : 'Pick an edge';
    if (axisEl) {
        if (latheVerts.length === 1) axisEl.textContent = 'Vertex 1 — pick a second vertex';
        else axisEl.textContent = latheAxis ? latheAxis.label : 'Pick a line, two vertices, or an axis';
    }
    document.querySelectorAll('#latheAxes button').forEach((btn) => {
        btn.classList.toggle('active', !!(latheAxis && latheAxis.kind === 'world' && latheAxis.which === btn.dataset.axis));
    });
    clearLathePreview();
    let ready = false;
    if (latheProfile && latheAxis) {
        const mesh = buildLathe(latheProfile, latheAxis, true);
        showLathePreview(mesh, latheProfile.points, latheAxis);
        ready = !!mesh;
        if (hint) hint.textContent = mesh
            ? 'Full turn, 360°. Create adds the surface.'
            : 'That edge lies on the axis.';
    } else if (hint) {
        hint.textContent = latheProfile
            ? 'Pick a line, two vertices, or an axis to revolve around.'
            : 'Pick an edge, then a line, two vertices, or an axis. The edge revolves a full turn.';
    }
    if (create) create.disabled = !ready;
}

function buildLathe(profile, axis, asPreview) {
    const flat = profileToLathePoints(profile.points, axis.point, axis.dir);
    let maxR = 0;
    for (let i = 0; i < flat.length; i++) if (flat[i].x > maxR) maxR = flat[i].x;
    if (flat.length < 2 || maxR < 1e-4) return null;
    const material = new THREE.MeshStandardMaterial({
        color: profileColor(profile.source),
        roughness: 0.7,
        metalness: 0.04,
        side: THREE.DoubleSide,
        transparent: !!asPreview,
        opacity: asPreview ? 0.4 : 1,
        depthWrite: !asPreview
    });
    let geo = null;
    try {
        geo = new THREE.LatheGeometry(flat, LATHE_SEGMENTS, 0, Math.PI * 2);
    } catch (err) {
        material.dispose();
        return null;
    }
    if (!geo.getAttribute('position') || geo.getAttribute('position').count < 3) {
        geo.dispose();
        material.dispose();
        return null;
    }
    geo.computeVertexNormals();
    const mesh = new THREE.Mesh(geo, material);
    const basis = latheBasis(axis.dir);
    mesh.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(basis.x, basis.y, basis.z));
    mesh.position.copy(axis.point);
    mesh.userData.lathe = true;
    if (asPreview) mesh.userData.lathePreview = true;
    recenter(mesh);
    return mesh;
}

function latheBasis(axis) {
    const y = axis.clone().normalize();
    const x = new THREE.Vector3(1, 0, 0);
    if (Math.abs(y.dot(x)) > 0.9) x.set(0, 0, 1);
    x.addScaledVector(y, -y.dot(x)).normalize();
    const z = new THREE.Vector3().crossVectors(x, y).normalize();
    return { x: x, y: y, z: z };
}

function profileToLathePoints(points, origin, dir) {
    const yAxis = dir.clone().normalize();
    const flat = [];
    for (let i = 0; i < points.length; i++) {
        const delta = points[i].clone().sub(origin);
        const y = delta.dot(yAxis);
        const radius = delta.addScaledVector(yAxis, -y).length();
        const next = new THREE.Vector2(radius, y);
        const prev = flat.length ? flat[flat.length - 1] : null;
        if (prev && Math.abs(prev.x - next.x) < 1e-6 && Math.abs(prev.y - next.y) < 1e-6) continue;
        flat.push(next);
    }
    return flat;
}

function showLathePreview(mesh, points, axis) {
    clearLathePreview();
    const scene = app.getScene();
    if (!scene) return;
    const group = new THREE.Group();
    group.name = 'lathe-preview';
    muteLathe(group);
    const ends = axisSegment(points, axis.point, axis.dir);
    const leader = makeLeader(ends[0], ends[1]);
    muteLathe(leader);
    group.add(leader);
    if (mesh) {
        muteLathe(mesh);
        group.add(mesh);
    }
    scene.add(group);
    lathePreview = group;
}

function clearLathePreview() {
    if (!lathePreview) return;
    const group = lathePreview;
    lathePreview = null;
    group.traverse((obj) => {
        if (obj.geometry) obj.geometry.dispose();
        if (obj.material) {
            const list = Array.isArray(obj.material) ? obj.material : [obj.material];
            list.forEach((m) => { if (m && m.dispose) m.dispose(); });
        }
    });
    if (group.parent) group.parent.remove(group);
}

function muteLathe(obj) {
    obj.userData.lathePreview = true;
    obj.raycast = function () {};
}

function axisFromPoints(points) {
    for (let i = 0; i < points.length - 1; i++) {
        const dir = points[i + 1].clone().sub(points[i]);
        if (dir.lengthSq() > 1e-8) return { point: points[i].clone(), dir: dir.normalize() };
    }
    return null;
}

function axisSegment(points, origin, dir) {
    let min = Infinity;
    let max = -Infinity;
    for (let i = 0; i < points.length; i++) {
        const t = points[i].clone().sub(origin).dot(dir);
        if (t < min) min = t;
        if (t > max) max = t;
    }
    if (!isFinite(min) || !isFinite(max)) {
        min = -1;
        max = 1;
    }
    const pad = Math.max((max - min) * 0.35, 0.5);
    return [
        origin.clone().addScaledVector(dir, min - pad),
        origin.clone().addScaledVector(dir, max + pad)
    ];
}

function closestVertex(obj, clientX, clientY) {
    const owned = obj.userData && obj.userData.points;
    if (!owned || !owned.length) return null;
    const renderer = app.getRenderer();
    const camera = app.getCamera();
    const rect = renderer.domElement.getBoundingClientRect();
    let best = null;
    let bestD = VERTEX_PICK_PX;
    for (let i = 0; i < owned.length; i++) {
        if (!owned[i] || !owned[i].getWorldPosition) continue;
        const world = owned[i].getWorldPosition(new THREE.Vector3());
        const at = projectClient(world, camera, rect);
        if (!at) continue;
        const dist = Math.hypot(at.x - clientX, at.y - clientY);
        if (dist <= bestD) {
            bestD = dist;
            best = world;
        }
    }
    return best;
}

function latheRaycast(event) {
    const renderer = app.getRenderer();
    const camera = app.getCamera();
    const rect = renderer.domElement.getBoundingClientRect();
    if (!latheRay) latheRay = new THREE.Raycaster();
    latheRay.setFromCamera(new THREE.Vector2(
        ((event.clientX - rect.left) / rect.width) * 2 - 1,
        -((event.clientY - rect.top) / rect.height) * 2 + 1
    ), camera);
    latheRay.params.Line2 = { threshold: 8 };
    const objects = [];
    app.getScene().traverse((obj) => {
        if (!obj.userData || obj.userData.lathePreview || obj.userData.extrudePreview || obj.userData.sweepPreview || obj.userData.loftPreview || obj.userData.fillPreview || obj.userData.outlineProxy) return;
        if (obj.userData.sketch && (obj.isLine2 || obj.isSprite)) objects.push(obj);
    });
    const hits = latheRay.intersectObjects(objects, false);
    return hits.length ? hits[0].object : null;
}

let sweepProfile = null;
let sweepPath = null;
let sweepPreview = null;
let sweepRay = null;

export function sweepOpen() {
    const dialog = document.getElementById('sweepDialog');
    return !!(dialog && !dialog.hidden);
}

export function closeSweep(silent) {
    const was = sweepOpen();
    sweepProfile = null;
    sweepPath = null;
    clearSweepPreview();
    const dialog = document.getElementById('sweepDialog');
    if (dialog) dialog.hidden = true;
    const btn = document.getElementById('toolSweep');
    if (btn) btn.classList.remove('active');
    if (was && !silent && app && app.setStatus) app.setStatus('Sweep canceled.');
}

export function sweepClick(event) {
    if (!sweepOpen()) return false;
    const canvas = app.getRenderer().domElement;
    if (event.target !== canvas) return false;
    const hit = sweepRaycast(event);
    if (hit) applySweepHit(hit);
    return true;
}

export function sweepNoteSelection() {
    if (!sweepOpen()) return;
    const list = app.getSelection ? app.getSelection().filter(Boolean) : [];
    if (list.length !== 1) return;
    applySweepHit(list[0]);
}

function onSweepClick() {
    const tools = document.getElementById('objectTools');
    if (!tools || tools.hidden) return;
    if (sweepOpen()) {
        closeSweep();
        return;
    }
    if (latheOpen()) closeLathe(true);
    if (loftOpen()) closeLoft(true);
    if (fillOpen()) closeFill(true);
    if (app.closeCsg) app.closeCsg(true);
    cancelExtrude(true);
    if (app.detachGizmo) app.detachGizmo();
    sweepProfile = null;
    sweepPath = null;
    clearSweepPreview();
    document.getElementById('sweepDialog').hidden = false;
    document.getElementById('toolSweep').classList.add('active');
    const list = app.getSelection ? app.getSelection().filter(Boolean) : [];
    if (list.length === 1 && app.sketchProfile(list[0])) setSweepProfile(list[0], app.sketchProfile(list[0]));
    else refreshSweep();
}

function clearSweepPicks() {
    sweepProfile = null;
    sweepPath = null;
    refreshSweep();
}

function commitSweep() {
    if (!sweepProfile || !sweepPath) return;
    const mesh = buildSweep(sweepProfile, sweepPath, false);
    if (!mesh) {
        document.getElementById('sweepHint').textContent = 'Those edges cannot be swept.';
        return;
    }
    closeSweep(true);
    app.addModel(mesh, 'Sweep');
    if (app.setStatus) app.setStatus(mesh.name);
}

function applySweepHit(obj) {
    if (!obj || !obj.userData) return;
    const data = obj.userData;
    if (data.sweepPreview || data.lathePreview || data.extrudePreview || data.outlineProxy) return;
    if (data.sketch && data.type === 'point') {
        document.getElementById('sweepHint').textContent = sweepProfile
            ? 'Pick an edge for the path.'
            : 'Pick an edge first.';
        return;
    }
    const prof = app.sketchProfile(obj);
    if (!prof) {
        document.getElementById('sweepHint').textContent = 'Pick an edge to sweep, then an edge for the path.';
        return;
    }
    if (!sweepProfile) {
        setSweepProfile(obj, prof);
        return;
    }
    if (sweepProfile.source === obj) {
        document.getElementById('sweepHint').textContent = 'Pick a different edge for the path.';
        return;
    }
    setSweepPath(obj, prof);
}

function setSweepProfile(obj, prof) {
    sweepProfile = {
        source: obj,
        name: obj.name || 'Edge',
        points: prof.points.map((p) => p.clone()),
        closed: !!prof.closed
    };
    refreshSweep();
}

function setSweepPath(obj, prof) {
    sweepPath = {
        source: obj,
        name: obj.name || 'Edge',
        points: prof.points.map((p) => p.clone()),
        closed: !!prof.closed
    };
    refreshSweep();
}

function refreshSweep() {
    const profileEl = document.getElementById('sweepProfile');
    const pathEl = document.getElementById('sweepPath');
    const hint = document.getElementById('sweepHint');
    const create = document.getElementById('sweepCreate');
    if (profileEl) profileEl.textContent = sweepProfile ? sweepProfile.name : 'Pick an edge';
    if (pathEl) pathEl.textContent = sweepPath ? sweepPath.name : 'Pick an edge';
    clearSweepPreview();
    let ready = false;
    if (sweepProfile && sweepPath) {
        const mesh = buildSweep(sweepProfile, sweepPath, true);
        showSweepPreview(mesh, sweepPath.points, sweepPath.closed);
        ready = !!mesh;
        if (hint) hint.textContent = mesh
            ? 'Create sweeps the edge along the path.'
            : 'Those edges cannot be swept.';
    } else if (hint) {
        hint.textContent = sweepProfile
            ? 'Pick a second edge for the path.'
            : 'Pick an edge to sweep, then an edge for the path.';
    }
    if (create) create.disabled = !ready;
}

function buildSweep(profile, path, asPreview) {
    const shape = cleanCurve(profile.points, profile.closed);
    const route = cleanCurve(path.points, path.closed);
    if (shape.points.length < 2 || route.points.length < 2) return null;
    const stations = sweepStations(shape, route);
    if (stations.length < 2) return null;
    const positions = [];
    const push = (a, b, c) => positions.push(a.x, a.y, a.z, b.x, b.y, b.z, c.x, c.y, c.z);
    let span = 0;
    const connect = (ia, ib) => {
        const a = stations[ia];
        const b = stations[ib];
        const n = a.length;
        const last = shape.closed ? n : n - 1;
        for (let j = 0; j < last; j++) {
            const j1 = (j + 1) % n;
            const area = b[j].clone().sub(a[j]).cross(a[j1].clone().sub(a[j])).length();
            span += area;
            push(a[j], a[j1], b[j1]);
            push(a[j], b[j1], b[j]);
        }
    };
    for (let i = 0; i < stations.length - 1; i++) connect(i, i + 1);
    if (route.closed) connect(stations.length - 1, 0);
    if (shape.closed && !route.closed) {
        capStation(stations[0], push, false);
        capStation(stations[stations.length - 1], push, true);
    }
    if (positions.length < 9 || span < 1e-6) return null;
    const material = new THREE.MeshStandardMaterial({
        color: profileColor(profile.source),
        roughness: 0.7,
        metalness: 0.04,
        side: THREE.DoubleSide,
        transparent: !!asPreview,
        opacity: asPreview ? 0.4 : 1,
        depthWrite: !asPreview
    });
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geo.computeVertexNormals();
    const mesh = new THREE.Mesh(geo, material);
    mesh.userData.sweep = true;
    if (asPreview) mesh.userData.sweepPreview = true;
    recenter(mesh);
    return mesh;
}

function capStation(station, push, outward) {
    const center = new THREE.Vector3();
    for (let i = 0; i < station.length; i++) center.add(station[i]);
    center.multiplyScalar(1 / station.length);
    for (let j = 0; j < station.length; j++) {
        const j1 = (j + 1) % station.length;
        if (outward) push(center, station[j], station[j1]);
        else push(center, station[j1], station[j]);
    }
}

function sweepStations(shape, route) {
    const normal = profileNormal(shape.points);
    const centroid = new THREE.Vector3();
    for (let i = 0; i < shape.points.length; i++) centroid.add(shape.points[i]);
    centroid.multiplyScalar(1 / shape.points.length);
    const count = route.closed ? route.points.length : route.points.length - 1;
    const carried = new THREE.Quaternion();
    let prev = null;
    const stations = [];
    for (let i = 0; i < count; i++) {
        const a = route.points[i];
        const b = route.points[(i + 1) % route.points.length];
        const tangent = b.clone().sub(a);
        if (tangent.lengthSq() < 1e-8) continue;
        tangent.normalize();
        if (!prev) carried.setFromUnitVectors(normal, tangent);
        else carried.premultiply(new THREE.Quaternion().setFromUnitVectors(prev, tangent));
        prev = tangent.clone();
        stations.push(placeStation(shape.points, centroid, carried, a));
        stations.push(placeStation(shape.points, centroid, carried, b));
    }
    return stations;
}

function placeStation(points, centroid, quat, origin) {
    const out = [];
    for (let i = 0; i < points.length; i++) {
        out.push(points[i].clone().sub(centroid).applyQuaternion(quat).add(origin));
    }
    return out;
}

function cleanCurve(points, closed) {
    const compact = [];
    for (let i = 0; i < points.length; i++) {
        const p = points[i].clone();
        if (!compact.length || compact[compact.length - 1].distanceTo(p) > 1e-6) compact.push(p);
    }
    let loop = !!closed;
    if (compact.length > 1 && compact[0].distanceTo(compact[compact.length - 1]) < 1e-6) {
        compact.pop();
        loop = true;
    }
    if (loop && compact.length < 3) loop = false;
    return { points: compact, closed: loop };
}

function profileNormal(points) {
    const fitted = ringNormal(points);
    if (fitted) return alignUp(fitted);
    const up = upVector();
    const dir = new THREE.Vector3();
    for (let i = 1; i < points.length; i++) {
        dir.subVectors(points[i], points[0]);
        if (dir.lengthSq() > 1e-12) break;
    }
    if (dir.lengthSq() < 1e-12) return up.clone();
    dir.normalize();
    if (Math.abs(dir.dot(up)) < 0.9) return up.clone();
    const alt = Math.abs(dir.x) < 0.9 ? new THREE.Vector3(1, 0, 0) : new THREE.Vector3(0, 0, 1);
    return new THREE.Vector3().crossVectors(dir, alt).normalize();
}

function ringNormal(points) {
    const n = new THREE.Vector3();
    for (let i = 0; i < points.length; i++) {
        const a = points[i];
        const b = points[(i + 1) % points.length];
        n.x += (a.y - b.y) * (a.z + b.z);
        n.y += (a.z - b.z) * (a.x + b.x);
        n.z += (a.x - b.x) * (a.y + b.y);
    }
    if (n.lengthSq() < 1e-12) return null;
    return n.normalize();
}

function alignUp(normal) {
    if (normal.dot(upVector()) < 0) normal.negate();
    return normal.normalize();
}

function upVector() {
    const up = app.getUp ? app.getUp() : [0, 1, 0];
    const v = new THREE.Vector3(up[0] || 0, up[1] || 0, up[2] || 0);
    if (v.lengthSq() < 1e-12) v.set(0, 1, 0);
    return v.normalize();
}

function showSweepPreview(mesh, points, closed) {
    clearSweepPreview();
    const scene = app.getScene();
    if (!scene) return;
    const group = new THREE.Group();
    group.name = 'sweep-preview';
    muteSweep(group);
    const leaderPts = points.map((p) => p.clone());
    if (closed && leaderPts.length > 2 && leaderPts[0].distanceTo(leaderPts[leaderPts.length - 1]) > 1e-6) {
        leaderPts.push(leaderPts[0].clone());
    }
    const leader = makePathLeader(leaderPts);
    muteSweep(leader);
    group.add(leader);
    if (mesh) {
        muteSweep(mesh);
        group.add(mesh);
    }
    scene.add(group);
    sweepPreview = group;
}

function clearSweepPreview() {
    if (!sweepPreview) return;
    const group = sweepPreview;
    sweepPreview = null;
    group.traverse((obj) => {
        if (obj.geometry) obj.geometry.dispose();
        if (obj.material) {
            const list = Array.isArray(obj.material) ? obj.material : [obj.material];
            list.forEach((m) => { if (m && m.dispose) m.dispose(); });
        }
    });
    if (group.parent) group.parent.remove(group);
}

function muteSweep(obj) {
    obj.userData.sweepPreview = true;
    obj.raycast = function () {};
}

function makePathLeader(points) {
    const geo = new THREE.BufferGeometry().setFromPoints(points);
    const mat = new THREE.LineBasicMaterial({ color: 0xc45a3a, depthTest: false, transparent: true });
    const line = new THREE.Line(geo, mat);
    line.renderOrder = 6;
    line.frustumCulled = false;
    return line;
}

function sweepRaycast(event) {
    const renderer = app.getRenderer();
    const camera = app.getCamera();
    const rect = renderer.domElement.getBoundingClientRect();
    if (!sweepRay) sweepRay = new THREE.Raycaster();
    sweepRay.setFromCamera(new THREE.Vector2(
        ((event.clientX - rect.left) / rect.width) * 2 - 1,
        -((event.clientY - rect.top) / rect.height) * 2 + 1
    ), camera);
    sweepRay.params.Line2 = { threshold: 8 };
    const objects = [];
    app.getScene().traverse((obj) => {
        if (!obj.userData || obj.userData.sweepPreview || obj.userData.lathePreview || obj.userData.extrudePreview || obj.userData.loftPreview || obj.userData.fillPreview || obj.userData.outlineProxy) return;
        if (obj.userData.sketch && obj.isLine2) objects.push(obj);
    });
    const hits = sweepRay.intersectObjects(objects, false);
    return hits.length ? hits[0].object : null;
}

const LOFT_MAX = 20;
const LOFT_SAMPLES = 24;
let loftEdges = [];
let loftPreview = null;
let loftRay = null;

export function loftOpen() {
    const dialog = document.getElementById('loftDialog');
    return !!(dialog && !dialog.hidden);
}

export function closeLoft(silent) {
    const was = loftOpen();
    loftEdges = [];
    clearLoftPreview();
    const dialog = document.getElementById('loftDialog');
    if (dialog) dialog.hidden = true;
    const btn = document.getElementById('toolLoft');
    if (btn) btn.classList.remove('active');
    const list = document.getElementById('loftList');
    if (list) list.textContent = '';
    if (was && !silent && app && app.setStatus) app.setStatus('Loft canceled.');
}

export function loftClick(event) {
    if (!loftOpen()) return false;
    const canvas = app.getRenderer().domElement;
    if (event.target !== canvas) return false;
    const hit = loftRaycast(event);
    if (hit) applyLoftHit(hit);
    return true;
}

export function loftNoteSelection() {
    if (!loftOpen()) return;
    const list = app.getSelection ? app.getSelection().filter(Boolean) : [];
    if (list.length !== 1) return;
    applyLoftHit(list[0]);
}

function onLoftClick() {
    const tools = document.getElementById('objectTools');
    if (!tools || tools.hidden) return;
    if (loftOpen()) {
        closeLoft();
        return;
    }
    if (latheOpen()) closeLathe(true);
    if (sweepOpen()) closeSweep(true);
    if (fillOpen()) closeFill(true);
    if (app.closeCsg) app.closeCsg(true);
    cancelExtrude(true);
    if (app.detachGizmo) app.detachGizmo();
    loftEdges = [];
    clearLoftPreview();
    document.getElementById('loftDialog').hidden = false;
    document.getElementById('toolLoft').classList.add('active');
    const list = app.getSelection ? app.getSelection().filter(Boolean) : [];
    if (list.length === 1 && app.sketchProfile(list[0])) toggleLoftEdge(list[0], app.sketchProfile(list[0]));
    else refreshLoft();
}

function clearLoftPicks() {
    loftEdges = [];
    refreshLoft();
}

function commitLoft() {
    if (loftEdges.length < 2) return;
    const mesh = buildLoft(loftEdges, false);
    if (!mesh) {
        document.getElementById('loftHint').textContent = 'Those edges cannot be lofted.';
        return;
    }
    closeLoft(true);
    app.addModel(mesh, 'Loft');
    if (app.setStatus) app.setStatus(mesh.name);
}

function applyLoftHit(obj) {
    if (!obj || !obj.userData) return;
    const data = obj.userData;
    if (data.loftPreview || data.sweepPreview || data.lathePreview || data.extrudePreview || data.fillPreview || data.outlineProxy) return;
    const prof = app.sketchProfile(obj);
    if (!prof) {
        document.getElementById('loftHint').textContent = 'Pick an edge to loft.';
        return;
    }
    toggleLoftEdge(obj, prof);
}

function toggleLoftEdge(obj, prof) {
    const index = loftEdges.findIndex((edge) => edge.source === obj);
    if (index >= 0) {
        loftEdges.splice(index, 1);
        refreshLoft();
        return;
    }
    const hint = document.getElementById('loftHint');
    if (loftEdges.length >= LOFT_MAX) {
        if (hint) hint.textContent = 'A loft can use at most 20 edges.';
        return;
    }
    if (loftEdges.length && !!prof.closed !== !!loftEdges[0].closed) {
        if (hint) hint.textContent = loftEdges[0].closed
            ? 'Keep every edge closed.'
            : 'Keep every edge open.';
        return;
    }
    loftEdges.push({
        source: obj,
        name: obj.name || 'Edge',
        points: prof.points.map((p) => p.clone()),
        closed: !!prof.closed
    });
    refreshLoft();
}

function refreshLoft() {
    const hint = document.getElementById('loftHint');
    const create = document.getElementById('loftCreate');
    const list = document.getElementById('loftList');
    if (list) {
        list.textContent = '';
        loftEdges.forEach((edge, i) => {
            const row = document.createElement('button');
            row.type = 'button';
            row.dataset.index = String(i);
            row.textContent = (i + 1) + '  ' + edge.name;
            list.appendChild(row);
        });
    }
    clearLoftPreview();
    let ready = false;
    if (loftEdges.length >= 2) {
        const mesh = buildLoft(loftEdges, true);
        if (mesh) showLoftPreview(mesh);
        ready = !!mesh;
        if (hint) hint.textContent = mesh
            ? 'Create connects these edges in the order shown.'
            : 'Those edges cannot be lofted.';
    } else if (hint) {
        hint.textContent = loftEdges.length
            ? 'Pick the next edge. At least two are required.'
            : 'Pick edges in order. Use at least two, all open or all closed.';
    }
    if (create) create.disabled = !ready;
}

function buildLoft(edges, asPreview) {
    if (!edges || edges.length < 2) return null;
    const closed = !!edges[0].closed;
    const curves = [];
    for (let i = 0; i < edges.length; i++) {
        if (!!edges[i].closed !== closed) return null;
        const clean = cleanCurve(edges[i].points, closed);
        const samples = resampleCurve(clean.points, closed && clean.points.length >= 3, LOFT_SAMPLES);
        if (!samples) return null;
        curves.push(samples);
    }
    const stations = orientProfiles(curves, closed);
    const positions = [];
    const push = (a, b, c) => positions.push(a.x, a.y, a.z, b.x, b.y, b.z, c.x, c.y, c.z);
    let span = 0;
    const count = stations[0].length;
    const add = (a, b, c) => {
        span += b.clone().sub(a).cross(c.clone().sub(a)).length();
        push(a, b, c);
    };
    for (let i = 0; i < stations.length - 1; i++) {
        const a = stations[i];
        const b = stations[i + 1];
        const last = closed ? count : count - 1;
        for (let j = 0; j < last; j++) {
            const j1 = (j + 1) % count;
            add(a[j], a[j1], b[j1]);
            add(a[j], b[j1], b[j]);
        }
    }
    if (closed) {
        capStation(stations[0], push, false);
        capStation(stations[stations.length - 1], push, true);
    }
    if (positions.length < 9 || span < 1e-6) return null;
    const material = new THREE.MeshStandardMaterial({
        color: profileColor(edges[0].source),
        roughness: 0.7,
        metalness: 0.04,
        side: THREE.DoubleSide,
        transparent: !!asPreview,
        opacity: asPreview ? 0.4 : 1,
        depthWrite: !asPreview
    });
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geo.computeVertexNormals();
    const mesh = new THREE.Mesh(geo, material);
    mesh.userData.loft = true;
    if (asPreview) mesh.userData.loftPreview = true;
    recenter(mesh);
    return mesh;
}

function resampleCurve(points, closed, count) {
    const n = points.length;
    const segCount = closed ? n : n - 1;
    if (segCount < 1 || count < 2) return null;
    if (!closed && n < 2) return null;
    if (closed && n < 3) return null;
    const cum = [0];
    for (let i = 0; i < segCount; i++) cum.push(cum[i] + points[i].distanceTo(points[(i + 1) % n]));
    const total = cum[segCount];
    if (!(total > 1e-8)) return null;
    const out = [];
    const steps = closed ? count : count - 1;
    for (let s = 0; s < count; s++) {
        const dist = (closed ? s / count : s / steps) * total;
        let seg = 0;
        while (seg < segCount - 1 && cum[seg + 1] < dist - 1e-10) seg++;
        const span = cum[seg + 1] - cum[seg];
        const t = span > 1e-12 ? (dist - cum[seg]) / span : 0;
        const clamped = Math.min(Math.max(t, 0), 1);
        out.push(points[seg].clone().lerp(points[(seg + 1) % n], clamped));
    }
    return out;
}

function orientProfiles(curves, closed) {
    const out = [curves[0].map((p) => p.clone())];
    for (let i = 1; i < curves.length; i++) {
        const forward = curves[i].map((p) => p.clone());
        const backward = curves[i].map((p) => p.clone()).reverse();
        if (!closed) {
            out.push(matchCost(out[i - 1], forward) <= matchCost(out[i - 1], backward) ? forward : backward);
        } else {
            const a = bestShift(out[i - 1], forward);
            const b = bestShift(out[i - 1], backward);
            out.push(a.cost <= b.cost ? a.points : b.points);
        }
    }
    return out;
}

function matchCost(a, b) {
    let sum = 0;
    const n = Math.min(a.length, b.length);
    for (let i = 0; i < n; i++) sum += a[i].distanceToSquared(b[i]);
    return sum;
}

function bestShift(prev, next) {
    const n = next.length;
    let best = Infinity;
    let shift = 0;
    for (let s = 0; s < n; s++) {
        let cost = 0;
        for (let i = 0; i < n; i++) cost += prev[i].distanceToSquared(next[(i + s) % n]);
        if (cost < best) {
            best = cost;
            shift = s;
        }
    }
    const points = [];
    for (let i = 0; i < n; i++) points.push(next[(i + shift) % n].clone());
    return { cost: best, points: points };
}

function showLoftPreview(mesh) {
    clearLoftPreview();
    const scene = app.getScene();
    if (!scene || !mesh) return;
    muteLoft(mesh);
    mesh.name = 'loft-preview';
    scene.add(mesh);
    loftPreview = mesh;
}

function clearLoftPreview() {
    if (!loftPreview) return;
    const mesh = loftPreview;
    loftPreview = null;
    if (mesh.geometry) mesh.geometry.dispose();
    if (mesh.material && mesh.material.dispose) mesh.material.dispose();
    if (mesh.parent) mesh.parent.remove(mesh);
}

function muteLoft(obj) {
    obj.userData.loftPreview = true;
    obj.raycast = function () {};
}

function loftRaycast(event) {
    const renderer = app.getRenderer();
    const camera = app.getCamera();
    const rect = renderer.domElement.getBoundingClientRect();
    if (!loftRay) loftRay = new THREE.Raycaster();
    loftRay.setFromCamera(new THREE.Vector2(
        ((event.clientX - rect.left) / rect.width) * 2 - 1,
        -((event.clientY - rect.top) / rect.height) * 2 + 1
    ), camera);
    loftRay.params.Line2 = { threshold: 8 };
    const objects = [];
    app.getScene().traverse((obj) => {
        if (!obj.userData || obj.userData.loftPreview || obj.userData.sweepPreview || obj.userData.lathePreview || obj.userData.extrudePreview || obj.userData.fillPreview || obj.userData.outlineProxy) return;
        if (obj.userData.sketch && obj.isLine2) objects.push(obj);
    });
    const hits = loftRay.intersectObjects(objects, false);
    return hits.length ? hits[0].object : null;
}

const FILL_JOIN = 1e-4;
const FILL_SIDE = 8;
let fillEdges = [];
let fillPreview = null;
let fillRay = null;

export function fillOpen() {
    const dialog = document.getElementById('fillDialog');
    return !!(dialog && !dialog.hidden);
}

export function closeFill(silent) {
    const was = fillOpen();
    fillEdges = [];
    clearFillPreview();
    const dialog = document.getElementById('fillDialog');
    if (dialog) dialog.hidden = true;
    const btn = document.getElementById('toolFill');
    if (btn) btn.classList.remove('active');
    const list = document.getElementById('fillList');
    if (list) list.textContent = '';
    if (was && !silent && app && app.setStatus) app.setStatus('Fill canceled.');
}

export function fillClick(event) {
    if (!fillOpen()) return false;
    const canvas = app.getRenderer().domElement;
    if (event.target !== canvas) return false;
    const hit = fillRaycast(event);
    if (!hit) {
        if (!event.shiftKey && app.setSelection) app.setSelection([]);
        return true;
    }
    const cur = app.getSelection ? app.getSelection().filter(Boolean) : [];
    let next;
    if (event.shiftKey) {
        const has = cur.some((obj) => obj === hit);
        next = has ? cur.filter((obj) => obj !== hit) : cur.concat([hit]);
    } else {
        next = [hit];
    }
    if (app.setSelection) app.setSelection(next);
    else refreshFill();
    return true;
}

export function fillNoteSelection() {
    if (!fillOpen()) return;
    refreshFill();
}

function onFillClick() {
    const tools = document.getElementById('objectTools');
    if (!tools || tools.hidden) return;
    if (fillOpen()) {
        closeFill();
        return;
    }
    if (latheOpen()) closeLathe(true);
    if (sweepOpen()) closeSweep(true);
    if (loftOpen()) closeLoft(true);
    if (app.closeCsg) app.closeCsg(true);
    cancelExtrude(true);
    if (app.detachGizmo) app.detachGizmo();
    document.getElementById('fillDialog').hidden = false;
    document.getElementById('toolFill').classList.add('active');
    refreshFill();
}

function clearFillPicks() {
    if (app.setSelection) app.setSelection([]);
    else {
        fillEdges = [];
        refreshFill();
    }
}

function commitFill() {
    const built = buildFill(fillEdges, false);
    if (!built || !built.mesh) {
        const hint = document.getElementById('fillHint');
        if (hint) hint.textContent = (built && built.error) || 'That path has no area.';
        return;
    }
    const mesh = built.mesh;
    closeFill(true);
    app.addModel(mesh, 'Fill');
    if (app.setStatus) app.setStatus(mesh.name);
}

function refreshFill() {
    const picked = edgesFromSelection();
    fillEdges = picked.edges;
    const hint = document.getElementById('fillHint');
    const create = document.getElementById('fillCreate');
    const list = document.getElementById('fillList');
    if (list) {
        list.textContent = '';
        fillEdges.forEach((edge, i) => {
            const row = document.createElement('button');
            row.type = 'button';
            row.dataset.index = String(i);
            row.textContent = (i + 1) + '  ' + edge.name;
            list.appendChild(row);
        });
    }
    clearFillPreview();
    let ready = false;
    if (!fillEdges.length) {
        if (hint) hint.textContent = picked.nonEdge
            ? 'Pick edges that form a closed path.'
            : 'Pick one closed edge, or open edges that meet end to end. Shift-click adds edges.';
    } else {
        const built = buildFill(fillEdges, true);
        if (built && built.mesh) {
            showFillPreview(built.mesh);
            ready = true;
            if (hint) hint.textContent = built.nurbs
                ? 'Create fills this path with a NURBS surface.'
                : 'Create fills this closed path.';
        } else if (hint) {
            hint.textContent = (built && built.error) || 'Those edges do not form a closed path.';
        }
    }
    if (create) create.disabled = !ready;
}

function edgesFromSelection() {
    const list = app.getSelection ? app.getSelection().filter(Boolean) : [];
    const edges = [];
    let nonEdge = false;
    list.forEach((obj) => {
        if (!obj.userData || obj.userData.fillPreview || obj.userData.loftPreview || obj.userData.sweepPreview || obj.userData.lathePreview || obj.userData.extrudePreview || obj.userData.outlineProxy) return;
        const prof = app.sketchProfile ? app.sketchProfile(obj) : null;
        if (!prof || !prof.points || prof.points.length < 2) {
            nonEdge = true;
            return;
        }
        edges.push({
            source: obj,
            name: obj.name || 'Edge',
            points: prof.points.map((p) => p.clone()),
            closed: !!prof.closed
        });
    });
    return { edges: edges, nonEdge: nonEdge };
}

function buildFill(edges, asPreview) {
    const loop = fillLoop(edges);
    if (!loop.points) return { error: loop.error || 'Those edges do not form a closed path.' };
    const fit = fitPlane(loop.points);
    if (!fit) return { error: 'That path has no area.' };
    const mesh = fit.planar
        ? triangulateFill(loop.points, fit, edges[0].source, asPreview)
        : nurbsFill(loop.points, edges[0].source, asPreview);
    if (!mesh) return { error: 'That path has no area.' };
    return { mesh: mesh, nurbs: !fit.planar };
}

function fillLoop(edges) {
    if (!edges.length) return { error: 'Pick edges that form a closed path.' };
    const closedCount = edges.reduce((n, edge) => n + (edge.closed ? 1 : 0), 0);
    if (closedCount && edges.length > 1) {
        return { error: 'Use one closed edge, or open edges that meet end to end.' };
    }
    if (closedCount === 1) {
        const clean = cleanCurve(edges[0].points, true);
        if (!clean.closed || clean.points.length < 3) return { error: 'That path has no area.' };
        return { points: clean.points };
    }
    const parts = [];
    for (let i = 0; i < edges.length; i++) {
        const clean = cleanCurve(edges[i].points, false);
        if (clean.closed || clean.points.length < 2) return { error: 'Those edges do not form a closed path.' };
        parts.push(clean.points);
    }
    const used = parts.map(() => false);
    used[0] = true;
    const chain = parts[0].map((p) => p.clone());
    let guard = parts.length + 2;
    while (used.some((flag) => !flag) && guard-- > 0) {
        const tail = chain[chain.length - 1];
        const head = chain[0];
        let best = null;
        for (let i = 0; i < parts.length; i++) {
            if (used[i]) continue;
            const pts = parts[i];
            const start = pts[0];
            const end = pts[pts.length - 1];
            const options = [
                { index: i, dist: start.distanceTo(tail), mode: 'append' },
                { index: i, dist: end.distanceTo(tail), mode: 'appendRev' },
                { index: i, dist: end.distanceTo(head), mode: 'prepend' },
                { index: i, dist: start.distanceTo(head), mode: 'prependRev' }
            ];
            options.forEach((opt) => {
                if (opt.dist <= FILL_JOIN && (!best || opt.dist < best.dist)) best = opt;
            });
        }
        if (!best) return { error: 'Those edges do not form a closed path.' };
        used[best.index] = true;
        const pts = parts[best.index];
        if (best.mode === 'append') {
            for (let k = 1; k < pts.length; k++) chain.push(pts[k].clone());
        } else if (best.mode === 'appendRev') {
            for (let k = pts.length - 2; k >= 0; k--) chain.push(pts[k].clone());
        } else if (best.mode === 'prepend') {
            const extra = [];
            for (let k = 0; k < pts.length - 1; k++) extra.push(pts[k].clone());
            chain.unshift.apply(chain, extra);
        } else {
            const extra = [];
            for (let k = pts.length - 1; k >= 1; k--) extra.push(pts[k].clone());
            chain.unshift.apply(chain, extra);
        }
    }
    if (used.some((flag) => !flag)) return { error: 'Those edges do not form a closed path.' };
    if (chain[0].distanceTo(chain[chain.length - 1]) > FILL_JOIN) {
        return { error: 'Those edges do not form a closed path.' };
    }
    chain.pop();
    const compact = [];
    chain.forEach((p) => {
        if (!compact.length || compact[compact.length - 1].distanceTo(p) > 1e-6) compact.push(p);
    });
    if (compact.length > 1 && compact[0].distanceTo(compact[compact.length - 1]) <= 1e-6) compact.pop();
    if (compact.length < 3) return { error: 'That path has no area.' };
    return { points: compact };
}

function fitPlane(points) {
    const n = new THREE.Vector3();
    for (let i = 0; i < points.length; i++) {
        const a = points[i];
        const b = points[(i + 1) % points.length];
        n.x += (a.y - b.y) * (a.z + b.z);
        n.y += (a.z - b.z) * (a.x + b.x);
        n.z += (a.x - b.x) * (a.y + b.y);
    }
    const area = n.length() * 0.5;
    if (!(area > 1e-8)) return null;
    n.normalize();
    const origin = centroid(points);
    let maxDist = 0;
    let span = 0;
    points.forEach((p) => {
        const d = p.clone().sub(origin);
        maxDist = Math.max(maxDist, Math.abs(d.dot(n)));
        span = Math.max(span, d.length());
    });
    return {
        normal: n,
        origin: origin,
        planar: maxDist <= Math.max(1e-4, span * 1e-4)
    };
}

function triangulateFill(points, fit, source, asPreview) {
    const basis = basisFromAxis(fit.normal);
    const loop = points.slice();
    const flat = loop.map((p) => {
        const d = p.clone().sub(fit.origin);
        return new THREE.Vector2(d.dot(basis.x), d.dot(basis.y));
    });
    if (polygonArea(flat) < 0) {
        flat.reverse();
        loop.reverse();
    }
    let faces = null;
    try {
        faces = THREE.ShapeUtils.triangulateShape(flat, []);
    } catch (err) {
        return null;
    }
    if (!faces || !faces.length) return null;
    const positions = [];
    faces.forEach((face) => {
        const a = loop[face[0]];
        const b = loop[face[1]];
        const c = loop[face[2]];
        if (!a || !b || !c) return;
        positions.push(a.x, a.y, a.z, b.x, b.y, b.z, c.x, c.y, c.z);
    });
    return meshFromPositions(positions, source, asPreview, false);
}

function nurbsFill(points, source, asPreview) {
    const sides = quarterCurves(points, FILL_SIDE);
    if (!sides) return null;
    const n = FILL_SIDE;
    const grid = [];
    const p00 = sides.c0[0];
    const p10 = sides.c0[n - 1];
    const p01 = sides.c1[0];
    const p11 = sides.c1[n - 1];
    for (let i = 0; i < n; i++) {
        const u = i / (n - 1);
        grid[i] = [];
        for (let j = 0; j < n; j++) {
            const v = j / (n - 1);
            const p = new THREE.Vector3();
            p.addScaledVector(sides.c0[i], 1 - v);
            p.addScaledVector(sides.c1[i], v);
            p.addScaledVector(sides.d0[j], 1 - u);
            p.addScaledVector(sides.d1[j], u);
            p.addScaledVector(p00, -(1 - u) * (1 - v));
            p.addScaledVector(p10, -u * (1 - v));
            p.addScaledVector(p01, -(1 - u) * v);
            p.addScaledVector(p11, -u * v);
            grid[i][j] = p;
        }
    }
    for (let i = 0; i < n; i++) {
        grid[i][0].copy(sides.c0[i]);
        grid[i][n - 1].copy(sides.c1[i]);
        grid[0][i].copy(sides.d0[i]);
        grid[n - 1][i].copy(sides.d1[i]);
    }
    let nurbs = null;
    try {
        const knots = clampedKnots(n, 1);
        const control = grid.map((row) => row.map((p) => new THREE.Vector4(p.x, p.y, p.z, 1)));
        nurbs = new NURBSSurface(1, 1, knots, knots, control);
    } catch (err) {
        return null;
    }
    const div = 12;
    const samples = [];
    for (let j = 0; j <= div; j++) {
        const row = [];
        for (let i = 0; i <= div; i++) {
            const p = new THREE.Vector3();
            nurbs.getPoint(i / div, j / div, p);
            if (!isFinite(p.x) || !isFinite(p.y) || !isFinite(p.z)) return null;
            row.push(p);
        }
        samples.push(row);
    }
    const positions = [];
    for (let j = 0; j < div; j++) {
        for (let i = 0; i < div; i++) {
            const a = samples[j][i];
            const b = samples[j][i + 1];
            const c = samples[j + 1][i + 1];
            const d = samples[j + 1][i];
            positions.push(a.x, a.y, a.z, b.x, b.y, b.z, c.x, c.y, c.z);
            positions.push(a.x, a.y, a.z, c.x, c.y, c.z, d.x, d.y, d.z);
        }
    }
    const mesh = meshFromPositions(positions, source, asPreview, true);
    return mesh;
}

function quarterCurves(points, count) {
    const n = points.length;
    if (n < 3 || count < 2) return null;
    const cum = [0];
    for (let i = 0; i < n; i++) cum.push(cum[i] + points[i].distanceTo(points[(i + 1) % n]));
    const total = cum[n];
    if (!(total > 1e-8)) return null;
    const at = (dist) => {
        let d = dist % total;
        if (d < 0) d += total;
        let seg = 0;
        while (seg < n - 1 && cum[seg + 1] < d - 1e-10) seg++;
        const span = cum[seg + 1] - cum[seg];
        const t = span > 1e-12 ? (d - cum[seg]) / span : 0;
        return points[seg].clone().lerp(points[(seg + 1) % n], Math.min(Math.max(t, 0), 1));
    };
    const quarter = (t0, t1) => {
        const out = [];
        for (let i = 0; i < count; i++) {
            const u = i / (count - 1);
            out.push(at(total * (t0 + (t1 - t0) * u)));
        }
        return out;
    };
    const q2 = quarter(0.5, 0.75);
    const q3 = quarter(0.75, 1);
    return {
        c0: quarter(0, 0.25),
        d1: quarter(0.25, 0.5),
        c1: q2.reverse(),
        d0: q3.reverse()
    };
}

function clampedKnots(count, degree) {
    const knots = [];
    for (let i = 0; i <= degree; i++) knots.push(0);
    const spans = count - degree;
    const interior = count - degree - 1;
    for (let k = 1; k <= interior; k++) knots.push(k / spans);
    for (let i = 0; i <= degree; i++) knots.push(1);
    return knots;
}

function meshFromPositions(positions, source, asPreview, nurbs) {
    if (!positions || positions.length < 9) return null;
    let span = 0;
    for (let i = 0; i < positions.length; i += 9) {
        const a = new THREE.Vector3(positions[i], positions[i + 1], positions[i + 2]);
        const b = new THREE.Vector3(positions[i + 3], positions[i + 4], positions[i + 5]);
        const c = new THREE.Vector3(positions[i + 6], positions[i + 7], positions[i + 8]);
        span += b.clone().sub(a).cross(c.clone().sub(a)).length();
    }
    if (span < 1e-6) return null;
    const material = new THREE.MeshStandardMaterial({
        color: profileColor(source),
        roughness: 0.7,
        metalness: 0.04,
        side: THREE.DoubleSide,
        transparent: !!asPreview,
        opacity: asPreview ? 0.4 : 1,
        depthWrite: !asPreview
    });
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geo.computeVertexNormals();
    const mesh = new THREE.Mesh(geo, material);
    mesh.userData.fill = true;
    if (nurbs) mesh.userData.fillNurbs = true;
    if (asPreview) mesh.userData.fillPreview = true;
    recenter(mesh);
    return mesh;
}

function showFillPreview(mesh) {
    clearFillPreview();
    const scene = app.getScene();
    if (!scene || !mesh) return;
    muteFill(mesh);
    mesh.name = 'fill-preview';
    scene.add(mesh);
    fillPreview = mesh;
}

function clearFillPreview() {
    if (!fillPreview) return;
    const mesh = fillPreview;
    fillPreview = null;
    if (mesh.geometry) mesh.geometry.dispose();
    if (mesh.material && mesh.material.dispose) mesh.material.dispose();
    if (mesh.parent) mesh.parent.remove(mesh);
}

function muteFill(obj) {
    obj.userData.fillPreview = true;
    obj.raycast = function () {};
}

function fillRaycast(event) {
    const renderer = app.getRenderer();
    const camera = app.getCamera();
    const rect = renderer.domElement.getBoundingClientRect();
    if (!fillRay) fillRay = new THREE.Raycaster();
    fillRay.setFromCamera(new THREE.Vector2(
        ((event.clientX - rect.left) / rect.width) * 2 - 1,
        -((event.clientY - rect.top) / rect.height) * 2 + 1
    ), camera);
    fillRay.params.Line2 = { threshold: 8 };
    const lines = [];
    const solids = [];
    app.getScene().traverse((obj) => {
        if (!obj.userData || obj.userData.fillPreview || obj.userData.loftPreview || obj.userData.sweepPreview || obj.userData.lathePreview || obj.userData.extrudePreview || obj.userData.outlineProxy) return;
        if (obj.userData.sketch && obj.isLine2) lines.push(obj);
        else if (obj.userData.isModel && (obj.isMesh || obj.isSprite)) solids.push(obj);
    });
    const lineHits = fillRay.intersectObjects(lines, false);
    if (lineHits.length) return lineHits[0].object;
    const solidHits = fillRay.intersectObjects(solids, false);
    return solidHits.length ? solidHits[0].object : null;
}
