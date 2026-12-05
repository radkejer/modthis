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

const EXPORT_EXT = { gltf: '.gltf', glb: '.glb', obj: '.obj', stl: '.stl' };
const _bakeV = new THREE.Vector3();

let app;
let exportNameLock = false;
let link;

// deps: getSelected, getScene, setStatus, closeMenus, addModel, animationSetup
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
        const match = document.getElementById('exportName').value.toLowerCase().match(/\.(gltf|glb|obj|stl)$/);
        if (match) document.getElementById('exportFormat').value = match[1];
    });
    document.getElementById('menuExportScene').addEventListener('click', exportSceneGLTF);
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

function cloneForExport(root) {
    const clone = cloneSkinned(root);
    const drop = [];
    clone.traverse(obj => {
        if (obj.name === 'joint-marker' || obj.name === 'HierarchyHelper') drop.push(obj);
    });
    drop.forEach(obj => { if (obj.parent) obj.parent.remove(obj); });
    return clone;
}

function exportBaseName(value) {
    return String(value || '').trim()
        .replace(/[\\/:*?"<>|\u0000-\u001f]/g, '')
        .replace(/\.(gltf|glb|obj|stl)$/i, '');
}

function setExportFilename(base, format) {
    exportNameLock = true;
    document.getElementById('exportName').value = base + EXPORT_EXT[format];
    exportNameLock = false;
}

function openExportDialog() {
    app.closeMenus();
    const selected = app.getSelected();
    if (!selected) {
        app.setStatus('No model selected');
        return;
    }
    const base = exportBaseName(selected.name) || 'model';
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
    const base = exportBaseName(document.getElementById('exportName').value);
    if (!base) {
        app.setStatus('Enter a file name');
        return;
    }
    const filename = base + EXPORT_EXT[format];
    closeExportDialog();
    exportSelected(format, filename);
}

function bakeWorldObjects(root) {
    const group = new THREE.Group();
    group.name = root.name || 'export';
    root.updateMatrixWorld(true);
    root.traverse(obj => {
        if (obj.name === 'joint-marker' || obj.name === 'HierarchyHelper') return;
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
        const copy = obj.isMesh
            ? new THREE.Mesh(geom, obj.material)
            : new obj.constructor(geom, obj.material);
        copy.name = obj.name || group.name;
        group.add(copy);
    });
    group.updateMatrixWorld(true);
    return group;
}

function disposeBake(root) {
    root.traverse(obj => { if (obj.geometry) obj.geometry.dispose(); });
}

function exportSelected(format, filename) {
    const selected = app.getSelected();
    if (!selected) {
        app.setStatus('No model selected');
        return;
    }
    const clone = cloneForExport(selected);
    if (format === 'gltf' || format === 'glb') {
        const animations = selected.animations ? selected.animations.slice() : [];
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
    const modellist = scene.children.filter(obj => obj.userData && obj.userData.isModel);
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
            app.addModel(model, file.name);
            URL.revokeObjectURL(url);
        }, undefined, (err) => { onLoaderError(err); URL.revokeObjectURL(url); });
    }
    else if (suffix == 'obj') {
        var loaderObj = new OBJLoader();
        loaderObj.load(url, function (model) {
            app.addModel(model, file.name);
            URL.revokeObjectURL(url);
        }, undefined, (err) => { onLoaderError(err); URL.revokeObjectURL(url); });
    }
    else if (suffix == 'wrl') {
        var loaderWrl = new VRMLLoader();
        loaderWrl.load(url, function (model) {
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
            app.addModel(model, file.name);
            URL.revokeObjectURL(url);
        }, undefined, (err) => { onLoaderError(err); URL.revokeObjectURL(url); });
    }
    else if (suffix == 'stl') {
        const loaderStl = new STLLoader();
        loaderStl.load(url, function (geometry) {
            var material = new THREE.MeshPhongMaterial({ color: 0xff5533, specular: 0x111111, shininess: 200 });
            var model = new THREE.Mesh(geometry, material);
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
