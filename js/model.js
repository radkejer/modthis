import * as THREE from 'three';
import { detachGizmo, eachMaterial, uniqueName } from './common.js?v=10';
import { clearPoseHelpers, getPoseModel } from './pose.js?v=10';

let app;
let meshOpacity = 1;
let noRepeat = false;
let animState = '';

const PRIMITIVES = {
    plane: 'Plane',
    box: 'Box',
    sphere: 'Sphere',
    icosahedron: 'Icosahedron',
    cylinder: 'Cylinder',
    cone: 'Cone',
    torus: 'Torus',
    tetrahedron: 'Tetrahedron'
};
const _normal = new THREE.Vector3();
const _yAxis = new THREE.Vector3(0, 1, 0);

// deps: getSelected, setSelected, getScene, getMixers, setMixers, setFocusObject,
// onchangeSelected, adaptToModels, refreshTree, forgetSketch, refreshSketchHosts,
// addModel, getUp, getPlacementTarget
export function bindModel(deps) {
    app = deps;
    document.getElementById('modelName').addEventListener('change', applyModelName);
    document.getElementById('modelColor').addEventListener('input', onModelColor);
    document.getElementById('modelOpacity').addEventListener('input', (e) => applyOpacity(e.target.value));
    document.getElementById('modelWire').addEventListener('change', (e) => applyWireframe(e.target.checked));
    document.getElementById('animOnce').addEventListener('change', onAnimOnce);
    document.getElementById('animClip').addEventListener('change', (e) => fadeToAction(e.target.value, 0.5));
    const tools = document.getElementById('objectTools');
    const primSlot = document.getElementById('primSlot');
    const primBtn = document.getElementById('primBtn');
    const primMenu = document.getElementById('primMenu');
    const openPrimMenu = () => {
        primMenu.hidden = false;
        primBtn.setAttribute('aria-expanded', 'true');
    };
    const closePrimMenu = () => {
        primMenu.hidden = true;
        primBtn.setAttribute('aria-expanded', 'false');
    };
    primSlot.addEventListener('pointerenter', openPrimMenu);
    primSlot.addEventListener('focusin', openPrimMenu);
    primSlot.addEventListener('pointerleave', closePrimMenu);
    primSlot.addEventListener('focusout', (e) => {
        if (!primSlot.contains(e.relatedTarget)) closePrimMenu();
    });
    primBtn.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') {
            e.stopPropagation();
            closePrimMenu();
            primBtn.blur();
        }
    });
    tools.addEventListener('click', (e) => {
        const btn = e.target.closest('[data-primitive]');
        if (!btn || tools.hidden) return;
        addPrimitive(btn.dataset.primitive);
        closePrimMenu();
    });
    document.getElementById('toolGroup').addEventListener('click', groupSelection);
}

function workNormal(target) {
    const up = app.getUp ? app.getUp() : null;
    if (up) target.set(up[0] || 0, up[1] || 0, up[2] || 0);
    else target.set(0, 1, 0);
    if (target.lengthSq() < 1e-12) target.set(0, 1, 0);
    return target.normalize();
}

function primitiveGeometry(kind) {
    switch (kind) {
        case 'plane': {
            const geo = new THREE.PlaneGeometry(2, 2);
            geo.rotateX(-Math.PI / 2);
            return geo;
        }
        case 'box':
            return new THREE.BoxGeometry(1, 1, 1);
        case 'sphere':
            return new THREE.SphereGeometry(0.5, 32, 16);
        case 'icosahedron':
            return new THREE.IcosahedronGeometry(0.5, 0);
        case 'cylinder':
            return new THREE.CylinderGeometry(0.5, 0.5, 1, 32);
        case 'cone':
            return new THREE.ConeGeometry(0.5, 1, 32);
        case 'torus': {
            const geo = new THREE.TorusGeometry(0.4, 0.15, 16, 40);
            geo.rotateX(Math.PI / 2);
            return geo;
        }
        case 'tetrahedron':
            return new THREE.TetrahedronGeometry(0.5, 0);
        default:
            return null;
    }
}

function groupSelection() {
    if (app.releaseSelectionPivot) app.releaseSelectionPivot();
    const live = app.getSelection ? app.getSelection() : [];
    const list = live.filter(obj => obj && obj.userData && obj.userData.isModel);
    const roots = list.filter(obj => {
        let parent = obj.parent;
        while (parent) {
            if (list.indexOf(parent) >= 0) return false;
            parent = parent.parent;
        }
        return true;
    });
    if (!roots.length) {
        if (app.setStatus) app.setStatus('Select objects to group.');
        return;
    }
    const group = new THREE.Group();
    group.userData.group = true;
    roots.forEach(obj => group.attach(obj));
    app.addModel(group, 'Group');
}

function addPrimitive(kind) {
    const geo = primitiveGeometry(kind);
    if (!geo || !app.addModel) return;
    const material = new THREE.MeshStandardMaterial({
        color: 0xb7c0c4,
        roughness: 0.7,
        metalness: 0.04,
        side: kind === 'plane' ? THREE.DoubleSide : THREE.FrontSide
    });
    const mesh = new THREE.Mesh(geo, material);
    mesh.userData.primitive = kind;
    geo.computeBoundingBox();
    const lift = -geo.boundingBox.min.y;
    workNormal(_normal);
    mesh.quaternion.setFromUnitVectors(_yAxis, _normal);
    const target = app.getPlacementTarget ? app.getPlacementTarget() : new THREE.Vector3();
    mesh.position.copy(target).addScaledVector(_normal, isFinite(lift) ? lift : 0);
    app.addModel(mesh, PRIMITIVES[kind] || 'Primitive');
}

function editTargets() {
    const list = app.getSelection ? app.getSelection() : null;
    if (list && list.length) return list.filter(Boolean);
    const selected = app.getSelected();
    return selected ? [selected] : [];
}

export function deleteSelected() {
    const list = editTargets().slice();
    if (!list.length) return;
    if (app.releaseSelectionPivot) app.releaseSelectionPivot();
    detachGizmo();
    list.forEach((obj) => {
        if (getPoseModel() === obj) clearPoseHelpers();
        if (obj.userData && obj.userData.isModel) {
            app.setMixers(app.getMixers().filter(object => object._root !== obj));
        }
        const sketches = [];
        obj.traverse((node) => {
            if (!node.userData || !node.userData.sketch) return;
            if (node.parent && node.parent.userData && node.parent.userData.sketch) return;
            sketches.push(node);
        });
        sketches.forEach((node) => { if (app.forgetSketch) app.forgetSketch(node); });
        if (obj.parent) obj.parent.remove(obj);
    });
    if (app.setSelection) app.setSelection([]);
    else {
        app.setSelected(undefined);
        app.setFocusObject(null);
        app.onchangeSelected();
    }
    app.adaptToModels();
}

function firstColorMaterial(obj) {
    let found = null;
    let sketchFound = null;
    obj.traverse((node) => {
        const sketch = node.userData && node.userData.sketch;
        eachMaterial(node, function (m) {
            if (!m.color) return;
            if (sketch) {
                if (!sketchFound) sketchFound = m;
            } else if (!found) found = m;
        });
    });
    return found || sketchFound;
}

export function syncModelPanel() {
    const targets = editTargets();
    const selected = targets[0];
    const nameInput = document.getElementById('modelName');
    const colorInput = document.getElementById('modelColor');
    const opacityInput = document.getElementById('modelOpacity');
    const wireInput = document.getElementById('modelWire');
    const has = targets.length > 0;
    const single = targets.length === 1;
    nameInput.disabled = !single;
    colorInput.disabled = !has;
    opacityInput.disabled = !has;
    wireInput.disabled = !has;
    if (!has) {
        nameInput.value = '';
        document.getElementById('animBlock').hidden = true;
        document.getElementById('colorRow').hidden = false;
        document.getElementById('opacityRow').hidden = false;
        return;
    }
    if (document.activeElement !== nameInput) nameInput.value = single ? selected.name : '';
    let colorMat = null;
    for (let i = 0; i < targets.length && !colorMat; i++) colorMat = firstColorMaterial(targets[i]);
    document.getElementById('colorRow').hidden = !colorMat;
    document.getElementById('opacityRow').hidden = !colorMat;
    if (colorMat) {
        colorInput.value = '#' + colorMat.color.getHexString();
        const shown = colorMat.userData._savedOpacity !== undefined ? colorMat.userData._savedOpacity : colorMat.opacity;
        opacityInput.value = shown;
        document.getElementById('opacityVal').textContent = Number(shown).toFixed(2);
    }
    const wires = targets.map((obj) => !!(obj.userData && obj.userData.wireframe));
    wireInput.indeterminate = wires.some(Boolean) && !wires.every(Boolean);
    wireInput.checked = wires.every(Boolean);
    const animBlock = document.getElementById('animBlock');
    const clip = document.getElementById('animClip');
    if (selected.states && selected.states.length) {
        animBlock.hidden = false;
        clip.innerHTML = '';
        selected.states.forEach((s) => {
            const opt = document.createElement('option');
            opt.value = s;
            opt.textContent = s;
            clip.appendChild(opt);
        });
        const active = selected.activeAction && selected.activeAction.getClip ? selected.activeAction.getClip().name : selected.states[0];
        clip.value = active;
        animState = active;
        document.getElementById('animOnce').checked = !!noRepeat;
    } else {
        animBlock.hidden = true;
    }
}

function applyModelName() {
    if (editTargets().length !== 1) return;
    const selected = app.getSelected();
    if (!selected) return;
    const input = document.getElementById('modelName');
    const raw = input.value.trim();
    if (!raw) {
        input.value = selected.name;
        return;
    }
    const next = uniqueName(raw, selected);
    const old = selected.name;
    if (next === old) {
        input.value = next;
        return;
    }
    selected.name = next;
    input.value = next;
    if (app.refreshSketchHosts) app.refreshSketchHosts();
    app.refreshTree();
}

function paintTargets(fn) {
    editTargets().forEach((selected) => {
        selected.traverse((obj) => {
            if (obj.name === 'joint-marker') return;
            eachMaterial(obj, fn);
        });
    });
}

function onModelColor(e) {
    if (!editTargets().length) return;
    paintTargets((m) => { if (m.color) m.color.set(e.target.value); });
}

function applyOpacity(value) {
    if (!editTargets().length) return;
    const v = parseFloat(value);
    if (Number.isNaN(v)) return;
    meshOpacity = v;
    document.getElementById('opacityVal').textContent = v.toFixed(2);
    paintTargets((m) => {
        if (m.userData._savedOpacity !== undefined) m.userData._savedOpacity = v;
        m.opacity = v;
        m.transparent = v <= 0.99;
        m.needsUpdate = true;
    });
}

function applyWireframe(on) {
    const targets = editTargets();
    if (!targets.length) return;
    targets.forEach((selected) => {
        selected.userData.wireframe = on;
        selected.traverse((obj) => {
            if (obj.name === 'joint-marker') return;
            eachMaterial(obj, (m) => {
                if ('wireframe' in m) m.wireframe = on;
            });
        });
    });
}

function onAnimOnce() {
    noRepeat = document.getElementById('animOnce').checked;
    const selected = app.getSelected();
    if (!selected || !selected.activeAction) return;
    if (noRepeat) {
        selected.activeAction.clampWhenFinished = true;
        selected.activeAction.loop = THREE.LoopOnce;
    } else {
        selected.activeAction.paused = false;
        selected.activeAction.clampWhenFinished = false;
        selected.activeAction.loop = THREE.LoopRepeat;
    }
}

export function animationSetup(model, animations) {
    animations = animations || [];
    model.states = [];
    model.actions = {};
    if (animations.length === 0) return;
    model.mixer = new THREE.AnimationMixer(model);
    app.getMixers().push(model.mixer);
    for (let i = 0; i < animations.length; i++) {
        model.states.push(animations[i].name);
        const clip = animations[i];
        const action = model.mixer.clipAction(clip);
        model.actions[clip.name] = action;
        if (noRepeat) {
            action.clampWhenFinished = true;
            action.loop = THREE.LoopOnce;
        } else {
            action.clampWhenFinished = false;
            action.paused = false;
            action.loop = THREE.LoopRepeat;
        }
    }
    model.activeAction = model.actions[model.states[0]];
    model.activeAction.play();
}

function fadeToAction(name, duration) {
    const selected = app.getSelected();
    if (!selected || !selected.actions || !selected.actions[name]) return;
    selected.previousAction = selected.activeAction;
    selected.activeAction = selected.actions[name];
    animState = name;
    if (noRepeat) {
        selected.activeAction.clampWhenFinished = true;
        selected.activeAction.loop = THREE.LoopOnce;
    } else {
        selected.activeAction.clampWhenFinished = false;
        selected.activeAction.paused = false;
        selected.activeAction.loop = THREE.LoopRepeat;
    }
    if (selected.previousAction && selected.previousAction !== selected.activeAction) {
        selected.previousAction.fadeOut(duration);
    }
    selected.activeAction
        .reset()
        .setEffectiveTimeScale(1)
        .setEffectiveWeight(1)
        .fadeIn(duration)
        .play();
}
