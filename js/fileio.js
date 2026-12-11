import * as THREE from 'three';
import { GLTFExporter } from 'three/addons/exporters/GLTFExporter.js';
import { OBJExporter } from 'three/addons/exporters/OBJExporter.js';
import { STLExporter } from 'three/addons/exporters/STLExporter.js';
import { clone as cloneSkinned } from 'three/addons/utils/SkeletonUtils.js';
import { FBXLoader } from 'three/addons/loaders/FBXLoader.js';
import { OBJLoader } from 'three/addons/loaders/OBJLoader.js';
import { VRMLLoader } from 'three/addons/loaders/VRMLLoader.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { ColladaLoader } from 'three/addons/loaders/ColladaLoader.js';
import { BVHLoader } from 'three/addons/loaders/BVHLoader.js';
import { GCodeLoader } from 'three/addons/loaders/GCodeLoader.js';
import { STLLoader } from 'three/addons/loaders/STLLoader.js';
import { TDSLoader } from 'three/addons/loaders/TDSLoader.js';
import { autoscaleEnabled, displayUnitInsunits, fileScaleToMeters, metersToFileScale, setAutoscaleEnabled } from './common.js?v=10';
import { importSketchSnapshot, sketchExportLines, sketchSnapshot } from './sketch.js?v=16';

const EXPORT_EXT = { gltf: '.gltf', glb: '.glb', obj: '.obj', stl: '.stl', dxf: '.dxf' };
const DXF_INT_CODES = new Set([62, 66, 70, 72, 73, 90]);
const LINE_TEMPLATE = [-1, 2, 0, 1, 2, 0, -1, 1, 0, 1, 1, 0];
const _bakeV = new THREE.Vector3();
const _rel = new THREE.Matrix4();

let app;
let exportNameLock = false;
let link;

// deps: getSelected, getSelection, getScene, setStatus, closeMenus, addModel, animationSetup
export function bindFileIO(deps) {
    app = deps;

    link = document.createElement('a');
    link.style.display = 'none';
    document.body.appendChild(link);

    document.getElementById('menuImport').addEventListener('click', () => {
        app.closeMenus();
        document.getElementById('fileInput').click();
    });
    document.getElementById('menuExport').addEventListener('click', openExportDialog);
    document.getElementById('exportCancel').addEventListener('click', closeExportDialog);
    document.getElementById('exportConfirm').addEventListener('click', confirmExport);
    document.getElementById('exportDialog').addEventListener('click', (e) => {
        if (e.target.id === 'exportDialog') closeExportDialog();
    });
    document.getElementById('exportDialog').addEventListener('keydown', (e) => {
        if (e.key === 'Enter' && e.target.id !== 'exportFormat') {
            e.preventDefault();
            confirmExport();
        }
    });
    document.getElementById('exportFormat').addEventListener('change', () => {
        const format = document.getElementById('exportFormat').value;
        const base = exportBaseName(document.getElementById('exportName').value) || 'model';
        setExportFilename(base, format);
    });
    document.getElementById('exportName').addEventListener('input', () => {
        if (exportNameLock) return;
        const match = document.getElementById('exportName').value.toLowerCase().match(/\.(gltf|glb|obj|stl|dxf)$/);
        if (match) document.getElementById('exportFormat').value = match[1];
    });
    document.getElementById('menuExportScene').addEventListener('click', exportSceneGLTF);
    document.getElementById('fileNoAutoscale').addEventListener('change', (e) => {
        setAutoscaleEnabled(!e.target.checked);
    });
    document.getElementById('fileInput').addEventListener('change', onImportFiles);
    document.addEventListener('dragover', (e) => { e.preventDefault(); });
    document.addEventListener('drop', onFileDrop);
}

function save(blob, filename) {
    link.href = URL.createObjectURL(blob);
    link.download = filename;
    link.click();
}

function saveString(text, filename) {
    save(new Blob([text], { type: 'text/plain' }), filename);
}

function saveArrayBuffer(buffer, filename) {
    save(new Blob([buffer], { type: 'application/octet-stream' }), filename);
}

function isLineTemplate(obj) {
    const pos = obj.geometry && obj.geometry.getAttribute && obj.geometry.getAttribute('position');
    if (!pos || pos.count !== 8 || !pos.array) return false;
    for (let i = 0; i < LINE_TEMPLATE.length; i++) {
        if (Math.abs(pos.array[i] - LINE_TEMPLATE[i]) > 1e-4) return false;
    }
    return true;
}

function droppedExportObject(obj) {
    if (!obj) return false;
    if (obj.name === 'joint-marker' || obj.name === 'HierarchyHelper') return true;
    if (obj.isLine2 || obj.isLineSegments2 || isLineTemplate(obj)) return true;
    const data = obj.userData || {};
    if (data.sketch || data.outlineProxy || data.extrudePreview || data.lathePreview || data.sweepPreview || data.loftPreview || data.fillPreview || data.csgPreview) return true;
    const mats = obj.material == null ? [] : (Array.isArray(obj.material) ? obj.material : [obj.material]);
    for (let i = 0; i < mats.length; i++) {
        const mat = mats[i];
        if (!mat) continue;
        if (mat.colorWrite === false) return true;
        if (mat.transparent && mat.opacity === 0) return true;
    }
    return false;
}

function collectSketchStandIns(root) {
    const found = [];
    const consider = (obj) => {
        if (!obj.userData || !obj.userData.sketch || obj.userData.outlineProxy) return;
        if (obj !== root && obj.parent && obj.parent.userData && obj.parent.userData.sketch) return;
        const objects = sketchExportLines(obj);
        if (!objects.length) return;
        found.push({ source: obj, objects: objects });
    };
    consider(root);
    root.traverse(obj => { if (obj !== root) consider(obj); });
    return found;
}

function placeStandIn(clone, root, item) {
    const source = item.source;
    if (source === root) {
        item.objects.forEach(obj => clone.add(obj));
        return;
    }
    const holder = new THREE.Group();
    holder.name = source.name || 'sketch';
    if (source.parent === root) {
        holder.position.copy(source.position);
        holder.quaternion.copy(source.quaternion);
        holder.scale.copy(source.scale);
    } else {
        root.updateWorldMatrix(true, false);
        source.updateWorldMatrix(true, false);
        _rel.copy(root.matrixWorld).invert().multiply(source.matrixWorld);
        _rel.decompose(holder.position, holder.quaternion, holder.scale);
    }
    item.objects.forEach(obj => holder.add(obj));
    clone.add(holder);
}

function cloneForExport(root) {
    const standIns = collectSketchStandIns(root);
    const sketchNodes = [];
    root.traverse(obj => {
        if (obj.userData && obj.userData.sketch) sketchNodes.push(obj);
    });
    const tops = sketchNodes.filter(obj => !(obj.parent && obj.parent.userData && obj.parent.userData.sketch));
    const parked = tops.map(obj => ({ obj: obj, parent: obj.parent }));
    parked.forEach(item => { if (item.parent) item.parent.remove(item.obj); });
    let clone;
    try {
        clone = cloneSkinned(root);
    } catch (err) {
        clone = new THREE.Group();
        clone.name = root.name || 'export';
        clone.position.copy(root.position);
        clone.quaternion.copy(root.quaternion);
        clone.scale.copy(root.scale);
    } finally {
        parked.forEach(item => { if (item.parent) item.parent.add(item.obj); });
    }
    const drop = [];
    clone.traverse(obj => {
        if (obj !== clone && droppedExportObject(obj)) drop.push(obj);
    });
    drop.forEach(obj => { if (obj.parent) obj.parent.remove(obj); });
    if (droppedExportObject(clone)) {
        const group = new THREE.Group();
        group.name = clone.name || root.name || 'export';
        group.position.copy(clone.position);
        group.quaternion.copy(clone.quaternion);
        group.scale.copy(clone.scale);
        clone.children.slice().forEach(child => group.add(child));
        clone = group;
    }
    standIns.forEach(item => placeStandIn(clone, root, item));
    clone.traverse(obj => { obj.userData = plainUserData(obj.userData); });
    return clone;
}

function plainUserData(src) {
    const out = {};
    if (!src) return out;
    Object.keys(src).forEach(key => {
        const value = src[key];
        const kind = typeof value;
        if (kind === 'string' || kind === 'number' || kind === 'boolean') out[key] = value;
    });
    return out;
}

function exportBaseName(value) {
    return String(value || '').trim()
        .replace(/[\\/:*?"<>|\u0000-\u001f]/g, '')
        .replace(/\.(gltf|glb|obj|stl|dxf)$/i, '')
        .replace(/(?:undefined)+$/i, '') || 'model';
}

function setExportFilename(base, format) {
    const ext = EXPORT_EXT[format];
    if (!ext) return;
    exportNameLock = true;
    document.getElementById('exportName').value = base + ext;
    exportNameLock = false;
}

function selectedRoots() {
    const live = app.getSelection ? app.getSelection() : null;
    const list = (live && live.length) ? live.filter(Boolean) : [];
    const roots = list.filter(obj => {
        let parent = obj.parent;
        while (parent) {
            if (list.indexOf(parent) >= 0) return false;
            parent = parent.parent;
        }
        return true;
    });
    if (roots.length) return roots;
    const selected = app.getSelected();
    return selected ? [selected] : [];
}

function bundleForExport(roots) {
    if (roots.length === 1) return cloneForExport(roots[0]);
    const group = new THREE.Group();
    group.name = 'selection';
    roots.forEach(obj => group.add(cloneForExport(obj)));
    return group;
}

function openExportDialog() {
    app.closeMenus();
    const roots = selectedRoots();
    if (!roots.length) {
        app.setStatus('No model selected');
        return;
    }
    const base = roots.length === 1 ? (exportBaseName(roots[0].name) || 'model') : 'selection';
    document.getElementById('exportFormat').value = 'gltf';
    setExportFilename(base, 'gltf');
    document.getElementById('exportDialog').hidden = false;
    const input = document.getElementById('exportName');
    input.focus();
    const dot = input.value.lastIndexOf('.');
    input.setSelectionRange(0, dot > 0 ? dot : input.value.length);
}

export function closeExportDialog() {
    document.getElementById('exportDialog').hidden = true;
}

function confirmExport() {
    const format = document.getElementById('exportFormat').value;
    const ext = EXPORT_EXT[format];
    const base = exportBaseName(document.getElementById('exportName').value);
    if (!ext) {
        app.setStatus('Choose an export format');
        return;
    }
    if (!base) {
        app.setStatus('Enter a file name');
        return;
    }
    const filename = base + ext;
    closeExportDialog();
    exportSelected(format, filename);
}

function bakeWorldObjects(root) {
    const group = new THREE.Group();
    group.name = root.name || 'export';
    root.updateMatrixWorld(true);
    root.traverse(obj => {
        if (droppedExportObject(obj)) return;
        const src = obj.geometry && obj.geometry.getAttribute('position');
        if (!src) return;
        if (!obj.isMesh && !obj.isLine && !obj.isPoints) return;
        const geom = obj.geometry.clone();
        const pos = geom.getAttribute('position');
        for (let i = 0; i < pos.count; i++) {
            if (obj.isMesh && typeof obj.getVertexPosition === 'function') obj.getVertexPosition(i, _bakeV);
            else _bakeV.fromBufferAttribute(pos, i);
            _bakeV.applyMatrix4(obj.matrixWorld);
            pos.setXYZ(i, _bakeV.x, _bakeV.y, _bakeV.z);
        }
        pos.needsUpdate = true;
        if (obj.isMesh) geom.computeVertexNormals();
        let copy;
        if (obj.isMesh) copy = new THREE.Mesh(geom, obj.material);
        else if (obj.isLineLoop && pos.count >= 2) {
            const count = pos.count;
            const data = new Float32Array((count + 1) * 3);
            for (let i = 0; i < count; i++) {
                data[i * 3] = pos.getX(i);
                data[i * 3 + 1] = pos.getY(i);
                data[i * 3 + 2] = pos.getZ(i);
            }
            data[count * 3] = pos.getX(0);
            data[count * 3 + 1] = pos.getY(0);
            data[count * 3 + 2] = pos.getZ(0);
            const closed = new THREE.BufferGeometry();
            closed.setAttribute('position', new THREE.Float32BufferAttribute(data, 3));
            geom.dispose();
            copy = new THREE.Line(closed, obj.material);
        } else copy = new obj.constructor(geom, obj.material);
        copy.name = obj.name || group.name;
        group.add(copy);
    });
    group.updateMatrixWorld(true);
    return group;
}

function scaleBakedPositions(root, factor) {
    if (!(factor > 0) || Math.abs(factor - 1) < 1e-12) return;
    root.traverse(obj => {
        const pos = obj.geometry && obj.geometry.getAttribute && obj.geometry.getAttribute('position');
        if (!pos) return;
        for (let i = 0; i < pos.count; i++) {
            pos.setXYZ(i, pos.getX(i) * factor, pos.getY(i) * factor, pos.getZ(i) * factor);
        }
        pos.needsUpdate = true;
    });
}

function applyImportUnits(model) {
    const factor = fileScaleToMeters();
    if (!model || !(factor > 0) || Math.abs(factor - 1) < 1e-12) return;
    model.scale.multiplyScalar(factor);
}

function disposeBake(root) {
    root.traverse(obj => { if (obj.geometry) obj.geometry.dispose(); });
}

function exportSelected(format, filename) {
    const roots = selectedRoots();
    if (!roots.length) {
        app.setStatus('No model selected');
        return;
    }
    if (format === 'dxf') {
        saveString(buildDXF(roots), filename);
        app.setStatus('Exported ' + filename);
        return;
    }
    const clone = bundleForExport(roots);
    if (format === 'gltf' || format === 'glb') {
        const animations = [];
        roots.forEach(obj => {
            if (obj.animations) obj.animations.forEach(clip => animations.push(clip));
        });
        const exporter = new GLTFExporter();
        exporter.parse(clone, function (result) {
            if (result instanceof ArrayBuffer) saveArrayBuffer(result, filename);
            else saveString(JSON.stringify(result, null, 2), filename);
            app.setStatus('Exported ' + filename);
        }, onExportError, {
            trs: true,
            onlyVisible: true,
            binary: format === 'glb',
            maxTextureSize: 2048,
            animations: animations,
            includeCustomExtensions: false
        });
        return;
    }
    const baked = bakeWorldObjects(clone);
    scaleBakedPositions(baked, metersToFileScale());
    const meshCount = baked.children.filter(obj => obj.isMesh).length;
    if (!baked.children.length || (format === 'stl' && !meshCount)) {
        disposeBake(baked);
        app.setStatus(format === 'stl' ? 'No triangles to export' : 'No geometry to export');
        return;
    }
    if (format === 'obj') {
        const text = new OBJExporter().parse(baked);
        disposeBake(baked);
        saveString(text, filename);
        app.setStatus('Exported ' + filename);
        return;
    }
    const stl = new STLExporter().parse(baked, { binary: true });
    disposeBake(baked);
    const bytes = stl instanceof DataView
        ? new Uint8Array(stl.buffer, stl.byteOffset, stl.byteLength)
        : new Uint8Array(stl);
    const triangles = bytes.length >= 84 ? new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(80, true) : 0;
    if (!triangles) {
        app.setStatus('No triangles to export');
        return;
    }
    saveArrayBuffer(bytes, filename);
    app.setStatus('Exported ' + filename);
}

function onExportError(error) {
    console.error(error);
    app.setStatus('Export failed: ' + (error && error.message ? error.message : error));
}

function exportSceneGLTF() {
    app.closeMenus();
    const scene = app.getScene();
    const modellist = scene.children.filter(obj => obj.userData && obj.userData.isModel && !obj.userData.outlineProxy && !obj.userData.selectionPivot);
    if (!modellist.length) {
        app.setStatus('No models to export');
        return;
    }
    const exportRoot = new THREE.Group();
    exportRoot.name = 'scene';
    const animations = [];
    modellist.forEach(function (object) {
        exportRoot.add(cloneForExport(object));
        if (object.animations) object.animations.forEach(a => animations.push(a));
    });
    const exporter = new GLTFExporter();
    const options = {
        trs: true,
        onlyVisible: true,
        binary: false,
        maxTextureSize: 2048,
        animations: animations,
        includeCustomExtensions: false
    };
    exporter.parse(exportRoot, function (result) {
        if (result instanceof ArrayBuffer) {
            saveArrayBuffer(result, 'exportscene.glb');
        } else {
            saveString(JSON.stringify(result, null, 2), 'exportscene.gltf');
        }
        app.setStatus('Exported exportscene.gltf');
    }, onExportError, options);
}

function onImportFiles(e) {
    const file = e.target.files && e.target.files[0];
    e.target.value = '';
    if (file) loadFile(file);
}

function onFileDrop(evt) {
    evt.stopPropagation();
    evt.preventDefault();
    const file = evt.dataTransfer.files && evt.dataTransfer.files[0];
    if (file) loadFile(file);
}

function loadFile(file) {
    var splits = file.name.split('.');
    var suffix = splits[splits.length - 1].toLowerCase();
    if (suffix === 'dxf') {
        const reader = new FileReader();
        reader.onload = () => importDXFText(String(reader.result || ''), file.name);
        reader.onerror = () => app.setStatus('Load failed');
        reader.readAsText(file);
        return;
    }
    const url = URL.createObjectURL(file);

    if (suffix == 'fbx') {
        var loader = new FBXLoader();
        loader.load(url, function (model) {
            app.animationSetup(model, model.animations);
            model.traverse(function (child) {
                if (child.isMesh) {
                    child.castShadow = true;
                    child.receiveShadow = true;
                }
            });
            app.addModel(model, file.name);
            URL.revokeObjectURL(url);
        }, undefined, (err) => { onLoaderError(err); URL.revokeObjectURL(url); });
    }
    else if (suffix == '3ds') {
        var loader3 = new TDSLoader();
        loader3.load(url, function (model) {
            applyImportUnits(model);
            app.addModel(model, file.name);
            URL.revokeObjectURL(url);
        }, undefined, (err) => { onLoaderError(err); URL.revokeObjectURL(url); });
    }
    else if (suffix == 'obj') {
        var loaderObj = new OBJLoader();
        loaderObj.load(url, function (model) {
            applyImportUnits(model);
            app.addModel(model, file.name);
            URL.revokeObjectURL(url);
        }, undefined, (err) => { onLoaderError(err); URL.revokeObjectURL(url); });
    }
    else if (suffix == 'wrl') {
        var loaderWrl = new VRMLLoader();
        loaderWrl.load(url, function (model) {
            applyImportUnits(model);
            app.addModel(model, file.name);
            URL.revokeObjectURL(url);
        }, undefined, (err) => { onLoaderError(err); URL.revokeObjectURL(url); });
    }
    else if (suffix == 'gltf' || suffix == 'glb') {
        var loaderGltf = new GLTFLoader();
        loaderGltf.load(url, function (gltf) {
            var model = gltf.scene;
            for (const object of [...model.children]) {
                if (object.isLight || object.isCamera) model.remove(object);
            }
            if (gltf.animations.length > 0) {
                model.animations = gltf.animations;
                app.animationSetup(model, gltf.animations);
            }
            app.addModel(model, file.name);
            URL.revokeObjectURL(url);
        }, undefined, (err) => { onLoaderError(err); URL.revokeObjectURL(url); });
    }
    else if (suffix == 'dae') {
        var loaderDae = new ColladaLoader();
        loaderDae.load(url, function (collada) {
            var model = collada.scene;
            model.animations = collada.animations;
            app.animationSetup(model, collada.animations);
            model.traverse(function (node) {
                if (node.isSkinnedMesh) node.frustumCulled = false;
            });
            app.addModel(model, file.name);
            URL.revokeObjectURL(url);
        }, undefined, (err) => { onLoaderError(err); URL.revokeObjectURL(url); });
    }
    else if (suffix == 'bvh') {
        var loaderBvh = new BVHLoader();
        loaderBvh.load(url, function (result) {
            var model = new THREE.Group();
            model.add(result.skeleton.bones[0]);
            model.animations = [result.clip];
            model.skeleton = result.skeleton;
            const skeletonHelper = new THREE.SkeletonHelper(result.skeleton.bones[0]);
            skeletonHelper.skeleton = result.skeleton;
            skeletonHelper.name = 'model';
            model.add(skeletonHelper);
            app.animationSetup(model, model.animations);
            app.addModel(model, file.name);
            URL.revokeObjectURL(url);
        }, undefined, (err) => { onLoaderError(err); URL.revokeObjectURL(url); });
    }
    else if (suffix == 'gcode') {
        var loaderGc = new GCodeLoader();
        loaderGc.load(url, function (model) {
            applyImportUnits(model);
            app.addModel(model, file.name);
            URL.revokeObjectURL(url);
        }, undefined, (err) => { onLoaderError(err); URL.revokeObjectURL(url); });
    }
    else if (suffix == 'stl') {
        const loaderStl = new STLLoader();
        loaderStl.load(url, function (geometry) {
            var material = new THREE.MeshPhongMaterial({ color: 0xff5533, specular: 0x111111, shininess: 200 });
            var model = new THREE.Mesh(geometry, material);
            applyImportUnits(model);
            app.addModel(model, file.name);
            URL.revokeObjectURL(url);
        }, undefined, (err) => { onLoaderError(err); URL.revokeObjectURL(url); });
    }
    else {
        app.setStatus('Unsupported file type: ' + suffix);
        URL.revokeObjectURL(url);
    }
}

function onLoaderError(err) {
    console.error(err);
    app.setStatus('Load failed: ' + (err && err.message ? err.message : err));
}

function dxfNumber(value) {
    const n = Number(value);
    return isFinite(n) ? n.toFixed(6) : '0.000000';
}

function dxfRecord(code, value) {
    const formatted = typeof value === 'number' && DXF_INT_CODES.has(code)
        ? String(Math.round(value))
        : (typeof value === 'number' ? dxfNumber(value) : String(value));
    return String(code).padStart(3, ' ') + '\r\n' + formatted;
}

function dxfArbitraryAxis(normal) {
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

function dxfToOcs(point, axis) {
    return new THREE.Vector3(point.dot(axis.ax), point.dot(axis.ay), point.dot(axis.az));
}

function dxfFromOcs(ocs, axis) {
    return axis.ax.clone().multiplyScalar(ocs.x)
        .add(axis.ay.clone().multiplyScalar(ocs.y))
        .add(axis.az.clone().multiplyScalar(ocs.z));
}

function metersPerDxfUnit(code) {
    const known = { 1: 0.0254, 2: 0.3048, 4: 0.001, 5: 0.01, 6: 1 };
    return known[code] || 1;
}

function yUpToZUp(v) {
    return new THREE.Vector3(v.x, v.z, v.y);
}

function collectSketchSnap(model, into) {
    if (!model) return;
    const take = (obj) => {
        if (!obj.userData || !obj.userData.sketch || obj.userData.outlineProxy) return;
        if (obj.userData.type === 'point' && obj.userData.freeStanding === false) return;
        if (obj.parent && obj.parent.userData && obj.parent.userData.sketch) return;
        const snap = sketchSnapshot(obj);
        into.points.push.apply(into.points, snap.points);
        into.lines.push.apply(into.lines, snap.lines);
        into.splines.push.apply(into.splines, snap.splines);
        into.polygons.push.apply(into.polygons, snap.polygons);
        into.rectangles.push.apply(into.rectangles, snap.rectangles);
        into.circles.push.apply(into.circles, snap.circles);
    };
    take(model);
    model.traverse(obj => { if (obj !== model) take(obj); });
}

function buildDXF(models) {
    const list = Array.isArray(models) ? models : [models];
    const snap = { points: [], lines: [], splines: [], polygons: [], rectangles: [], circles: [] };
    const faces = [];
    list.forEach(model => {
        collectSketchSnap(model, snap);
        meshFacesWorld(model).forEach(face => faces.push(face));
    });
    const records = [];
    const fileScale = autoscaleEnabled() ? metersToFileScale() : 1;
    const fileUnits = autoscaleEnabled() ? displayUnitInsunits() : 6;
    const add = (code, value) => records.push(dxfRecord(code, value));
    const xyz = (xCode, point) => {
        add(xCode, point.x * fileScale);
        add(xCode + 10, point.y * fileScale);
        add(xCode + 20, point.z * fileScale);
    };
    const layers = ['0', 'Point', 'Line', 'Spline', 'Polygon', 'Rectangle', 'Circle', 'Faces'];
    add(0, 'SECTION');
    add(2, 'HEADER');
    add(9, '$ACADVER');
    add(1, 'AC1009');
    add(9, '$INSUNITS');
    add(70, fileUnits);
    add(0, 'ENDSEC');
    add(0, 'SECTION');
    add(2, 'TABLES');
    add(0, 'TABLE');
    add(2, 'LTYPE');
    add(70, 1);
    add(0, 'LTYPE');
    add(2, 'CONTINUOUS');
    add(70, 0);
    add(3, 'Solid line');
    add(72, 65);
    add(73, 0);
    add(40, 0);
    add(0, 'ENDTAB');
    add(0, 'TABLE');
    add(2, 'LAYER');
    add(70, layers.length);
    layers.forEach(name => {
        add(0, 'LAYER');
        add(2, name);
        add(70, 0);
        add(62, 7);
        add(6, 'CONTINUOUS');
    });
    add(0, 'ENDTAB');
    add(0, 'ENDSEC');
    add(0, 'SECTION');
    add(2, 'ENTITIES');

    const pushPoint = (point) => {
        add(0, 'POINT');
        add(8, 'Point');
        xyz(10, point);
    };
    const pushLine = (a, b, layer) => {
        add(0, 'LINE');
        add(8, layer);
        xyz(10, a);
        xyz(11, b);
    };
    const pushPolyline = (vertices, closed, layer) => {
        const pts = vertices.filter((p, i) => i === 0 || p.distanceTo(vertices[i - 1]) > 1e-8);
        if (closed && pts.length > 1 && pts[0].distanceTo(pts[pts.length - 1]) < 1e-8) pts.pop();
        if (pts.length < 2 || (closed && pts.length < 3)) return;
        const flat = pts.every(p => Math.abs(p.z - pts[0].z) <= 1e-5);
        add(0, 'POLYLINE');
        add(8, layer);
        add(66, 1);
        add(70, flat ? (closed ? 1 : 0) : (closed ? 9 : 8));
        add(10, 0);
        add(20, 0);
        add(30, flat ? pts[0].z : 0);
        pts.forEach(p => {
            add(0, 'VERTEX');
            add(8, layer);
            xyz(10, p);
            add(70, flat ? 0 : 32);
        });
        add(0, 'SEQEND');
        add(8, layer);
    };
    const pushCircle = (center, radius, normal) => {
        const axis = dxfArbitraryAxis(normal);
        const ocs = dxfToOcs(center, axis);
        add(0, 'CIRCLE');
        add(8, 'Circle');
        xyz(10, ocs);
        add(40, radius * fileScale);
        add(210, axis.az.x);
        add(220, axis.az.y);
        add(230, axis.az.z);
    };
    const pushFace = (a, b, c) => {
        add(0, '3DFACE');
        add(8, 'Faces');
        xyz(10, a);
        xyz(11, b);
        xyz(12, c);
        xyz(13, c);
    };
    const asDxf = (points) => points.map(yUpToZUp);

    (snap.points || []).forEach(point => pushPoint(yUpToZUp(point)));
    (snap.lines || []).forEach(verts => {
        const dxfVerts = asDxf(verts);
        if (dxfVerts.length < 2) return;
        if (dxfVerts.length === 2) pushLine(dxfVerts[0], dxfVerts[1], 'Line');
        else pushPolyline(dxfVerts, false, 'Line');
    });
    (snap.splines || []).forEach(verts => pushPolyline(asDxf(verts), false, 'Spline'));
    (snap.polygons || []).forEach(verts => pushPolyline(asDxf(verts), true, 'Polygon'));
    (snap.rectangles || []).forEach(verts => pushPolyline(asDxf(verts), true, 'Rectangle'));
    (snap.circles || []).forEach(c => {
        if (c && c.center && c.radius > 0 && c.normal) pushCircle(yUpToZUp(c.center), c.radius, yUpToZUp(c.normal));
    });
    faces.forEach(face => pushFace(yUpToZUp(face[0]), yUpToZUp(face[1]), yUpToZUp(face[2])));

    add(0, 'ENDSEC');
    add(0, 'EOF');
    return records.join('\r\n') + '\r\n';
}

function meshFacesWorld(model) {
    const faces = [];
    if (!model) return faces;
    model.updateMatrixWorld(true);
    const a = new THREE.Vector3();
    const b = new THREE.Vector3();
    const c = new THREE.Vector3();
    model.traverse(obj => {
        if (droppedExportObject(obj)) return;
        if (!obj.isMesh || obj.isLineSegments2 || obj.isLine2) return;
        const geo = obj.geometry;
        const pos = geo && geo.getAttribute && geo.getAttribute('position');
        if (!pos) return;
        const index = geo.getIndex();
        const count = index ? index.count : pos.count;
        if (count < 3 || count % 3 !== 0) return;
        const read = (i, target) => {
            const idx = index ? index.getX(i) : i;
            if (typeof obj.getVertexPosition === 'function') obj.getVertexPosition(idx, target);
            else target.fromBufferAttribute(pos, idx);
            target.applyMatrix4(obj.matrixWorld);
        };
        for (let i = 0; i < count; i += 3) {
            read(i, a);
            read(i + 1, b);
            read(i + 2, c);
            if (b.clone().sub(a).cross(c.clone().sub(a)).lengthSq() < 1e-16) continue;
            faces.push([a.clone(), b.clone(), c.clone()]);
        }
    });
    return faces;
}

function parseDxf(text) {
    const rows = String(text || '').replace(/^\uFEFF/, '').split(/\r?\n/);
    while (rows.length && rows[rows.length - 1] === '') rows.pop();
    const pairs = [];
    for (let i = 0; i + 1 < rows.length; i += 2) {
        const code = parseInt(rows[i].trim(), 10);
        if (!isFinite(code)) continue;
        pairs.push([code, rows[i + 1].trim()]);
    }
    let section = null;
    let pendingSection = false;
    let headerName = null;
    let insunits = null;
    const entities = [];
    let ent = null;
    let polyline = null;
    const kept = new Set(['POINT', 'LINE', 'CIRCLE', 'ARC', 'ELLIPSE', 'SPLINE', 'LWPOLYLINE', '3DFACE', 'SOLID']);
    const codeNum = (item, code) => {
        const values = item.codes[code];
        if (!values || !values.length) return 0;
        const n = parseFloat(values[0]);
        return isFinite(n) ? n : 0;
    };
    const endEntity = () => {
        if (!ent || section !== 'ENTITIES') { ent = null; return; }
        if (ent.type === 'POLYLINE') {
            polyline = {
                type: 'POLYLINE',
                layer: (ent.codes[8] && ent.codes[8][0]) || '0',
                flag: parseInt((ent.codes[70] && ent.codes[70][0]) || '0', 10) || 0,
                elevation: codeNum(ent, 30),
                extrusion: new THREE.Vector3(codeNum(ent, 210), codeNum(ent, 220), codeNum(ent, 230)),
                vertices: []
            };
        } else if (ent.type === 'VERTEX' && polyline) {
            const flag = parseInt((ent.codes[70] && ent.codes[70][0]) || '0', 10) || 0;
            if ((flag & 128) === 0) {
                polyline.vertices.push(new THREE.Vector3(codeNum(ent, 10), codeNum(ent, 20), codeNum(ent, 30)));
            }
        } else if (ent.type === 'SEQEND') {
            if (polyline) entities.push(polyline);
            polyline = null;
        } else if (kept.has(ent.type)) {
            ent.layer = (ent.codes[8] && ent.codes[8][0]) || '0';
            entities.push(ent);
        }
        ent = null;
    };
    for (const [code, value] of pairs) {
        if (code === 0) {
            endEntity();
            if (value === 'SECTION') { pendingSection = true; continue; }
            if (value === 'ENDSEC') { pendingSection = false; section = null; continue; }
            if (value === 'EOF') break;
            if (section === 'ENTITIES') ent = { type: value, codes: {} };
            continue;
        }
        if (pendingSection && code === 2) { section = value; pendingSection = false; continue; }
        if (section === 'HEADER' && code === 9) { headerName = value; continue; }
        if (section === 'HEADER' && headerName === '$INSUNITS' && code === 70) {
            insunits = parseInt(value, 10);
            continue;
        }
        if (ent) {
            if (!ent.codes[code]) ent.codes[code] = [];
            ent.codes[code].push(value);
        }
    }
    endEntity();
    if (polyline) entities.push(polyline);
    return { insunits, entities };
}

function dxfNum(ent, code) {
    const values = ent.codes && ent.codes[code];
    if (!values || !values.length) return null;
    const n = parseFloat(values[0]);
    return isFinite(n) ? n : null;
}

function dxfNums(ent, code) {
    return ((ent.codes && ent.codes[code]) || []).map(v => parseFloat(v)).filter(n => isFinite(n));
}

function dxfVec(ent, code) {
    return new THREE.Vector3(dxfNum(ent, code) || 0, dxfNum(ent, code + 10) || 0, dxfNum(ent, code + 20) || 0);
}

function dxfExtrusion(ent) {
    const has = ent.codes && (ent.codes[210] || ent.codes[220] || ent.codes[230]);
    const v = new THREE.Vector3(dxfNum(ent, 210) || 0, dxfNum(ent, 220) || 0, dxfNum(ent, 230) || 0);
    if (!has || v.lengthSq() < 1e-12) v.set(0, 0, 1);
    return v;
}

function dxfScalePoint(point, toMeters) {
    const scaled = point.clone().multiplyScalar(toMeters);
    return new THREE.Vector3(scaled.x, scaled.z, scaled.y);
}

function dxfScaleNormal(normal) {
    const n = new THREE.Vector3(normal.x, normal.z, normal.y);
    if (n.lengthSq() < 1e-12) n.set(0, 1, 0);
    return n.normalize();
}

function pushSketchPolyline(snapshot, layer, closed, verts) {
    const pts = verts.filter((p, i) => i === 0 || p.distanceTo(verts[i - 1]) > 1e-8);
    if (pts.length > 1 && pts[0].distanceTo(pts[pts.length - 1]) < 1e-8) pts.pop();
    const name = String(layer || '').toLowerCase();
    if (closed && pts.length >= 3) {
        if (name === 'rectangle') snapshot.rectangles.push(pts);
        else snapshot.polygons.push(pts);
    } else if (!closed && name === 'spline' && pts.length >= 2) snapshot.splines.push(pts);
    else if (pts.length >= 2) snapshot.lines.push(pts);
}

function classifyDxfEntity(ent, toMeters, snapshot, faces) {
    if (ent.type === 'POINT') {
        snapshot.points.push(dxfScalePoint(dxfVec(ent, 10), toMeters));
        return;
    }
    if (ent.type === 'LINE') {
        const a = dxfScalePoint(dxfVec(ent, 10), toMeters);
        const b = dxfScalePoint(dxfVec(ent, 11), toMeters);
        if (a.distanceTo(b) > 1e-8) snapshot.lines.push([a, b]);
        return;
    }
    if (ent.type === 'CIRCLE') {
        const radius = (dxfNum(ent, 40) || 0) * toMeters;
        if (!(radius > 1e-8)) return;
        const extrusion = dxfExtrusion(ent);
        const axis = dxfArbitraryAxis(extrusion);
        const center = dxfScalePoint(dxfFromOcs(dxfVec(ent, 10), axis), toMeters);
        snapshot.circles.push({ center: center, radius: radius, normal: dxfScaleNormal(axis.az) });
        return;
    }
    if (ent.type === 'ARC') {
        const radius = dxfNum(ent, 40) || 0;
        if (!(radius > 1e-8)) return;
        const axis = dxfArbitraryAxis(dxfExtrusion(ent));
        const center = dxfVec(ent, 10);
        let start = ((dxfNum(ent, 50) || 0) * Math.PI) / 180;
        let end = ((dxfNum(ent, 51) || 0) * Math.PI) / 180;
        let sweep = end - start;
        if (sweep <= 1e-6) sweep += Math.PI * 2;
        const steps = Math.max(8, Math.ceil(Math.abs(sweep) / (Math.PI / 18)));
        const verts = [];
        for (let i = 0; i <= steps; i++) {
            const t = start + sweep * (i / steps);
            const ocs = new THREE.Vector3(center.x + Math.cos(t) * radius, center.y + Math.sin(t) * radius, center.z);
            verts.push(dxfScalePoint(dxfFromOcs(ocs, axis), toMeters));
        }
        if (verts.length >= 2) snapshot.lines.push(verts);
        return;
    }
    if (ent.type === 'ELLIPSE') {
        const center = dxfScalePoint(dxfVec(ent, 10), toMeters);
        const major = dxfScalePoint(dxfVec(ent, 11), toMeters);
        const ratio = dxfNum(ent, 40);
        const majorLen = major.length();
        if (!(majorLen > 1e-8) || !(ratio > 0)) return;
        const extrusion = dxfScaleNormal(dxfExtrusion(ent));
        let start = dxfNum(ent, 41) || 0;
        let end = dxfNum(ent, 42);
        if (end === null) end = Math.PI * 2;
        let sweep = end - start;
        if (sweep <= 1e-4) sweep += Math.PI * 2;
        const full = sweep > Math.PI * 2 - 1e-3;
        if (Math.abs(ratio - 1) < 1e-3 && full) {
            snapshot.circles.push({ center: center, radius: majorLen, normal: extrusion });
            return;
        }
        const minor = new THREE.Vector3().crossVectors(extrusion, major).normalize().multiplyScalar(majorLen * ratio);
        const steps = Math.max(12, Math.ceil(Math.abs(sweep) / (Math.PI / 32)));
        const verts = [];
        for (let i = 0; i <= steps; i++) {
            const t = start + sweep * (i / steps);
            verts.push(center.clone().addScaledVector(major, Math.cos(t)).addScaledVector(minor, Math.sin(t)));
        }
        pushSketchPolyline(snapshot, full ? 'Polygon' : 'Line', full, verts);
        return;
    }
    if (ent.type === 'SPLINE') {
        const closed = ((parseInt((ent.codes[70] && ent.codes[70][0]) || '0', 10) || 0) & 1) === 1;
        const fitX = dxfNums(ent, 11);
        const fitY = dxfNums(ent, 21);
        const fitZ = dxfNums(ent, 31);
        const useFit = fitX.length >= 2;
        const xs = useFit ? fitX : dxfNums(ent, 10);
        const ys = useFit ? fitY : dxfNums(ent, 20);
        const zs = useFit ? fitZ : dxfNums(ent, 30);
        const verts = xs.map((x, i) => dxfScalePoint(new THREE.Vector3(x, ys[i] || 0, zs[i] || 0), toMeters));
        if (closed && verts.length >= 2 && verts[0].distanceTo(verts[verts.length - 1]) > 1e-8) verts.push(verts[0].clone());
        if (verts.length >= 2) snapshot.splines.push(verts);
        return;
    }
    if (ent.type === 'LWPOLYLINE') {
        const xs = dxfNums(ent, 10);
        const ys = dxfNums(ent, 20);
        const elev = dxfNum(ent, 38) || 0;
        const axis = dxfArbitraryAxis(dxfExtrusion(ent));
        const closed = ((parseInt((ent.codes[70] && ent.codes[70][0]) || '0', 10) || 0) & 1) === 1;
        const verts = xs.map((x, i) => dxfScalePoint(dxfFromOcs(new THREE.Vector3(x, ys[i] || 0, elev), axis), toMeters));
        pushSketchPolyline(snapshot, ent.layer, closed, verts);
        return;
    }
    if (ent.type === 'POLYLINE') {
        if (ent.flag & 16 || ent.flag & 32) return;
        let verts = ent.vertices.map(v => v.clone());
        const is3d = (ent.flag & 8) === 8;
        if (!is3d) {
            const axis = dxfArbitraryAxis(ent.extrusion && ent.extrusion.lengthSq() > 1e-12 ? ent.extrusion : new THREE.Vector3(0, 0, 1));
            verts = verts.map(v => {
                if (Math.abs(v.z) < 1e-12 && Math.abs(ent.elevation) > 1e-12) v.z = ent.elevation;
                return dxfFromOcs(v, axis);
            });
        }
        verts = verts.map(v => dxfScalePoint(v, toMeters));
        const closed = (ent.flag & 1) === 1;
        pushSketchPolyline(snapshot, ent.layer, closed, verts);
        return;
    }
    if (ent.type === '3DFACE' || ent.type === 'SOLID') {
        const pts = [10, 11, 12, 13].map(code => {
            if (!ent.codes || !ent.codes[code]) return null;
            return dxfVec(ent, code);
        }).filter(Boolean);
        if (!pts.length) return;
        let world = pts;
        if (ent.type === 'SOLID') {
            const axis = dxfArbitraryAxis(dxfExtrusion(ent));
            world = pts.map(p => dxfFromOcs(p, axis));
            if (world.length >= 4) world = [world[0], world[1], world[3], world[2]];
        }
        world = world.map(p => dxfScalePoint(p, toMeters));
        const uniq = [];
        world.forEach(p => {
            if (!uniq.some(u => u.distanceTo(p) < 1e-8)) uniq.push(p);
        });
        if (uniq.length === 3) faces.push(uniq);
        else if (uniq.length >= 4) faces.push([uniq[0], uniq[1], uniq[2], uniq[3]]);
    }
}

function meshFromFaces(faces) {
    const positions = [];
    faces.forEach(face => {
        const uniq = [];
        face.forEach(p => {
            if (!uniq.some(u => u.distanceTo(p) < 1e-8)) uniq.push(p);
        });
        if (uniq.length < 3) return;
        const put = (p) => positions.push(p.x, p.y, p.z);
        if (uniq.length === 3) uniq.forEach(put);
        else {
            [uniq[0], uniq[1], uniq[2], uniq[0], uniq[2], uniq[3]].forEach(put);
        }
    });
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geo.computeVertexNormals();
    const mesh = new THREE.Mesh(geo, new THREE.MeshPhongMaterial({
        color: 0xaab4c0,
        side: THREE.DoubleSide,
        shininess: 30
    }));
    mesh.name = 'Faces';
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    return mesh;
}

function snapshotCount(snapshot) {
    return snapshot.points.length + snapshot.lines.length + snapshot.splines.length
        + snapshot.polygons.length + snapshot.rectangles.length + snapshot.circles.length;
}

function importDXFText(text, filename) {
    if (!text || text.indexOf('SECTION') < 0 || text.charCodeAt(0) === 0) {
        app.setStatus(text && text.indexOf('Binary') >= 0 ? 'Binary DXF is not supported' : 'No supported DXF entities in ' + filename);
        return;
    }
    const parsed = parseDxf(text);
    const toMeters = autoscaleEnabled() ? metersPerDxfUnit(parsed.insunits) : 1;
    const snapshot = { points: [], lines: [], splines: [], polygons: [], rectangles: [], circles: [] };
    const faces = [];
    parsed.entities.forEach(ent => classifyDxfEntity(ent, toMeters, snapshot, faces));
    const sketchCount = snapshotCount(snapshot);
    if (!sketchCount && !faces.length) {
        app.setStatus('No supported DXF entities in ' + filename);
        return;
    }
    let placed = 0;
    let label = filename;
    if (faces.length) {
        const model = new THREE.Group();
        model.add(meshFromFaces(faces));
        app.addModel(model, filename);
        label = model.name;
    }
    if (sketchCount) placed = importSketchSnapshot(null, snapshot);
    app.setStatus('Imported ' + label + ' (' + placed + ' sketch, ' + faces.length + ' faces)');
}
