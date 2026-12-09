import * as THREE from 'three';
import { detachGizmo, eachMaterial, modelRootOf, showBox, syncModelSelection } from './common.js?v=10';

const _wp1 = new THREE.Vector3();
const _wp2 = new THREE.Vector3();

let app;
let poseModel = null;
let joints = [];
let selectedJoint = null;
let hierarchyHelper = null;
let suppressJointSliders = false;

// deps: getSelected, setSelected, getScene, getMixers, setStatus, refreshTree,
// onchangeSelected, setFocusObject, getBox, vertexSnapEnabled, updateVertexSnap,
// getTransformControls
export function bindPose(deps) {
    app = deps;
    document.getElementById('boneSelect').addEventListener('change', onBoneSelect);
    document.getElementById('resetJoint').addEventListener('click', resetJoint);
    document.getElementById('resetAll').addEventListener('click', resetAllJoints);
    linkRotation('rotX', 'rotXNum');
    linkRotation('rotY', 'rotYNum');
    linkRotation('rotZ', 'rotZNum');
}

export function getSelectedJoint() {
    return selectedJoint;
}

export function getPoseModel() {
    return poseModel;
}

export function updatePoseHelpers() {
    if (hierarchyHelper && hierarchyHelper.userData.update) hierarchyHelper.userData.update();
}

export function appendPoseMarkers(objects) {
    joints.forEach(joint => {
        const marker = joint.children.find(c => c.name === 'joint-marker');
        if (marker) objects.push(marker);
    });
}

export function poseTreePick(obj, model) {
    let joint = joints.includes(obj) ? obj : null;
    if (!joint) {
        let p = obj;
        while (p && p !== model) {
            if (joints.includes(p)) { joint = p; break; }
            p = p.parent;
        }
    }
    if (!joint) return false;
    selectJoint(joint);
    return true;
}

export function pickPose(hit) {
    const model = modelRootOf(hit);
    if (!model) return;
    if (model !== app.getSelected()) {
        app.setSelected(model);
        syncModelSelection(model.name);
        app.onchangeSelected();
    }
    let joint = null;
    if (hit.name === 'joint-marker') joint = hit.parent;
    else {
        let p = hit;
        while (p && p !== model) {
            if (joints.includes(p)) { joint = p; break; }
            p = p.parent;
        }
    }
    if (joint) selectJoint(joint);
}

export function clearPoseHelpers() {
    if (poseModel) {
        setPoseOpacity(poseModel, false);
        removeMarkers(poseModel);
        poseModel.traverse(obj => {
            if (obj.isSkinnedMesh && obj.userData.savedFrustumCulled !== undefined) {
                obj.frustumCulled = obj.userData.savedFrustumCulled;
                delete obj.userData.savedFrustumCulled;
            }
        });
    }
    if (hierarchyHelper) {
        app.getScene().remove(hierarchyHelper);
        hierarchyHelper.traverse(obj => {
            if (obj.geometry) obj.geometry.dispose();
            if (obj.material) obj.material.dispose();
        });
        hierarchyHelper = null;
    }
    joints = [];
    selectedJoint = null;
    poseModel = null;
    const boneSelect = document.getElementById('boneSelect');
    boneSelect.innerHTML = '<option value="">No joints</option>';
    document.getElementById('rotationPanel').style.display = 'none';
}

export function rebuildPoseFor(model) {
    clearPoseHelpers();
    if (!model) return;
    poseModel = model;
    setPoseOpacity(model, true);
    stopModelAnimation(model);
    model.traverse(obj => {
        if (obj.isSkinnedMesh) {
            if (obj.userData.savedFrustumCulled === undefined) obj.userData.savedFrustumCulled = obj.frustumCulled;
            obj.frustumCulled = false;
        }
    });
    model.updateMatrixWorld(true);
    joints = collectJoints(model);
    joints.forEach(captureRestPose);
    const boneSelect = document.getElementById('boneSelect');
    boneSelect.innerHTML = '';
    if (!joints.length) {
        boneSelect.innerHTML = '<option value="">No joints in this model</option>';
        app.setStatus('No joint nodes. Pose mode rotates empties and bones, not the mesh itself.');
        app.refreshTree();
        return;
    }
    const placeholder = document.createElement('option');
    placeholder.value = '';
    placeholder.textContent = 'Select a joint';
    boneSelect.appendChild(placeholder);
    joints.forEach((joint, i) => {
        const opt = document.createElement('option');
        opt.value = String(i);
        opt.textContent = joint.name || ('Joint ' + i);
        boneSelect.appendChild(opt);
    });
    const bb = new THREE.Box3().setFromObject(model);
    const dim = Math.max(bb.getSize(new THREE.Vector3()).length(), 0.001);
    hierarchyHelper = buildHierarchyHelper(model, joints, dim * 0.02);
    app.getScene().add(hierarchyHelper);
    app.setStatus('Pose: ' + joints.length + ' joints in ' + model.name);
    app.refreshTree();
}

export function syncSlidersFromJoint() {
    if (!selectedJoint || !selectedJoint.userData.restCaptured) return;
    const rest = selectedJoint.userData.restQuaternion;
    const delta = rest.clone().invert().multiply(selectedJoint.quaternion);
    const e = new THREE.Euler().setFromQuaternion(delta, 'XYZ');
    const toDeg = (r) => Math.round(THREE.MathUtils.radToDeg(r));
    suppressJointSliders = true;
    setSlider('rotX', 'rotXNum', toDeg(e.x));
    setSlider('rotY', 'rotYNum', toDeg(e.y));
    setSlider('rotZ', 'rotZNum', toDeg(e.z));
    suppressJointSliders = false;
}

function collectJoints(model) {
    const list = [];
    model.traverse(obj => {
        if (obj === model) return;
        if (obj.isMesh || obj.isLight || obj.isCamera) return;
        if (obj.name === 'joint-marker' || obj.name === 'HierarchyHelper') return;
        list.push(obj);
    });
    list.sort((a, b) => (a.name || '').localeCompare(b.name || ''));
    return list;
}

function stopModelAnimation(model) {
    app.getMixers().forEach(mixer => {
        let root = mixer._root;
        while (root) {
            if (root === model) {
                mixer.stopAllAction();
                return;
            }
            root = root.parent;
        }
    });
}

function removeMarkers(model) {
    if (!model) return;
    const found = [];
    model.traverse(obj => { if (obj.name === 'joint-marker') found.push(obj); });
    found.forEach(obj => {
        if (obj.parent) obj.parent.remove(obj);
        if (obj.geometry) obj.geometry.dispose();
        if (obj.material) obj.material.dispose();
    });
}

function buildHierarchyHelper(model, jointList, radius) {
    const group = new THREE.Group();
    group.name = 'HierarchyHelper';
    jointList.forEach(joint => {
        const sphere = new THREE.Mesh(
            new THREE.SphereGeometry(radius, 10, 10),
            new THREE.MeshBasicMaterial({ color: 0xff6600, depthTest: false })
        );
        sphere.name = 'joint-marker';
        sphere.renderOrder = 2;
        joint.add(sphere);
    });
    const lineGeo = new THREE.BufferGeometry();
    const positions = new Float32Array(Math.max(jointList.length, 1) * 2 * 3);
    lineGeo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    const lines = new THREE.LineSegments(lineGeo, new THREE.LineBasicMaterial({ color: 0x0066ff }));
    group.add(lines);
    const jointSet = new Set(jointList);
    group.userData.update = function () {
        let count = 0;
        const pos = lines.geometry.attributes.position.array;
        jointList.forEach(joint => {
            if (!joint.parent) return;
            if (joint.parent !== model && !jointSet.has(joint.parent)) return;
            joint.parent.getWorldPosition(_wp1);
            joint.getWorldPosition(_wp2);
            pos[count++] = _wp1.x; pos[count++] = _wp1.y; pos[count++] = _wp1.z;
            pos[count++] = _wp2.x; pos[count++] = _wp2.y; pos[count++] = _wp2.z;
        });
        lines.geometry.attributes.position.needsUpdate = true;
        lines.geometry.setDrawRange(0, count / 3);
    };
    group.userData.update();
    return group;
}

function setPoseOpacity(model, on) {
    model.traverse(obj => {
        if (!obj.isMesh || obj.name === 'joint-marker') return;
        eachMaterial(obj, m => {
            if (on) {
                if (m.userData._savedOpacity === undefined) {
                    m.userData._savedOpacity = m.opacity;
                    m.userData._savedTransparent = m.transparent;
                }
                m.transparent = true;
                m.opacity = 0.45;
            } else if (m.userData._savedOpacity !== undefined) {
                m.opacity = m.userData._savedOpacity;
                m.transparent = m.userData._savedTransparent;
                delete m.userData._savedOpacity;
                delete m.userData._savedTransparent;
            }
            m.needsUpdate = true;
        });
    });
}

function onBoneSelect() {
    const value = document.getElementById('boneSelect').value;
    if (value === '') {
        selectedJoint = null;
        document.getElementById('rotationPanel').style.display = 'none';
        app.setFocusObject(app.getSelected());
        if (app.getSelected()) showBox(app.getSelected(), 0xff0000);
        app.refreshTree();
        return;
    }
    selectJoint(joints[Number(value)]);
}

function selectJoint(joint) {
    if (!joint) return;
    selectedJoint = joint;
    const idx = joints.indexOf(joint);
    document.getElementById('boneSelect').value = String(idx);
    document.getElementById('rotationPanel').style.display = 'block';
    joints.forEach(j => {
        const marker = j.children.find(c => c.name === 'joint-marker');
        if (marker) marker.material.color.set(j === joint ? 0x00cc44 : 0xff6600);
    });
    syncSlidersFromJoint();
    app.setFocusObject(joint);
    showBox(joint, 0x00aa00);
    const transformControls = app.getTransformControls();
    if (transformControls && transformControls.object && transformControls.object !== joint) {
        detachGizmo();
    }
    app.setStatus((joint.name || 'Joint') + ' [' + joint.type + ']');
    app.refreshTree();
}

function setSlider(rangeId, numId, value) {
    document.getElementById(rangeId).value = value;
    document.getElementById(numId).value = value;
}

function captureRestPose(joint) {
    if (joint.userData.restCaptured) return;
    joint.updateMatrix();
    joint.userData.restPosition = joint.position.clone();
    joint.userData.restQuaternion = joint.quaternion.clone();
    joint.userData.restScale = joint.scale.clone();
    joint.userData.restCaptured = true;
}

function restoreRestPose(joint) {
    const data = joint.userData;
    if (!data.restCaptured) return;
    joint.position.copy(data.restPosition);
    joint.quaternion.copy(data.restQuaternion);
    joint.scale.copy(data.restScale);
    joint.updateMatrix();
    joint.matrixWorldNeedsUpdate = true;
}

function applyJointRotation() {
    if (suppressJointSliders || !selectedJoint || !selectedJoint.userData.restCaptured) return;
    const x = THREE.MathUtils.degToRad(parseFloat(document.getElementById('rotX').value));
    const y = THREE.MathUtils.degToRad(parseFloat(document.getElementById('rotY').value));
    const z = THREE.MathUtils.degToRad(parseFloat(document.getElementById('rotZ').value));
    if ([x, y, z].some(v => Number.isNaN(v))) return;
    const data = selectedJoint.userData;
    const offset = new THREE.Quaternion().setFromEuler(new THREE.Euler(x, y, z, 'XYZ'));
    selectedJoint.position.copy(data.restPosition);
    selectedJoint.scale.copy(data.restScale);
    selectedJoint.quaternion.copy(data.restQuaternion).multiply(offset);
    selectedJoint.updateMatrix();
    const box = app.getBox();
    if (box) box.update();
    if (app.vertexSnapEnabled()) app.updateVertexSnap();
}

function linkRotation(rangeId, numId) {
    const slider = document.getElementById(rangeId);
    const num = document.getElementById(numId);
    slider.addEventListener('input', () => { num.value = slider.value; applyJointRotation(); });
    num.addEventListener('input', () => { slider.value = num.value; applyJointRotation(); });
}

function resetJoint() {
    if (!selectedJoint) return;
    restoreRestPose(selectedJoint);
    suppressJointSliders = true;
    setSlider('rotX', 'rotXNum', 0);
    setSlider('rotY', 'rotYNum', 0);
    setSlider('rotZ', 'rotZNum', 0);
    suppressJointSliders = false;
    const box = app.getBox();
    if (box) box.update();
}

function resetAllJoints() {
    joints.forEach(restoreRestPose);
    if (selectedJoint) {
        suppressJointSliders = true;
        setSlider('rotX', 'rotXNum', 0);
        setSlider('rotY', 'rotYNum', 0);
        setSlider('rotZ', 'rotZNum', 0);
        suppressJointSliders = false;
    }
    const box = app.getBox();
    if (box) box.update();
}
