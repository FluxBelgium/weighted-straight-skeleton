import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { test } from 'node:test';

const { SkeletonBuilder } = createRequire(import.meta.url)('../dist/index.node.js');
await SkeletonBuilder.init();

const closed = (points) => [...points, points[0]];
const moved = (ring, factor, dx = 0, dy = 0) => ring.map(([x, y]) => [x * factor + dx, y * factor + dy]);

// Counter-clockwise footprints, in metres.
const RECTANGLE = closed([[0, 0], [10, 0], [10, 6], [0, 6]]);
// Wing 1 along x, 6 wide; wing 2 along y, 4 wide.
const L = closed([[0, 0], [12, 0], [12, 6], [4, 6], [4, 14], [0, 14]]);
const T = closed([[0, 0], [20, 0], [20, 6], [12, 6], [12, 16], [8, 16], [8, 6], [0, 6]]);
const U = closed([[0, 0], [16, 0], [16, 12], [11, 12], [11, 6], [5, 6], [5, 10], [0, 10]]);
const STAIRS = closed([[0, 0], [16, 0], [16, 8], [11, 8], [11, 14], [5, 14], [5, 18], [0, 18]]);

/** Heights of the level edges above the eaves, where two faces meet at their top. */
function ridgeHeights({ vertices, polygons }, height) {
	const heights = [];
	for (const polygon of polygons) {
		polygon.forEach((index, i) => {
			const [a, b] = [vertices[index], vertices[polygon[(i + 1) % polygon.length]]];
			const level = Math.abs(a[2] - b[2]) < 1e-3 * height;
			if (a[2] > 1e-3 * height && level && Math.hypot(b[0] - a[0], b[1] - a[1]) > 1e-3 * height) heights.push(a[2]);
		});
	}
	return heights;
}

function assertLevel(result) {
	assert.ok(result, 'leveled');
	const heights = ridgeHeights(result.skeleton, result.height);
	assert.ok(heights.length > 0, 'has ridges');
	for (const height of heights) assert.equal(height, result.height);
}

test('a rectangle is already level, under one slope', () => {
	const result = SkeletonBuilder.buildWithEqualRidges(RECTANGLE);
	assertLevel(result);
	assert.deepEqual(result.weights, [1, 1, 1, 1]);
	assert.equal(result.slopeRatio, 1);
});

test('an L steepens its narrower wing to the height of the wider one', () => {
	const result = SkeletonBuilder.buildWithEqualRidges(L);
	assertLevel(result);
	assert.equal(result.height, 3);
	assert.deepEqual(result.weights, [1, 1, 1, 1.5, 1.5, 1.5]);
});

for (const [name, ring] of [['a T', T], ['a U', U], ['a stepped footprint', STAIRS]]) {
	test(`${name} levels every ridge`, () => {
		const result = SkeletonBuilder.buildWithEqualRidges(ring);
		assertLevel(result);
		assert.equal(result.weights.length, ring.length - 1);
		assert.ok(result.slopeRatio > 1);
	});
}

test('the weights do not depend on the units or the position', () => {
	for (const ring of [L, T, U, STAIRS]) {
		const metres = SkeletonBuilder.buildWithEqualRidges(ring);
		const centimetres = SkeletonBuilder.buildWithEqualRidges(moved(ring, 100, 1234.5, -678.9));
		const millimetres = SkeletonBuilder.buildWithEqualRidges(moved(ring, 1000));
		for (const other of [centimetres, millimetres]) {
			assertLevel(other);
			other.weights.forEach((weight, i) => assert.ok(Math.abs(weight - metres.weights[i]) < 1e-4 * weight));
		}
		assert.ok(Math.abs(centimetres.height - metres.height * 100) < 1e-4 * centimetres.height);
	}
});

test('the faces keep their edge order, and welding leaves no unused vertex', () => {
	const { skeleton } = SkeletonBuilder.buildWithEqualRidges(T);
	assert.equal(skeleton.polygons.length, T.length - 1);
	skeleton.polygons.forEach((polygon, i) => assert.deepEqual(polygon.slice(0, 2), [i, (i + 1) % (T.length - 1)]));
	const used = new Set([].concat(...skeleton.polygons));
	assert.equal(used.size, skeleton.vertices.length);
});

test('a clockwise ring gives null, an open one throws', () => {
	assert.equal(SkeletonBuilder.buildWithEqualRidges([...L].reverse()), null);
	assert.throws(() => SkeletonBuilder.buildWithEqualRidges(L.slice(0, -1)));
});

test('buildFromPolygon returns null where CGAL throws, and keeps working', () => {
	const ring = [
		[2222.270806250572, 421.84772346019747],
		[2835.270806250572, 421.84772346019747],
		[2835.270806250572, 914.8477234601975],
		[3150.270806250572, 914.8477234601975],
		[3150.270806250572, 1447.8477234601974],
		[1826.2708062505722, 1447.8477234601974],
		[1826.2708062505722, 914.8477234601975],
		[2222.270806250572, 914.8477234601975],
		[2222.270806250572, 421.84772346019747],
	];
	const [a, b, c] = [0.9324668210692203, 1.1561582269438329, 1];
	const weights = [a, a, b, b, c, b, b, a];
	// Each throw used to leave 5 KB on the 5 MB WebAssembly stack: this many would overflow it.
	for (let i = 0; i < 1200; i++) assert.equal(SkeletonBuilder.buildFromPolygon([ring], [weights]), null);
	assert.ok(SkeletonBuilder.buildFromPolygon([ring]));
});
