/**
 * Each skeleton vertex is represented by x, y and time.
 * Time is the height of the vertex: an edge of weight w rises w per unit of distance travelled inward.
 */
type Vertex = [number, number, number];
/**
 * Each polygon is represented by an array of vertex indices.
 */
type Polygon = number[];
/**
 * Straight skeleton calculation result.
 * `vertices` starts with the input vertices, ring after ring in input order, without the closing duplicates.
 * `polygons[i]` is the face of edge `i`, edges numbered ring after ring, and starts with that edge's two vertices.
 */
interface Skeleton {
    vertices: Vertex[];
    polygons: Polygon[];
}

interface EqualRidgesOptions {
    /**
     * Distance under which two skeleton vertices are one point: CGAL can return a point twice, a hair apart. Defaults to
     * 1e-5 of the ring's scale, its largest coordinate or its extent, whichever is larger.
     */
    weld?: number;
    /** Height under which a vertex stands on the eaves, and under which two heights are one. Defaults to 1e-7 of the scale. */
    epsilon?: number;
}
interface EqualRidges {
    /** The skeleton, its coincident vertices welded and its ridges exactly at `height`. `polygons[i]` is the face of edge `i`. */
    skeleton: Skeleton;
    /** One per edge, as `buildFromPolygon` takes them: the slope of each face. */
    weights: number[];
    /** The height every ridge stands at. */
    height: number;
    /** The steepest weight over the gentlest. */
    slopeRatio: number;
}

declare class SkeletonBuilder {
    private static module;
    /**
     * Initializes the WebAssembly module. Must be called before any other method.
     */
    static init(): Promise<void>;
    /**
     * Builds a skeleton from a GeoJSON polygon.
     * @see buildFromPolygon
     */
    static buildFromGeoJSONPolygon(polygon: GeoJSON.Polygon, weights?: number[][]): Skeleton | null;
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
    static buildFromPolygon(coordinates: number[][][], weights?: number[][]): Skeleton | null;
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
    static buildWithEqualRidges(ring: number[][], options?: EqualRidgesOptions): EqualRidges | null;
    /**
     * Merges the skeleton vertices closer than `tolerance`, which CGAL can return twice at one point, and drops the
     * polygon edges that leaves empty and the vertices no polygon uses. Input vertices keep their indices.
     * @param tolerance A distance, in the skeleton's units. Defaults to 1e-5 of its scale.
     */
    static weld(skeleton: Skeleton, tolerance?: number): Skeleton;
    /**
     * CGAL creates one face per input vertex, for the edge that ends at that vertex, and starts the face there. Moves each
     * face to the index of its edge, starting with the edge's two vertices. Null where the faces are not laid out that way,
     * as where CGAL dropped a repeated vertex.
     */
    private static facesByEdge;
    private static parseSkeleton;
    private static validateWeights;
    private static checkModule;
    private static serializeInput;
}

export { SkeletonBuilder };
export type { EqualRidges, EqualRidgesOptions, Polygon, Skeleton, Vertex };
