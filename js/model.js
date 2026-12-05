import * as THREE from 'three';
import { detachGizmo, eachMaterial, uniqueName } from './common.js';
import { clearPoseHelpers, getPoseModel } from './pose.js';

let app;
let meshOpacity = 1;
let noRepeat = false;
let animState = '';

// deps: getSelected, setSelected, getScene, getMixers, setMixers, setFocusObject,
// onchangeSelected, adaptToModels, refreshTree
export function bindModel(deps) {
    app = deps;
    document.getElementById('Models').addEventListener('change', onSelectModel);
    document.getElementById('modelName').addEventListener('change', applyModelName);
    document.getElementById('modelColor').addEventListener('input', onModelColor);
    document.getElementById('modelOpacity').addEventListener('input', (e) => applyOpacity(e.target.value));
    document.getElementById('modelWire').addEventListener('change', (e) => applyWireframe(e.target.checked));
    document.getElementById('animOnce').addEventListener('change', onAnimOnce);
    document.getElementById('animClip').addEventListener('change', (e) => fadeToAction(e.target.value, 0.5));
}

function onSelectModel() {
    const name = document.getElementById('Models').value;
    const next = app.getScene().getObjectByName(name);
    if (!next) return;
    app.setSelected(next);
    app.onchangeSelected();
}

export function deleteSelected() {
    const selected = app.getSelected();
    if (selected && selected.parent) {
        detachGizmo();
        if (getPoseModel() === selected) clearPoseHelpers();
        const p = selected.parent;
        const select = document.getElementById('Models');
        for (let i = select.options.length - 1; i >= 0; i--) {
            if (select.options[i].value === selected.name) select.remove(i);
        }
        select.selectedIndex = 0;
        app.setMixers(app.getMixers().filter(object => object._root !== selected));
        p.remove(selected);
        app.setSelected(undefined);
        app.setFocusObject(null);
        app.onchangeSelected();
        app.adaptToModels();
    }
}

function firstColorMaterial(obj) {
    let found = null;
    obj.traverse((node) => {
        eachMaterial(node, function (m) {
            if (!found && m.color) found = m;
        });
    });
    return found;
}

export function syncModelPanel() {
    const selected = app.getSelected();
    const nameInput = document.getElementById('modelName');
    const colorInput = document.getElementById('modelColor');
    const opacityInput = document.getElementById('modelOpacity');
    const wireInput = document.getElementById('modelWire');
    const has = !!selected;
    nameInput.disabled = !has;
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
    if (document.activeElement !== nameInput) nameInput.value = selected.name;
    const colorMat = firstColorMaterial(selected);
    document.getElementById('colorRow').hidden = !colorMat;
    document.getElementById('opacityRow').hidden = !colorMat;
    if (colorMat) {
        colorInput.value = '#' + colorMat.color.getHexString();
        const shown = colorMat.userData._savedOpacity !== undefined ? colorMat.userData._savedOpacity : colorMat.opacity;
        opacityInput.value = shown;
        document.getElementById('opacityVal').textContent = Number(shown).toFixed(2);
    }
    wireInput.checked = !!selected.userData.wireframe;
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
    const select = document.getElementById('Models');
    for (const option of select.options) {
        if (option.value === old) {
            option.text = next;
            option.value = next;
        }
    }
    input.value = next;
    app.refreshTree();
}

function onModelColor(e) {
    const selected = app.getSelected();
    if (!selected) return;
    selected.traverse((obj) => {
        if (obj.name === 'joint-marker') return;
        eachMaterial(obj, (m) => { if (m.color) m.color.set(e.target.value); });
    });
}

function applyOpacity(value) {
    const selected = app.getSelected();
    if (!selected) return;
    const v = parseFloat(value);
    if (Number.isNaN(v)) return;
    meshOpacity = v;
    document.getElementById('opacityVal').textContent = v.toFixed(2);
    selected.traverse((obj) => {
        if (obj.name === 'joint-marker') return;
        eachMaterial(obj, (m) => {
            if (m.userData._savedOpacity !== undefined) m.userData._savedOpacity = v;
            m.opacity = v;
            m.transparent = v <= 0.99;
            m.needsUpdate = true;
        });
    });
}

function applyWireframe(on) {
    const selected = app.getSelected();
    if (!selected) return;
    selected.userData.wireframe = on;
    selected.traverse((obj) => {
        if (!obj.isMesh || obj.name === 'joint-marker') return;
        eachMaterial(obj, (m) => { m.wireframe = on; });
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
