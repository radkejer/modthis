import * as THREE from 'three';

const UNIT_TO_METERS = { m: 1, mm: 0.001, cm: 0.01, ft: 0.3048, in: 0.0254 };
const UNIT_INSUNITS = { in: 1, ft: 2, mm: 4, cm: 5, m: 6 };

let app;
let displayUnit = 'm';
let autoscaleIO = true;

// deps: getScene, getBox, setBox, bboxVisible, getTransformControls
export function bindCommon(deps) {
    app = deps;
}

export function getDisplayUnit() {
    return displayUnit;
}

export function setDisplayUnit(unit) {
    if (!UNIT_TO_METERS[unit]) return unitToMeters();
    const previous = unitToMeters();
    displayUnit = unit;
    return previous;
}

export function unitToMeters() {
    return UNIT_TO_METERS[displayUnit] || 1;
}

export function displayUnitInsunits() {
    return UNIT_INSUNITS[displayUnit] || 6;
}

export function autoscaleEnabled() {
    return autoscaleIO;
}

export function setAutoscaleEnabled(on) {
    autoscaleIO = !!on;
}

export function fileScaleToMeters() {
    return autoscaleIO ? unitToMeters() : 1;
}

export function metersToFileScale() {
    const factor = fileScaleToMeters();
    return factor > 0 ? 1 / factor : 1;
}

export function formatSceneLength(meters) {
    if (!Number.isFinite(meters)) return '—';
    if (Math.abs(meters) < 1e-9) meters = 0;
    const n = meters / unitToMeters();
    if (n === 0) return '0.000';
    const a = Math.abs(n);
    if (a < 1e-3 || a >= 1e6) return n.toExponential(2);
    return n.toFixed(3);
}

export function formatSceneVec(v) {
    return 'X ' + formatSceneLength(v.x) + '   Y ' + formatSceneLength(v.y) + '   Z ' + formatSceneLength(v.z) + ' ' + displayUnit;
}

export function eachMaterial(obj, fn) {
    if (!obj || obj.material == undefined) return;
    const list = Array.isArray(obj.material) ? obj.material : [obj.material];
    for (let i = 0; i < list.length; i++) fn(list[i]);
}

export function modelRootOf(obj) {
    let p = obj;
    let model = null;
    while (p) {
        if (p.userData && p.userData.isModel) model = p;
        p = p.parent;
    }
    return model;
}

export function syncModelSelection(name) {
    const select = document.getElementById('Models');
    if (!select) return;
    const elements = select.options;
    for (let i = 0; i < elements.length; i++) {
        elements[i].selected = elements[i].value === name;
    }
}

export function showBox(obj, color) {
    showSelection(obj ? [obj] : [], color);
}

export function showSelection(objects) {
    const scene = app.getScene();
    const box = app.getBox();
    if (box && scene) scene.remove(box);
    app.setBox(undefined);
    if (app.setOutline) app.setOutline((objects || []).filter(Boolean));
}

export function highlightXform(mode) {
    const transformControls = app.getTransformControls();
    const on = mode && transformControls && transformControls.object;
    document.getElementById('toolMove').classList.toggle('active', on && mode === 'translate');
    document.getElementById('toolRotate').classList.toggle('active', on && mode === 'rotate');
    document.getElementById('toolScale').classList.toggle('active', on && mode === 'scale');
}

export function detachGizmo() {
    const transformControls = app.getTransformControls();
    if (transformControls) transformControls.detach();
    highlightXform(null);
}

export function uniqueName(base, except) {
    const used = new Set();
    const scene = app.getScene();
    if (scene) {
        scene.traverse((obj) => {
            if (obj.userData && obj.userData.isModel && obj !== except) used.add(obj.name);
        });
    }
    if (!used.has(base)) return base;
    let n = 2;
    while (used.has(base + ' ' + n)) n++;
    return base + ' ' + n;
}
