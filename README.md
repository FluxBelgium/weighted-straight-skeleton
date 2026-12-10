# weighted-straight-skeleton

![](https://i.imgur.com/usIo8zU.png)

Weighted straight skeletons of polygons, in the browser and in Node. Each edge of the polygon carries a weight, the slope
of the face that rises from it, so the skeleton is the roof those slopes make. The library also offers a solver that
reweights a footprint's faces until every ridge of its roof stands at one height.

## Where it comes from

The base is [StrandedKitty/straight-skeleton](https://github.com/StrandedKitty/straight-skeleton): a TypeScript library
whose computation is not written in TypeScript but taken from [CGAL](https://www.cgal.org/), the C++ computational
geometry library, compiled to WebAssembly with [Emscripten](https://emscripten.org/). This library keeps its structure,
its build and the shape of its result, `{ vertices, polygons }`.

On top of that base:

- [pcace/weighted-straight-skeleton](https://github.com/pcace/weighted-straight-skeleton) switched the C++ to CGAL
  5.6's [weighted straight skeleton](https://www.cgal.org/2023/05/09/improved_straight_skeleton/).
- This fork returns the skeleton itself instead of an extruded mesh, numbers its faces by edge, returns null where CGAL
  throws, compiles the WebAssembly with optimisation, and adds the equal-ridge solver.

The library is three layers:

1. **CGAL, compiled to WebAssembly** (`src/core`): a small C++ entry point reads the rings and weights, calls CGAL and
   writes the skeleton back. Emscripten compiles it, with CGAL and Boost, into one JavaScript file that embeds the
   WebAssembly binary.
2. **The wrapper** (`src/wrapper/index.ts`): `SkeletonBuilder` copies the input into the WebAssembly memory, calls CGAL,
   reads the result back and frees the memory.
3. **Plain TypeScript on top** (`src/wrapper/equalRidges.ts`, `src/wrapper/weld.ts`): the equal-ridge solver, which only
   calls the wrapper.

## Usage

### Installation

The library is not published on npm. Install it from GitHub:

```sh
npm install github:FluxBelgium/weighted-straight-skeleton#main
```

`dist/` is committed, so nothing builds on install. To move to the latest `main`, run
`npm update weighted-straight-skeleton` (with `-w <workspace>` in a monorepo). `npm install` alone keeps the commit
locked in `package-lock.json`.

### Building a skeleton

```typescript
import { SkeletonBuilder } from 'weighted-straight-skeleton';

await SkeletonBuilder.init(); // once, loads the WebAssembly module

// Outer ring counter-clockwise, holes clockwise, each ring closed (first vertex repeated at the end).
const ring = [[0, 0], [20, 0], [20, 20], [14, 20], [14, 10], [0, 10], [0, 0]];

// One weight per edge: weights[r][i] is the edge from vertex i to vertex i + 1 of ring r.
// A weight is the slope of its face (tan of its pitch). Omit weights for the plain straight skeleton.
// Here the 6 wide wing is 10 / 6 steeper than the 10 wide one, so both ridges stand at 5.
const skeleton = SkeletonBuilder.buildFromPolygon([ring], [[1, 5 / 3, 5 / 3, 5 / 3, 1, 1]]);

if (skeleton !== null) {
	skeleton.vertices; // [x, y, time][]: time is the vertex height
	skeleton.polygons; // number[][]: polygons[i] is the face of edge i, as vertex indices starting with i and i + 1
}
```

`buildFromGeoJSONPolygon(polygon, weights?)` does the same from a GeoJSON polygon. With every weight at 1 the result is
the same skeleton as `straight-skeleton`'s. `vertices` starts with the input vertices, ring after ring, without the
closing duplicates. Both methods return null where CGAL cannot build the skeleton, including where it throws.

Input requirements:

- The polygon has at least one ring. The first ring is the outer ring, the others are holes.
- The outer ring is counter-clockwise, holes are clockwise.
- Every ring is weakly simple, without repeated consecutive vertices, and repeats its first vertex at the end.
- Weights, when given, have one row per ring and one value per edge, all greater than 0.

### Every ridge at one height

On a plain straight skeleton, a narrow wing's ridge stands lower than a wide one's. `buildWithEqualRidges` reweights the
faces until every ridge stands at one height:

```typescript
const result = SkeletonBuilder.buildWithEqualRidges(ring, { weld: 1e-2, epsilon: 1e-4 }); // options optional

if (result !== null) {
	result.skeleton; // welded, every ridge exactly at result.height, polygons[i] the face of edge i
	result.weights; // the slope of each edge's face, as buildFromPolygon takes them
	result.slopeRatio; // the steepest weight over the gentlest
}
```

How it decides the slopes:

- Opposite faces of a standalone wing keep one slope, and so do the faces around a pyramid's apex.
- A wall running along two parallel wings of different widths holds one plane, while each opposite wall adjusts to meet
  it.
- A hip end takes the steeper of its two neighbours.
- A rectilinear L is solved in closed form: the narrower wing is steepened to the wider one's height.
- Otherwise three target heights are tried (the lowest ridge, the geometric mean, the highest ridge), and the solution
  with the smallest `slopeRatio` wins. A later one must beat an earlier one by more than 0.1 %.

It takes one counter-clockwise closed ring, without holes. It returns null where the ring is clockwise, where CGAL cannot
build it, or where no weighting levels its ridges. The common case of the last is an L whose second wing is wider than
long: its outer wall carries both ridges, which then share its one slope. To fall back on the plain skeleton with the
same welding, pass it to `SkeletonBuilder.weld(skeleton, tolerance)`.

The options are in the ring's units:

- `weld` is the distance under which two skeleton vertices are one point.
- `epsilon` is the height under which a vertex stands on the eaves.

Both default to fractions of the ring's scale, its largest coordinate or its extent.

### Limits

- Coordinates and weights cross into the WebAssembly module as float32: keep rings near the origin.
- CGAL can loop forever on some weightings. It is rare, but nothing times it out, and the solver calls CGAL up to a few
  dozen times per ring: run it in a worker where a freeze matters.

## How to change and build the library

### Layout

| Path                            | What it is                                                                            | Committed |
| ------------------------------- | ------------------------------------------------------------------------------------- | --------- |
| `src/core/main.cpp`             | The C++ entry point: decodes rings and weights, calls CGAL, encodes the result        | yes       |
| `src/core/CMakeLists.txt`       | The Emscripten build, Release by default                                              | yes       |
| `src/core/install_libraries.sh` | Downloads CGAL 5.6.2, Boost 1.87.0, GMP 6.2.1 and MPFR 4.2.0 into `src/core/lib`      | yes       |
| `src/core/lib/`                 | The downloaded C++ libraries                                                          | no        |
| `src/core/build/main.js`        | Emscripten's output, the WebAssembly embedded in it                                   | yes       |
| `src/wrapper/index.ts`          | `SkeletonBuilder`: memory, buffers, face order, CGAL errors                           | yes       |
| `src/wrapper/equalRidges.ts`    | The equal-ridge solver                                                                | yes       |
| `src/wrapper/weld.ts`           | Vertex welding                                                                        | yes       |
| `src/wrapper/types.ts`          | `Vertex`, `Polygon`, `Skeleton`                                                       | yes       |
| `dist/`                         | Rollup's bundles: `index.js` (browser, UMD), `index.node.js` (CommonJS), `index.d.ts` | yes       |
| `test/`                         | Tests (`node:test`), run on `dist/index.node.js`                                      | yes       |

`src/core/build/main.js` and `dist/` are committed because the library installs from GitHub and nothing builds on
install. Commit them together with the source they come from.

### Setting up

1. Install Node 18 or later and [pnpm](https://pnpm.io/), then run `pnpm install`.
2. Only to change the C++:
   1. Install Emscripten 3.1.16, the version the module is tested with, and CMake 3.14 or later:

      ```sh
      git clone https://github.com/emscripten-core/emsdk.git
      cd emsdk && ./emsdk install 3.1.16 && ./emsdk activate 3.1.16
      ```

   2. Put it on the `PATH` in every new shell: `source <emsdk>/emsdk_env.sh`.
   3. Download the C++ libraries, once: `cd src/core && sh ./install_libraries.sh` (needs `wget`).

### Changing the TypeScript

1. Edit `src/wrapper/`.
2. Run `pnpm run build` to rebuild `dist/`, or `pnpm run dev` to rebuild it on every change.
3. Run `pnpm test`.
4. Commit the source and `dist/` together.

### Changing the C++

1. Edit `src/core/main.cpp`. If the change touches the data crossing the boundary, change the wrapper to match (see
   below).
2. Run `pnpm run embuild`, with Emscripten on the `PATH`. It rebuilds `src/core/build/main.js`, in about half a minute.
3. Run `pnpm run build` to embed the new module in `dist/`, then `pnpm test`.
4. Commit the source, `src/core/build/main.js` and `dist/` together.

The data crossing the boundary:

- **Rings**, written by `serializeInput`: for each ring, its vertex count (uint32) and then its vertices as float32
  `x, y` pairs, without the closing duplicate. A 0 count ends the list.
- **Weights**: one float32 per edge, the rows of all rings back to back, and the size of each row (uint32). CGAL gives
  weight `k` to the edge that ends at vertex `k`, so the wrapper rotates each row by one.
- **Skeleton**, read by `parseSkeleton`: the vertex count (uint32), the vertices as float32 `x, y, time` triples, then
  each face as its vertex count (uint32) followed by its vertex indices (uint32). A 0 count ends the faces. A null
  pointer means CGAL built nothing.

`facesByEdge` then moves CGAL's faces, which it numbers by the edge's end vertex, to the index of their edge.

Two more things to know:

- **Exports**: a new C++ function goes into `EXPORTED_FUNCTIONS` in `CMakeLists.txt`, and into the `WasmModule`
  interface in `src/wrapper/index.ts`.
- **Build type**: the build is Release (`-O3`) unless CMake is given another type. A debug build is
  `cd src/core/build && emcmake cmake .. -DCMAKE_BUILD_TYPE=Debug && emmake make`. CMake keeps that type for later
  builds until `-DCMAKE_BUILD_TYPE=Release` sets it back. An unoptimised build runs about 6 times slower.

### Shipping a change

1. Work on a branch and open a pull request into `main`.
2. Once it is merged, projects that follow `#main` pick it up with `npm update weighted-straight-skeleton`.

## References

- [CGAL straight skeleton user manual](https://doc.cgal.org/latest/Straight_skeleton_2/index.html)
- [CGAL 5.6's weighted straight skeleton](https://www.cgal.org/2023/05/09/improved_straight_skeleton/)
- [Emscripten](https://emscripten.org/docs/getting_started/downloads.html)

## License

MIT, see [LICENSE](LICENSE).
