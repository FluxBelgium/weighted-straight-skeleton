import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { test } from 'node:test';

const { SkeletonBuilder } = createRequire(import.meta.url)('../dist/index.node.js');
await SkeletonBuilder.init();

// Inputs on which the module used to never return, saved by test/fuzz-loop.mjs.
const fixtures = readdirSync(new URL('./fixtures/', import.meta.url))
	.filter((name) => name.startsWith('cgal-loop-'))
	.map((name) => [name, JSON.parse(readFileSync(new URL(`./fixtures/${name}`, import.meta.url)))]);

const RECTANGLE = [[0, 0], [10, 0], [10, 6], [0, 6], [0, 0]];

/** Runs build and returns its result and how long it took, in ms. */
function timed(build) {
	const start = performance.now();
	const result = build();
	return [result, performance.now() - start];
}

test('there are fixtures', () => assert.ok(fixtures.length >= 3));

for (const [name, { ring, weights }] of fixtures) {
	test(`${name}: buildFromPolygon returns null at once`, () => {
		const [result, ms] = timed(() => SkeletonBuilder.buildFromPolygon([ring], [weights]));
		assert.equal(result, null);
		assert.ok(ms < 500, `took ${ms} ms`);
	});

	test(`${name}: buildWithEqualRidges returns`, () => {
		const [, ms] = timed(() => SkeletonBuilder.buildWithEqualRidges(ring));
		assert.ok(ms < 2000, `took ${ms} ms`);
	});
}

test('a stopped build leaves the module working, and leaks no memory', () => {
	const { ring, weights } = fixtures.find(([name]) => name.includes('merge-coincident-nodes'))[1];
	// The C++ exception that stops the build is caught in C++, so the builder's memory is freed on the way out. Were it
	// to cross into JS instead, each call would leave about 22 KB behind: this many outgrow the 16 MB initial heap.
	SkeletonBuilder.buildFromPolygon([ring], [weights]);
	const heap = SkeletonBuilder.module.HEAPU8.length;
	for (let i = 0; i < 1000; i++) assert.equal(SkeletonBuilder.buildFromPolygon([ring], [weights]), null);
	assert.equal(SkeletonBuilder.module.HEAPU8.length, heap);
	assert.ok(SkeletonBuilder.buildFromPolygon([RECTANGLE]));
});

test('a ring that is not simple, or clockwise, gives null before CGAL sees it', () => {
	const { ring } = fixtures.find(([name]) => name.includes('not-simple'))[1];
	assert.equal(SkeletonBuilder.buildFromPolygon([ring]), null);
	assert.equal(SkeletonBuilder.buildFromPolygon([[...RECTANGLE].reverse()]), null);
	assert.ok(SkeletonBuilder.buildFromPolygon([RECTANGLE]));
});
