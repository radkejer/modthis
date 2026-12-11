# Modthis

## What is it?
Modthis is a 3D model viewing and transformation app. 

![screen shot](./modthis.png)

## Usage
It allows loading many 3D file formats supported by the Threejs library file importers. Import is accessable via the File Menu. It allows multiple files and models to be loaded into the same scene. Modthis Object Mode allows translation, rotations, and scaling transformation of the model. 3D primitive shapes can be added to the scene. Surfaces can be made via extrude, lathe, sweep, loft, and boolean operations. Objects can be grouped. Export is accessable via the File Menu. Modthis supports exporting of selected object or group to OBJ, STL, GLTF, and GLB file formats. It also allows the full scene to be exported in GLTF or GLB format.

Modthis provides Sketch mode with creations of lines, spline curves, polygons, rectangals, circles, image load
![screen shot](./modthis-sketch.png)

Modthis provides a Pose mode to support articulation of armitures. The GLB/GLTF format armitures/bones are currently supported.
![screen shot](./modthis-pose.png)

Live Site: (https://radker.com/modthis)

## Dependencies
- [three js](https://unpkg.com/three@0.170.0/build/three.module.js)
- [three addons js](https://unpkg.com/three@0.170.0/examples/jsm/)

## To-do
- Add more refinements and editing capability ...
- Add command based processing with undo 
- Add text command and macro capability
- Measurement Tools: distance, angle, ...
- Add mesh editing and topology tools

## Contributing to Modthis
 
* You are welcome to take this code, make your own improvements, and make it your own.


## Copyright

Copyright (c) 2026 Jerry Radke, radker.com, [MIT license](./license.txt)

