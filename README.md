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
every weight at 1 it is the same skeleton. `buildFromPolygon` returns null where CGAL cannot build the skeleton, including
where it throws, where a ring is not simple or not oriented as below, and where the build runs away.

Every call ends in bounded time. In Wasm, CGAL's predicates decide in plain doubles, and on some inputs, weighted ones in
particular, they leave the skeleton inconsistent, so that one of CGAL's loops would never end. Each loop of the build is
capped, at a step count far above what a valid build takes, and a build that reaches it stops within milliseconds and
returns null. The cap is a patch to CGAL, `src/core/patches/`, which `install_libraries.sh` applies.

### Every ridge at one height

```typescript
const result = SkeletonBuilder.buildWithEqualRidges(ring, { weld: 1e-2, epsilon: 1e-4 }); // options optional

if (result !== null) {
	result.skeleton; // welded, every ridge exactly at result.height, polygons[i] the face of edge i
	result.weights; // the slope of each edge's face, as buildFromPolygon takes them
	result.slopeRatio; // the steepest weight over the gentlest
}
```

On a plain straight skeleton a narrow wing's ridge stands lower than a wide one's. `buildWithEqualRidges` reweights the
faces until every ridge stands at one height:

- Opposite faces of a standalone wing keep one slope, and so do the faces around a pyramid's apex.
- A wall running along two parallel wings of different widths holds one plane while each opposite wall adjusts to meet
  it.
- A hip end takes the steeper of its two neighbours.
- A rectilinear L is solved in closed form: the narrower wing is steepened to the wider one's height.
- Otherwise three target heights are tried (the lowest ridge, the geometric mean, the highest ridge), and the solution
  with the smallest `slopeRatio` wins; a later one must beat an earlier one by more than 0.1 %.

It takes one counter-clockwise closed ring, without holes, and returns null where the ring is clockwise, CGAL cannot
build it, or no weighting levels its ridges. The common case of the last: an L whose second wing is wider than long, its
outer wall carrying both ridges, which then share its one slope. `SkeletonBuilder.weld(skeleton, tolerance)` gives the
plain skeleton the same welding, to fall back on.

The options are in the ring's units: `weld`, the distance under which two skeleton vertices are one point, and
`epsilon`, the height under which a vertex stands on the eaves. Both default to fractions of the ring's scale (its
largest coordinate or its extent). Coordinates cross into the Wasm module as float32, so keep rings near the origin.

The solver calls CGAL up to a few dozen times per ring. A weighting on which CGAL would loop forever returns null, as
above, and the solver tries its next one.

### Input requirements

- Input polygon must have at least one ring.
- The first ring is always the outer ring, and the rest are inner rings.
- Outer rings must be counter-clockwise oriented and inner rings must be clockwise oriented.
- All rings must be simple: no ring may touch or cross itself, nor repeat a vertex. Consecutive collinear vertices are
  fine.
- Each ring must have a duplicate of the first vertex at the end.
- Weights, when given, must have one row per ring and one value per edge, all greater than 0.

## Development

Note: Tested with emscripten version 3.1.27, the first to build an ES module that runs on Node (`-sEXPORT_ES6`).

1. Clone this repository.
2. Run `pnpm install` to install dependencies.
3. Optionally, rebuild the Wasm module:
   1. Install [Emscripten](https://emscripten.org/docs/getting_started/downloads.html) and make sure that it's in your PATH.
   2. `cd src/core`, then `sh ./install_libraries.sh` to download and unpack all dependencies, and patch CGAL.
   3. `mkdir build && cd build` to create a build directory.
   4. `emcmake cmake ..` to generate the build files.
   5. `emmake make` to build the Wasm module. Rerun this whenever your .cpp files change.
4. Run `pnpm run build` to build the library or `pnpm run dev` to start a development server that watches for changes.
5. Run `pnpm test` to test the built library (`dist/index.node.mjs`).
6. Optionally, `node test/fuzz-loop.mjs [seconds] [workers]` builds random rings with random weights, each call in a
   worker, and saves any call that does not return within 2 s to `test/fixtures/`.

## References

* [CGAL straight skeleton user manual](https://doc.cgal.org/latest/Straight_skeleton_2/index.html)
