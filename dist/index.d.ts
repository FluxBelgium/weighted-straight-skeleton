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
 */
interface Skeleton {
    vertices: Vertex[];
    polygons: Polygon[];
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
     * All rings must be weakly simple.
     * Each ring must have a duplicate of the first vertex at the end.
     * @param coordinates The polygon represented as an array of rings.
     * @param weights One row per ring, one weight per edge: `weights[r][i]` is the edge from vertex `i` to vertex `i + 1`
     * of ring `r`. A weight is the slope of its face (tan of its pitch). Omitted, every weight is 1, which gives the
     * unweighted straight skeleton.
     */
    static buildFromPolygon(coordinates: number[][][], weights?: number[][]): Skeleton | null;
    private static parseSkeleton;
    private static validateWeights;
    private static checkModule;
    private static serializeInput;
}

export { SkeletonBuilder };
export type { Polygon, Skeleton, Vertex };
