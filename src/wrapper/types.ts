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
