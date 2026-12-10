//@ts-ignore
import Module from '../core/build/main.js';
import { equalRidges, EqualRidges, EqualRidgesOptions } from './equalRidges';
import { Polygon, Skeleton, Vertex } from './types';
import { scaleOf, WELD_PER_SCALE, weldSkeleton } from './weld';

export type { EqualRidges, EqualRidgesOptions, Polygon, Skeleton, Vertex };

interface WasmModule {
	HEAPU8: Uint8Array;
	HEAPU32: Uint32Array;
	HEAPF32: Float32Array;
	_malloc(size: number): number;
	_free(ptr: number): void;
	stackSave(): number;
	stackRestore(pointer: number): void;
	_create_weighted_straight_skeleton(ptr: number, weightsPtr: number, rowSizesPtr: number, rowCount: number): number;
}

export class SkeletonBuilder {
	private static module: WasmModule = null;

	/**
	 * Initializes the WebAssembly module. Must be called before any other method.
	 */
	public static async init(): Promise<void> {
		if (this.module) return;
		this.module = await Module();
	}

	/**
	 * Builds a skeleton from a GeoJSON polygon.
	 * @see buildFromPolygon
	 */
	public static buildFromGeoJSONPolygon(polygon: GeoJSON.Polygon, weights?: number[][]): Skeleton | null {
		return this.buildFromPolygon(polygon.coordinates, weights);
	}

	/**
	 * Builds a skeleton from a polygon represented as an array of rings.
	 * The polygon must have at least one ring. The first ring is always the outer ring, and the rest are inner rings.
	 * Outer rings must be counter-clockwise oriented and inner rings must be clockwise oriented.
	 * All rings must be weakly simple, without repeated consecutive vertices.
	 * Each ring must have a duplicate of the first vertex at the end.
	 * @param coordinates The polygon represented as an array of rings.
	 * @param weights One row per ring, one weight per edge: `weights[r][i]` is the edge from vertex `i` to vertex `i + 1`
	 * of ring `r`. A weight is the slope of its face (tan of its pitch). Omitted, every weight is 1, which gives the
	 * unweighted straight skeleton.
	 * @returns The skeleton, its faces in edge order, or null where CGAL could not build it: where it throws, where a ring
	 * is not simple or not oriented, and where the build runs away, which the module stops within milliseconds.
	 */
	public static buildFromPolygon(coordinates: number[][][], weights?: number[][]): Skeleton | null {
		this.checkModule();

		const rowWeights = weights ?? coordinates.map((ring) => new Array<number>(ring.length - 1).fill(1));
		this.validateWeights(coordinates, rowWeights);

		const inputBuffer = this.serializeInput(coordinates);
		const inputPtr = this.module._malloc(inputBuffer.byteLength);
		this.module.HEAPU8.set(new Uint8Array(inputBuffer), inputPtr);

		// CGAL gives weight k to the edge that ends at vertex k, so each row shifts by one.
		const cgalWeights = new Float32Array(
			[].concat(...rowWeights.map((row) => [row[row.length - 1], ...row.slice(0, -1)]))
		);
		const weightsPtr = this.module._malloc(cgalWeights.byteLength);
		this.module.HEAPF32.set(cgalWeights, weightsPtr / 4);

		const rowSizes = new Uint32Array(rowWeights.map((row) => row.length));
		const rowSizesPtr = this.module._malloc(rowSizes.byteLength);
		this.module.HEAPU32.set(rowSizes, rowSizesPtr / 4);

		let ptr = 0;
		const stack = this.module.stackSave();
		try {
			ptr = this.module._create_weighted_straight_skeleton(inputPtr, weightsPtr, rowSizesPtr, rowSizes.length);
		} catch {
			// The module catches what CGAL throws, but a C++ exception that escapes it, as running out of memory, crosses
			// into JS past the frames that would have restored the stack.
			this.module.stackRestore(stack);
		} finally {
			this.module._free(inputPtr);
			this.module._free(weightsPtr);
			this.module._free(rowSizesPtr);
		}

		if (ptr === 0) {
			return null;
		}

		const { vertices, polygons } = this.parseSkeleton(ptr);
		this.module._free(ptr);

		const faces = this.facesByEdge(polygons, rowSizes);
		return faces && { vertices, polygons: faces };
	}

	/**
	 * Builds the skeleton of one ring with every ridge at one height, by reweighting its faces: a weight is a face's
	 * slope, so steepening or flattening a wing moves its ridge. Opposite faces of a standalone wing keep one slope; a wall
	 * running along two parallel wings of different widths holds one plane while each opposite wall adjusts to meet it.
	 * @param ring A counter-clockwise ring, its first vertex repeated at the end, to within `options.weld`. Holes are not
	 * supported.
	 * @param options Tolerances, in the ring's units. They default to fractions of its scale.
	 * @returns The skeleton, welded, with its weights, or null where the ring is not counter-clockwise, CGAL cannot build
	 * it, or no weighting levels its ridges, as an L whose wing is wider than long, its outer wall carrying both ridges.
	 */
	public static buildWithEqualRidges(ring: number[][], options?: EqualRidgesOptions): EqualRidges | null {
		this.checkModule();
		return equalRidges((points, weights) => this.buildFromPolygon([points], [weights]), ring, options);
	}

	/**
	 * Merges the skeleton vertices closer than `tolerance`, which CGAL can return twice at one point, and drops the
	 * polygon edges that leaves empty and the vertices no polygon uses. Input vertices keep their indices.
	 * @param tolerance A distance, in the skeleton's units. Defaults to 1e-5 of its scale.
	 */
	public static weld(skeleton: Skeleton, tolerance = scaleOf(skeleton.vertices) * WELD_PER_SCALE): Skeleton {
		return weldSkeleton(skeleton, tolerance);
	}

	/**
	 * CGAL creates one face per input vertex, for the edge that ends at that vertex, and starts the face there. Moves each
	 * face to the index of its edge, starting with the edge's two vertices. Null where the faces are not laid out that way,
	 * as where CGAL dropped a repeated vertex.
	 */
	private static facesByEdge(polygons: Polygon[], ringSizes: Uint32Array): Polygon[] | null {
		const faces: Polygon[] = [];
		let offset = 0;
		for (const size of ringSizes) {
			for (let start = offset; start < offset + size; start++) {
				const end = offset + ((start - offset + 1) % size);
				const face = polygons[end];
				if (!face || face[0] !== end || face[face.length - 1] !== start) return null;
				faces.push([start, ...face.slice(0, -1)]);
			}
			offset += size;
		}
		return faces.length === polygons.length ? faces : null;
	}

	private static parseSkeleton(ptr: number): Skeleton {
		let offset = ptr / 4;
		const arrayU32 = this.module.HEAPU32;
		const arrayF32 = this.module.HEAPF32;

		const vertices: Vertex[] = [];
		const polygons: Polygon[] = [];

		const vertexCount = arrayU32[offset++];

		for (let i = 0; i < vertexCount; i++) {
			const x = arrayF32[offset++];
			const y = arrayF32[offset++];
			const time = arrayF32[offset++];

			vertices.push([x, y, time]);
		}

		let polygonVertexCount = arrayU32[offset++];

		while (polygonVertexCount > 0) {
			const polygon: Polygon = [];

			for (let i = 0; i < polygonVertexCount; i++) {
				polygon.push(arrayU32[offset++]);
			}

			polygons.push(polygon);
			polygonVertexCount = arrayU32[offset++];
		}

		return { vertices, polygons };
	}

	private static validateWeights(coordinates: number[][][], weights: number[][]): void {
		if (weights.length !== coordinates.length) {
			throw new Error('Weights must have one row per ring of the polygon.');
		}
		for (let i = 0; i < weights.length; i++) {
			if (weights[i].length !== coordinates[i].length - 1) {
				throw new Error(`Weights for ring ${i} must have one value per edge (${coordinates[i].length - 1}).`);
			}
			if (weights[i].some((weight) => !(weight > 0))) {
				throw new Error(`Weights for ring ${i} must all be greater than 0.`);
			}
		}
	}

	private static checkModule(): void {
		if (this.module === null) {
			throw new Error('The WebAssembly module has not been initialized, call SkeletonBuilder.init() first.');
		}
	}

	private static serializeInput(input: number[][][]): ArrayBuffer {
		let size = 1;

		for (const ring of input) {
			size += 1 + (ring.length - 1) * 2;
		}

		const uint32Array = new Uint32Array(size);
		const float32Array = new Float32Array(uint32Array.buffer);
		let offset = 0;

		for (const ring of input) {
			uint32Array[offset++] = ring.length - 1;

			for (let i = 0; i < ring.length - 1; i++) {
				float32Array[offset++] = ring[i][0];
				float32Array[offset++] = ring[i][1];
			}
		}

		uint32Array[offset++] = 0;

		return float32Array.buffer;
	}
}
