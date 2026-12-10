//@ts-ignore
import Module from '../core/build/main.js';

interface WasmModule {
	HEAPU8: Uint8Array;
	HEAPU32: Uint32Array;
	HEAPF32: Float32Array;
	_malloc(size: number): number;
	_free(ptr: number): void;
	_create_weighted_straight_skeleton(ptr: number, weightsPtr: number, rowSizesPtr: number, rowCount: number): number;
}

/**
 * Each skeleton vertex is represented by x, y and time.
 * Time is the height of the vertex: an edge of weight w rises w per unit of distance travelled inward.
 */
export type Vertex = [number, number, number];

/**
 * Each polygon is represented by an array of vertex indices.
 */
export type Polygon = number[];

/**
 * Straight skeleton calculation result.
 * `vertices` starts with the input vertices, ring after ring in input order, without the closing duplicates.
 * `polygons[i]` is the face of edge `i`, edges numbered ring after ring, and starts with that edge's two vertices.
 */
export interface Skeleton {
	vertices: Vertex[];
	polygons: Polygon[];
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
	 * @returns The skeleton, its faces in edge order, or null where CGAL could not build it.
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

		const ptr = this.module._create_weighted_straight_skeleton(inputPtr, weightsPtr, rowSizesPtr, rowSizes.length);

		this.module._free(inputPtr);
		this.module._free(weightsPtr);
		this.module._free(rowSizesPtr);

		if (ptr === 0) {
			return null;
		}

		const { vertices, polygons } = this.parseSkeleton(ptr);
		this.module._free(ptr);

		const faces = this.facesByEdge(polygons, rowSizes);
		return faces && { vertices, polygons: faces };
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
