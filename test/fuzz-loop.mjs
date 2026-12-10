// Looks for inputs on which CGAL never returns. Not run by `pnpm test`: run it with
//   node test/fuzz-loop.mjs [seconds] [workers]
// Each worker builds random rings with random weights. A call that has not returned after TIMEOUT_MS is killed, and its
// input is saved to test/fixtures/cgal-loop-<n>.json.
import { mkdirSync, writeFileSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { isMainThread, parentPort, Worker, workerData } from 'node:worker_threads';

const TIMEOUT_MS = 2000;

/** Mulberry32: a small seeded generator, so a worker's run can be replayed from its seed. */
function generator(seed) {
	return () => {
		seed = (seed + 0x6d2b79f5) | 0;
		let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
		t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}

const signedArea = (ring) => ring.reduce((sum, [x, y], i) => {
	const [u, v] = ring[(i + 1) % ring.length];
	return sum + x * v - u * y;
}, 0) / 2;

/**
 * A star-shaped ring: one vertex per sector of the turn around the origin, at a random angle in it and a random radius.
 * Every gap between angles is under half a turn, so the origin sees every edge and the ring is simple, counter-clockwise.
 */
function freeRing(random, n) {
	const angles = Array.from({ length: n }, (_, k) => ((k + 0.8 * random()) * 2 * Math.PI) / n);
	return angles.map((angle) => {
		const radius = 3 + random() * 9;
		return [radius * Math.cos(angle), radius * Math.sin(angle)];
	});
}

/** A rectilinear ring: the outline of a random polyomino on a grid of random spacing, without holes or pinches. */
function rectilinearRing(random, maxVertices) {
	for (;;) {
		const size = 4;
		const cells = new Set(['1,1']);
		const target = 2 + Math.floor(random() * 6);
		while (cells.size < target) {
			const [i, j] = [...cells][Math.floor(random() * cells.size)].split(',').map(Number);
			const [di, dj] = [[1, 0], [-1, 0], [0, 1], [0, -1]][Math.floor(random() * 4)];
			if (i + di >= 0 && i + di < size && j + dj >= 0 && j + dj < size) cells.add(`${i + di},${j + dj}`);
		}
		// Holes: an empty cell not reachable from outside the grid.
		const outside = new Set();
		const stack = ['-1,-1'];
		while (stack.length) {
			const key = stack.pop();
			if (outside.has(key) || cells.has(key)) continue;
			const [i, j] = key.split(',').map(Number);
			if (i < -1 || j < -1 || i > size || j > size) continue;
			outside.add(key);
			stack.push(`${i + 1},${j}`, `${i - 1},${j}`, `${i},${j + 1}`, `${i},${j - 1}`);
		}
		if (outside.size + cells.size !== (size + 2) * (size + 2)) continue;
		// Directed boundary edges, counter-clockwise around each cell; shared edges cancel.
		const edges = new Map();
		for (const key of cells) {
			const [i, j] = key.split(',').map(Number);
			const corners = [[i, j], [i + 1, j], [i + 1, j + 1], [i, j + 1]];
			corners.forEach((a, k) => {
				const b = corners[(k + 1) % 4];
				const reverse = `${b}>${a}`;
				if (edges.has(reverse)) edges.delete(reverse);
				else edges.set(`${a}>${b}`, [a, b]);
			});
		}
		const next = new Map();
		let pinched = false;
		for (const [a, b] of edges.values()) {
			if (next.has(`${a}`)) pinched = true;
			next.set(`${a}`, b);
		}
		if (pinched) continue;
		const start = [...edges.values()][0][0];
		const loop = [start];
		for (let p = next.get(`${start}`); `${p}` !== `${start}`; p = next.get(`${p}`)) loop.push(p);
		if (loop.length !== edges.size) continue;
		const corners = loop.filter((p, k) => {
			const [a, b] = [loop[(k + loop.length - 1) % loop.length], loop[(k + 1) % loop.length]];
			return (p[0] - a[0]) * (b[1] - p[1]) - (p[1] - a[1]) * (b[0] - p[0]) !== 0;
		});
		if (corners.length > maxVertices) continue;
		const xs = [0];
		const ys = [0];
		for (let k = 0; k < size; k++) {
			xs.push(xs[k] + 2 + random() * 8);
			ys.push(ys[k] + 2 + random() * 8);
		}
		return corners.map(([i, j]) => [xs[i], ys[j]]);
	}
}

/** One random case: a ring (closed), its weights, and where it sits. */
function randomCase(random) {
	const n = 6 + Math.floor(random() * 7);
	let ring = random() < 0.5 ? rectilinearRing(random, 12) : freeRing(random, n);
	if (signedArea(ring) < 0) ring.reverse();
	// Sometimes in centimetres far from the origin, as the configurator sends them, rounded to float32 as the module reads them.
	if (random() < 0.5) {
		const [dx, dy] = [2000 + random() * 500, -1000 + random() * 500];
		ring = ring.map(([x, y]) => [Math.fround(x * 100 + dx), Math.fround(y * 100 + dy)]);
	}
	const weights = ring.map(() => 0.3 + random() * 2.7);
	return { ring: [...ring, ring[0]], weights, mode: random() < 0.5 ? 'buildFromPolygon' : 'buildWithEqualRidges' };
}

if (isMainThread) {
	const seconds = Number(process.argv[2] ?? 60);
	const workerCount = Number(process.argv[3] ?? availableParallelism());
	const fixtures = fileURLToPath(new URL('./fixtures/', import.meta.url));
	mkdirSync(fixtures, { recursive: true });
	const end = Date.now() + seconds * 1000;
	let calls = 0;
	let found = 0;
	let seed = Date.now() & 0x7fffffff;

	const spawn = () => {
		const worker = new Worker(fileURLToPath(import.meta.url), { workerData: { seed: seed++ } });
		let current = null;
		let started = 0;
		const timer = setInterval(() => {
			if (current && Date.now() - started > TIMEOUT_MS) {
				const file = `${fixtures}cgal-loop-${Date.now()}-${found++}.json`;
				writeFileSync(file, JSON.stringify(current) + '\n');
				console.log(`timeout (${current.mode}), saved ${file}`);
				clearInterval(timer);
				worker.terminate();
				if (Date.now() < end) spawn();
			}
		}, 100);
		worker.on('message', (message) => {
			if (message.start) {
				current = message.start;
				started = Date.now();
			} else {
				current = null;
				calls++;
				if (Date.now() >= end) {
					clearInterval(timer);
					worker.terminate();
				}
			}
		});
		worker.on('error', (error) => {
			console.error('worker error', error, current);
			clearInterval(timer);
			if (Date.now() < end) spawn();
		});
	};
	for (let i = 0; i < workerCount; i++) spawn();
	const progress = setInterval(() => console.log(`${calls} calls, ${found} timeouts`), 10000);
	setTimeout(() => clearInterval(progress), seconds * 1000 + TIMEOUT_MS + 500);
	process.on('exit', () => console.log(`done: ${calls} calls, ${found} timeouts`));
} else {
	const { SkeletonBuilder } = createRequire(import.meta.url)('../dist/index.node.js');
	await SkeletonBuilder.init();
	const random = generator(workerData.seed);
	for (;;) {
		const input = randomCase(random);
		parentPort.postMessage({ start: input });
		try {
			if (input.mode === 'buildFromPolygon') SkeletonBuilder.buildFromPolygon([input.ring], [input.weights]);
			else SkeletonBuilder.buildWithEqualRidges(input.ring);
		} catch (error) {
			if (!/must/.test(error.message)) throw error;
		}
		parentPort.postMessage({ done: true });
	}
}
