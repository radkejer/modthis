import * as THREE from 'three';

let app;

// deps: getScene, getBox, setBox, bboxVisible, getTransformControls
export function bindCommon(deps) {
    app = deps;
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
    var elements = document.getElementById('Models').options;
    for (var i = 0; i < elements.length; i++) {
        elements[i].selected = elements[i].value === name;
    }
}

export function showBox(obj, color) {
    const scene = app.getScene();
    let box = app.getBox();
    if (box) scene.remove(box);
    box = undefined;
    if (!obj) {
        app.setBox(undefined);
        return;
    }
    box = new THREE.BoxHelper(obj, color);
    box.visible = app.bboxVisible();
    scene.add(box);
    app.setBox(box);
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
        scene.children.forEach((obj) => {
            if (obj.userData && obj.userData.isModel && obj !== except) used.add(obj.name);
        });
    }
    if (!used.has(base)) return base;
    let n = 2;
    while (used.has(base + ' ' + n)) n++;
    return base + ' ' + n;
}
