# weighted-straight-skeleton

![](https://i.imgur.com/usIo8zU.png)

This is a TypeScript library that wraps the basic functionality of CGAL's [weighted straight skeleton implementation](https://www.cgal.org/2023/05/09/improved_straight_skeleton/) using Wasm (WebAssembly).
You can use this library to generate weighted straight skeletons of polygons with or without holes.

## Installation

`npm i weighted-straight-skeleton`

## Usage

```typescript
import { SkeletonBuilder } from 'weighted-straight-skeleton';

await SkeletonBuilder.init(); // once

// Outer ring counter-clockwise, holes clockwise, each ring closed (first vertex repeated at the end).
const ring = [[0, 0], [20, 0], [20, 20], [14, 20], [14, 10], [0, 10], [0, 0]];

// One weight per edge: weights[r][i] is the edge from vertex i to vertex i + 1 of ring r.
// A weight is the slope of its face (tan of its pitch). Omit weights for the plain straight skeleton.
const skeleton = SkeletonBuilder.buildFromPolygon([ring], [[1, 5 / 3, 1, 5 / 3, 1, 1]]);

if (skeleton !== null) {
	skeleton.vertices; // [x, y, time][]: time is the vertex height
	skeleton.polygons; // number[][]: polygons[i] is the face of edge i, as vertex indices starting with i and i + 1
}
```

The result has the same shape as [`straight-skeleton`](https://github.com/StrandedKitty/straight-skeleton)'s, and with
every weight at 1 it is the same skeleton.

### Input requirements

- Input polygon must have at least one ring.
- The first ring is always the outer ring, and the rest are inner rings.
- Outer rings must be counter-clockwise oriented and inner rings must be clockwise oriented.
- All rings must be weakly simple, without repeated consecutive vertices.
- Each ring must have a duplicate of the first vertex at the end.
- Weights, when given, must have one row per ring and one value per edge, all greater than 0.

## Development

Note: Tested with emscripten version 3.1.16

1. Clone this repository.
2. Run `pnpm install` to install dependencies.
3. Optionally, rebuild the Wasm module:
   1. Install [Emscripten](https://emscripten.org/docs/getting_started/downloads.html) and make sure that it's in your PATH.
   2. `cd src/core`, then `sh ./install_libraries.sh` to download and unpack all dependencies.
   3. `mkdir build && cd build` to create a build directory.
   4. `emcmake cmake ..` to generate the build files.
   5. `emmake make` to build the Wasm module. Rerun this whenever your .cpp files change.
4. Run `pnpm run build` to build the library or `pnpm run dev` to start a development server that watches for changes.

## References

* [CGAL straight skeleton user manual](https://doc.cgal.org/latest/Straight_skeleton_2/index.html)
