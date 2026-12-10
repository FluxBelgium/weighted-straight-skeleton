import { Skeleton, Vertex } from './types';
import { scaleOf, WELD_PER_SCALE, weldSkeleton } from './weld';

/** Builds one ring's skeleton under one weight per edge, as `SkeletonBuilder.buildFromPolygon` does. */
export type RingBuilder = (ring: number[][], weights: number[]) => Skeleton | null;

export interface EqualRidgesOptions {
	/**
	 * Distance under which two skeleton vertices are one point: CGAL can return a point twice, a hair apart. Defaults to
	 * 1e-5 of the ring's scale, its largest coordinate or its extent, whichever is larger.
	 */
	weld?: number;
	/** Height under which a vertex stands on the eaves, and under which two heights are one. Defaults to 1e-7 of the scale. */
	epsilon?: number;
}

export interface EqualRidges {
	/** The skeleton, its coincident vertices welded and its ridges exactly at `height`. `polygons[i]` is the face of edge `i`. */
	skeleton: Skeleton;
	/** One per edge, as `buildFromPolygon` takes them: the slope of each face. */
	weights: number[];
	/** The height every ridge stands at. */
	height: number;
	/** The steepest weight over the gentlest. */
	slopeRatio: number;
}

const MAX_ROUNDS = 25;
/** Ridges this close, relative to their height, count as level during iteration. */
const LEVEL_TOLERANCE = 1e-4;
/** Weights this close count as one. */
const WEIGHT_TOLERANCE = 1e-4;
/** Sine of the angle under which a face outline turning back counts as folding onto itself, and two walls as parallel. */
const FOLD_TOLERANCE = 1e-2;
/** How much gentler, relatively, a later strategy must be to win: solutions only level to `LEVEL_TOLERANCE`. */
const RATIO_TOLERANCE = 1e-3;
/** CGAL gives up or folds a face under float32 quantization where events coincide; a small relative nudge clears it. */
const NUDGES = [1, 1 + 1e-5, 1 - 1e-5, 1 + 5e-5, 1 - 5e-5];
/** The default epsilon, relative to the scale. */
const EPSILON_PER_SCALE = 1e-7;

/**
 * Which height the ridges are brought to, between the lowest and the highest, and what a face reaching ridges at
 * different heights does: `follow` raises or lowers it with its highest ridge, `hold` keeps its slope, as a wall running
 * along two wings needs to keep the one plane it carries. Different footprints level out under different strategies, so
 * each is tried, in this order of preference.
 */
type Strategy = { target: (low: number, high: number) => number; shared: 'follow' | 'hold' };

const STRATEGIES: ReadonlyArray<Strategy> = [
	{ target: (low) => low, shared: 'hold' },
	{ target: (low, high) => Math.sqrt(low * high), shared: 'hold' },
	{ target: (_, high) => high, shared: 'follow' },
];

/**
 * Per ring edge: the heights of the tops its face reaches (ridges, or the apex of a pyramid), none for a hip end, the
 * faces that must share its slope as one group id, and whether it faces more than one opposite wall across ridges (so it
 * cannot share one slope with all of them).
 */
type Face = { tops: number[]; group: number; shared: boolean };
type Built = { skeleton: Skeleton; faces: Face[] };

/**
 * The skeleton of a counter-clockwise closed ring with every ridge at one height, reweighting its faces: a face's weight
 * is its slope, so steepening or flattening a wing moves its ridge. Opposite faces of a standalone wing keep one slope;
 * a wall running along two parallel wings of different widths holds one plane while each opposite wall adjusts to meet
 * it level. Null where the ring is not counter-clockwise, CGAL cannot build it, or no weighting levels its ridges.
 */
export function equalRidges(build: RingBuilder, ring: number[][], options: EqualRidgesOptions = {}): EqualRidges | null {
	if (ring.length < 4) return null;
	const scale = scaleOf(ring);
	const weld = options.weld ?? scale * WELD_PER_SCALE;
	const epsilon = options.epsilon ?? scale * EPSILON_PER_SCALE;
	const [first, last] = [ring[0], ring[ring.length - 1]];
	if (Math.hypot(last[0] - first[0], last[1] - first[1]) > weld) {
		throw new Error('The ring must be closed: its last vertex repeats its first.');
	}
	if (signedArea(ring) <= 0) return null;
	return new Leveler(build, ring, weld, epsilon).solve();
}

class Leveler {
	private readonly cache = new Map<string, Built | null>();
	/** Minimum length a natural ridge needs so welding does not collapse it into a point. */
	private readonly minRidgeLength: number;

	constructor(
		private readonly buildRing: RingBuilder,
		private readonly ring: number[][],
		private readonly weld: number,
		private readonly epsilon: number
	) {
		this.minRidgeLength = weld * 5;
	}

	solve(): EqualRidges | null {
		const ones = new Array<number>(this.ring.length - 1).fill(1);
		const plain = this.build(ones);
		const heights = plain ? flatten(plain.faces.map((face) => face.tops)) : [];
		if (!plain || !heights.length) return null;
		if (spread(heights) <= this.epsilon) {
			return { skeleton: plain.skeleton, weights: ones, height: Math.max(...heights), slopeRatio: 1 };
		}

		const [low, high] = [Math.min(...heights), Math.max(...heights)];
		return (
			this.rectilinearL() ??
			gentlest(STRATEGIES.map(({ target, shared }) => this.steer(plain.faces, target(low, high), shared)))
		);
	}

	/**
	 * A rectilinear L, two perpendicular symmetric ridges meeting at the inner corner: the narrower wing steepened to the
	 * wider one's height. A wing too short to keep a ridge past the corner gives its hip end the other wing's slope, which
	 * keeps the slope ratio at `wMax / wMin` (and the hip vanishes on a gable roof). The unweighted skeleton's topology
	 * flips or collapses to an apex on such wings, so this does not go through `steer`.
	 */
	private rectilinearL(): EqualRidges | null {
		const ring = this.ring;
		if (ring.length !== 7) return null;
		const edges = ring.slice(0, 6).map(([x, y], i) => {
			const [nextX, nextY] = ring[i + 1];
			return { dx: nextX - x, dy: nextY - y, length: Math.hypot(nextX - x, nextY - y) };
		});

		let reflex = -1;
		for (const [i, { dx, dy, length }] of edges.entries()) {
			const before = edges[(i + 5) % 6];
			if (length < this.epsilon || before.length < this.epsilon) return null;
			if (Math.abs(before.dx * dx + before.dy * dy) > FOLD_TOLERANCE * before.length * length) return null;
			if (before.dx * dy - before.dy * dx < 0) {
				if (reflex !== -1) return null;
				reflex = i;
			}
		}
		if (reflex === -1) return null;

		// From the inner corner on: the inner wall of wing 2, its end, its outer wall, then wing 1's outer wall, end, inner wall.
		const length = (offset: number) => edges[(reflex + offset) % 6].length;
		const [w2, l2, l1, w1] = [length(1), length(2), length(3), length(4)];
		const wMax = Math.max(w1, w2);
		const [s1, s2] = [wMax / w1, wMax / w2];
		const halfSum = (w1 + w2) / 2;
		const end1 = l1 - halfSum > this.minRidgeLength ? s1 : s2;
		const end2 = l2 - halfSum > this.minRidgeLength ? s2 : s1;
		const byOffset = [s2, end2, s2, s1, end1, s1];
		const weights = edges.map((_, i) => byOffset[(i - reflex + 6) % 6]);
		return this.leveledAt(weights, wMax / 2);
	}

	/** The skeleton under these weights, when its ridges come out level at `height`. */
	private leveledAt(weights: number[], height: number): EqualRidges | null {
		const built = weights.every((weight) => weight > 0) ? this.build(weights) : null;
		const tops = built ? flatten(built.faces.map((face) => face.tops)) : [];
		if (!built || !tops.length || spread(tops) > Math.max(LEVEL_TOLERANCE * height, this.weld)) return null;
		return this.snapped(built.skeleton, weights, height);
	}

	/**
	 * Moves each group's weight until its ridge stands at `target`, re-solving the skeleton every round. A hip end, which
	 * has no ridge to bring to height, takes the steeper of its two neighbours so an asymmetric ridge end never eats its
	 * own ridge (on a symmetric wing both neighbours share one slope).
	 */
	private steer(plainFaces: Face[], target: number, shared: Strategy['shared']): EqualRidges | null {
		let faces = plainFaces;
		let weights: number[] = faces.map(() => 1);
		let previous: { weights: number[]; heights: Array<number | undefined> } | undefined;

		for (let round = 0; round < MAX_ROUNDS; round++) {
			const groupTops = topsByGroup(faces);
			const heights = faces.map((face) => steeringHeight(groupTops.get(face.group) ?? [], face.shared, shared));
			const steered = weights.map((weight, i) => {
				const height = heights[i];
				return height === undefined
					? weight
					: this.nextWeight(weight, height, target, previous?.weights[i], previous?.heights[i]);
			});
			const grouped = shareWithinGroups(faces, steered);
			const next = grouped.map((weight, i) =>
				faces[i].tops.length ? weight : Math.max(neighbour(grouped, i, -1), neighbour(grouped, i, 1))
			);
			if (next.some((weight) => !(weight > 0))) return null;

			previous = { weights, heights };
			weights = next;
			const built = this.build(weights);
			if (!built) return null;
			faces = built.faces;

			const tops = flatten(faces.map((face) => face.tops));
			if (tops.length && isLevel(tops) && isSymmetric(faces, weights)) {
				// The exact `target` where the skeleton landed on it; the measured mean where a nudge shifted every ridge.
				const mean = tops.reduce((sum, height) => sum + height, 0) / tops.length;
				return this.snapped(
					built.skeleton,
					weights,
					Math.abs(mean - target) <= LEVEL_TOLERANCE * target ? target : mean
				);
			}
		}
		return null;
	}

	/**
	 * The weight that brings a face's ridge to `target`: a secant step in reciprocal space `(1/w, 1/h)`, which is exact in
	 * one step for both symmetric ridges (`h = w*D/2`) and asymmetric ridges (`1/h = (1/w0 + 1/w)/D`), falling back to a
	 * proportional step on the first round or wherever the two rounds give no usable slope.
	 */
	private nextWeight(
		weight: number,
		height: number,
		target: number,
		weightBefore?: number,
		heightBefore?: number
	): number {
		const proportional = (weight * target) / height;
		if (
			weightBefore === undefined ||
			heightBefore === undefined ||
			Math.abs(height - heightBefore) < this.epsilon ||
			Math.abs(weight - weightBefore) < WEIGHT_TOLERANCE
		) {
			return proportional;
		}
		const slope = (1 / height - 1 / heightBefore) / (1 / weight - 1 / weightBefore);
		const reciprocal = 1 / weight + (1 / target - 1 / height) / slope;
		return slope > 0 && reciprocal > 0 ? 1 / reciprocal : proportional;
	}

	/** Builds the skeleton under some weights, nudged until CGAL gives a valid one; a weighting is never built twice. */
	private build(weights: number[]): Built | null {
		for (const nudge of NUDGES) {
			const built = this.attempt(nudged(weights, nudge));
			if (built) return built;
		}
		return null;
	}

	private attempt(weights: number[]): Built | null {
		const key = weights.join();
		if (!this.cache.has(key)) {
			const raw = this.buildRing(this.ring, weights);
			const skeleton = raw && weldSkeleton(raw, this.weld);
			const faces = skeleton && this.facesOf(skeleton);
			this.cache.set(key, skeleton && faces ? { skeleton, faces } : null);
		}
		return this.cache.get(key);
	}

	/**
	 * The leveled skeleton with its top vertices exactly at `height`, each moved onto the least-squares meeting point of
	 * its faces' contour lines at that height (`n · (p - a) = height / w`). Clears CGAL's float32 noise and any nudge.
	 */
	private snapped(skeleton: Skeleton, weights: number[], height: number): EqualRidges | null {
		const lines = weights.map((weight, i) => {
			const [ax, ay] = this.ring[i];
			const [bx, by] = this.ring[i + 1];
			const length = Math.hypot(bx - ax, by - ay) || 1;
			// The inward normal of a counter-clockwise ring's edge points left.
			const [nx, ny] = [(ay - by) / length, (bx - ax) / length];
			return { nx, ny, offset: nx * ax + ny * ay + height / weight };
		});
		const facesAt = skeleton.vertices.map((): number[] => []);
		skeleton.polygons.forEach((polygon, face) => polygon.forEach((index) => facesAt[index].push(face)));

		const band = Math.max(this.weld * 10, LEVEL_TOLERANCE * height * 2);
		const vertices = skeleton.vertices.map((vertex, index): Vertex => {
			const [x, y, z] = vertex;
			if (z < this.epsilon || Math.abs(z - height) > band) return vertex;
			let [a00, a01, a11, b0, b1] = [0, 0, 0, 0, 0];
			const faces = facesAt[index];
			for (const face of faces) {
				const { nx, ny, offset } = lines[face];
				a00 += nx * nx;
				a01 += nx * ny;
				a11 += ny * ny;
				b0 += nx * offset;
				b1 += ny * offset;
			}
			const det = a00 * a11 - a01 * a01;
			const [sx, sy] = [(a11 * b0 - a01 * b1) / det, (a00 * b1 - a01 * b0) / det];
			const fits = faces.length >= 2 && Math.abs(det) >= 1e-6 && Math.hypot(sx - x, sy - y) <= band;
			return fits ? [sx, sy, height] : [x, y, height];
		});

		const result = { vertices, polygons: skeleton.polygons };
		if (!this.facesOf(result)) return null;
		return { skeleton: result, weights: [...weights], height, slopeRatio: Math.max(...weights) / Math.min(...weights) };
	}

	/** Per ring edge, its face; null when a face is missing, degenerate, or folds back on itself. */
	private facesOf({ vertices, polygons }: Skeleton): Face[] | null {
		if (polygons.length !== this.ring.length - 1) return null;
		const apexes = this.apexesOf(vertices, polygons);
		const apexFaces = new Map<number, number[]>();
		const ridgeFace = new Map<number, number>();
		const ridgePairs: Array<[number, number]> = [];
		const tops: number[][] = [];

		for (const [face, polygon] of polygons.entries()) {
			const eave = polygon.filter((index) => vertices[index][2] < this.epsilon);
			if (polygon.length < 3 || eave.length !== 2 || this.foldsBack(polygon, vertices)) return null;
			const faceTops: number[] = [];
			polygon.forEach((index, i) => {
				const next = polygon[(i + 1) % polygon.length];
				const [from, to] = [vertices[index], vertices[next]];
				const isRidge = this.isRidgeEdge(from, to);
				if (apexes.has(index)) apexFaces.set(index, [...(apexFaces.get(index) ?? []), face]);
				if (apexes.has(index) || isRidge) faceTops.push(from[2]);
				if (!isRidge) return;
				const key = Math.min(index, next) * vertices.length + Math.max(index, next);
				const other = ridgeFace.get(key);
				if (other === undefined) ridgeFace.set(key, face);
				else if (other !== face && areOpposite(this.ring, other, face)) ridgePairs.push([other, face]);
			});
			tops.push(faceTops);
		}

		// A face meeting more than one opposite wall across ridges carries two parallel wings of potentially different
		// widths, so it holds its own plane instead of forcing all opposite walls into one slope group.
		const opposites = tops.map(() => new Set<number>());
		for (const [a, b] of ridgePairs) {
			opposites[a].add(b);
			opposites[b].add(a);
		}
		const shared = tops.map((faceTops, i) => opposites[i].size > 1 || (faceTops.length > 1 && !isLevel(faceTops)));

		const group = tops.map((_, i) => i);
		const root = (i: number): number => {
			while (group[i] !== i) i = group[i];
			return i;
		};
		const union = (a: number, b: number): void => {
			group[root(a)] = root(b);
		};
		for (const [a, b] of ridgePairs) {
			if (!shared[a] && !shared[b]) union(a, b);
		}
		for (const members of apexFaces.values()) {
			const [first, ...rest] = members.filter((face) => !shared[face]);
			if (first !== undefined) rest.forEach((face) => union(first, face));
		}

		return tops.map((faceTops, i) => ({ tops: faceTops, group: root(i), shared: shared[i] }));
	}

	/** The vertices above all their neighbours, as a nearly square wing's pyramid meets in a point. */
	private apexesOf(vertices: Vertex[], polygons: number[][]): Set<number> {
		const isApex = vertices.map((vertex) => vertex[2] > this.epsilon);
		for (const polygon of polygons) {
			polygon.forEach((index, i) => {
				const height = vertices[index][2];
				const around = [polygon[(i + 1) % polygon.length], polygon[(i - 1 + polygon.length) % polygon.length]];
				for (const other of around) {
					if (other !== index && vertices[other][2] > height - this.weld) isApex[index] = false;
				}
			});
		}
		const apexes = new Set<number>();
		isApex.forEach((apex, index) => apex && apexes.add(index));
		return apexes;
	}

	/** A level edge above the eaves: where two faces meet at their top. */
	private isRidgeEdge(from: Vertex, to: Vertex): boolean {
		return (
			from[2] > this.epsilon &&
			Math.abs(from[2] - to[2]) < this.weld &&
			Math.hypot(to[0] - from[0], to[1] - from[1]) > this.weld
		);
	}

	/**
	 * Whether a face's outline turns straight back along itself, as where two faces both claim one side of a ridge.
	 * Segments shorter than the weld tolerance have no reliable direction and are skipped.
	 */
	private foldsBack(polygon: number[], vertices: Vertex[]): boolean {
		return polygon.some((index, i) => {
			const a = vertices[polygon[(i - 1 + polygon.length) % polygon.length]];
			const b = vertices[index];
			const c = vertices[polygon[(i + 1) % polygon.length]];
			const [abx, aby, cbx, cby] = [b[0] - a[0], b[1] - a[1], c[0] - b[0], c[1] - b[1]];
			const lengths = Math.hypot(abx, aby) * Math.hypot(cbx, cby);
			return (
				lengths > this.weld * this.weld &&
				Math.abs(abx * cby - aby * cbx) < FOLD_TOLERANCE * lengths &&
				abx * cbx + aby * cby < 0
			);
		});
	}
}

/** The solution with the gentlest spread of slopes, the earlier one where two tie. */
const gentlest = (solutions: Array<EqualRidges | null>): EqualRidges | null =>
	solutions.reduce<EqualRidges | null>(
		(best, solution) =>
			solution && (!best || solution.slopeRatio < best.slopeRatio * (1 - RATIO_TOLERANCE)) ? solution : best,
		null
	);

/** The height a group's weight steers toward the target; none where it has no ridge, or holds between two. */
function steeringHeight(tops: number[], isSharedWall: boolean, shared: Strategy['shared']): number | undefined {
	if (!tops.length || (shared === 'hold' && (isSharedWall || !isLevel(tops)))) return undefined;
	return Math.max(...tops);
}

function topsByGroup(faces: Face[]): Map<number, number[]> {
	const tops = new Map<number, number[]>();
	for (const face of faces) {
		const group = tops.get(face.group);
		if (group) group.push(...face.tops);
		else tops.set(face.group, [...face.tops]);
	}
	return tops;
}

/** Each group's faces at the geometric mean of their weights, so a group just merged by a new ridge starts as one. */
function shareWithinGroups(faces: Face[], weights: number[]): number[] {
	const logs = new Map<number, { sum: number; count: number }>();
	faces.forEach((face, i) => {
		const group = logs.get(face.group) ?? { sum: 0, count: 0 };
		group.sum += Math.log(weights[i]);
		group.count++;
		logs.set(face.group, group);
	});
	return faces.map((face) => {
		const { sum, count } = logs.get(face.group);
		return Math.exp(sum / count);
	});
}

/** Whether every group's faces share one slope; the nudge CGAL may need leaves them a hair apart. */
function isSymmetric(faces: Face[], weights: number[]): boolean {
	const first = new Map<number, number>();
	return faces.every((face, i) => {
		const weight = weights[i];
		const shared = first.get(face.group);
		if (shared === undefined) first.set(face.group, weight);
		return shared === undefined || Math.abs(weight - shared) <= WEIGHT_TOLERANCE * shared;
	});
}

const neighbour = (weights: number[], i: number, step: number): number =>
	weights[(i + step + weights.length) % weights.length];

/** Holds one anchor weight fixed and scales the others, so the slopes' ratios change even where no weight is 1. */
function nudged(weights: number[], nudge: number): number[] {
	if (nudge === 1) return [...weights];
	const anchor = weights.indexOf(1) !== -1 ? 1 : weights[0];
	return weights.map((weight) => (Math.abs(weight - anchor) < WEIGHT_TOLERANCE ? weight : weight * nudge));
}

const spread = (heights: number[]): number => Math.max(...heights) - Math.min(...heights);

const isLevel = (heights: number[]): boolean => spread(heights) <= LEVEL_TOLERANCE * Math.max(...heights);

/**
 * Whether two ring edges are parallel walls facing each other, the two sides of a ridge. Faces of walls facing one way
 * also meet level where one is steeper than the other, and keep their own slopes.
 */
function areOpposite(ring: number[][], a: number, b: number): boolean {
	const direction = (i: number): [number, number] => {
		const [x0, y0] = ring[i];
		const [x1, y1] = ring[i + 1];
		const length = Math.hypot(x1 - x0, y1 - y0) || 1;
		return [(x1 - x0) / length, (y1 - y0) / length];
	};
	const [ax, ay] = direction(a);
	const [bx, by] = direction(b);
	return ax * bx + ay * by < -1 + FOLD_TOLERANCE;
}

function signedArea(ring: number[][]): number {
	let area = 0;
	for (let i = 0; i < ring.length - 1; i++) area += ring[i][0] * ring[i + 1][1] - ring[i + 1][0] * ring[i][1];
	return area / 2;
}

const flatten = <T>(arrays: T[][]): T[] => ([] as T[]).concat(...arrays);
