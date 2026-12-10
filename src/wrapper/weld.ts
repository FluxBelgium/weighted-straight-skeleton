import { Skeleton, Vertex } from './types';

/**
 * The scale CGAL's noise grows with: coordinates cross the WebAssembly boundary as float32, whose precision is relative
 * to the largest of them, and its constructions err relative to the shape's extent.
 */
export function scaleOf(points: ReadonlyArray<ReadonlyArray<number>>): number {
	let [minX, minY, maxX, maxY] = [Infinity, Infinity, -Infinity, -Infinity];
	for (const [x, y] of points) {
		minX = Math.min(minX, x);
		minY = Math.min(minY, y);
		maxX = Math.max(maxX, x);
		maxY = Math.max(maxY, y);
	}
	const extent = Math.max(maxX - minX, maxY - minY);
	const largest = Math.max(Math.abs(minX), Math.abs(minY), Math.abs(maxX), Math.abs(maxY));
	const scale = Math.max(extent, largest);
	return scale > 0 && isFinite(scale) ? scale : 1;
}

/** The default weld tolerance, relative to the scale. */
export const WELD_PER_SCALE = 1e-5;

/**
 * Merges the vertices closer than `tolerance`, which CGAL can return twice at one point, drops the polygon edges that
 * leaves empty, and the vertices no polygon uses. Merged vertices keep the lowest index, so input vertices keep theirs.
 */
export function weldSkeleton({ vertices, polygons }: Skeleton, tolerance: number): Skeleton {
	const parent = vertices.map((_, index) => index);
	const find = (i: number): number => {
		while (parent[i] !== i) i = parent[i] = parent[parent[i]];
		return i;
	};
	vertices.forEach((a, i) => {
		for (let j = i + 1; j < vertices.length; j++) {
			const b = vertices[j];
			if (Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) < tolerance) {
				const [ri, rj] = [find(i), find(j)];
				parent[Math.max(ri, rj)] = Math.min(ri, rj);
			}
		}
	});

	const welded = polygons.map((polygon) =>
		polygon.map(find).filter((index, i, all) => index !== all[(i + 1) % all.length])
	);
	const used = new Set<number>();
	welded.forEach((polygon) => polygon.forEach((index) => used.add(index)));
	const kept = new Map<number, number>();
	const compacted: Vertex[] = [];
	vertices.forEach((vertex, index) => {
		if (!used.has(index)) return;
		kept.set(index, compacted.length);
		compacted.push(vertex);
	});
	return { vertices: compacted, polygons: welded.map((polygon) => polygon.map((index) => kept.get(index))) };
}
