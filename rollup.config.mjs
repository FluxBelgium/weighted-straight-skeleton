import resolve from '@rollup/plugin-node-resolve';
import commonjs from '@rollup/plugin-commonjs';
import typescript from '@rollup/plugin-typescript';
import terser  from '@rollup/plugin-terser';
import dts from 'rollup-plugin-dts';
import replace from '@rollup/plugin-replace';

export default [
  // Browser Build (UMD)
  {
    input: 'src/wrapper/index.ts',
    output: {
      file: 'dist/index.js',
      format: 'umd',
      name: 'weightedStraightSkeleton',
      sourcemap: true,
      globals: {
        // Falls die Library externe Abhängigkeiten hat
      }
    },
    external: ['module'],
    plugins: [
      replace({
        'process.env.NODE_ENV': JSON.stringify('production'),
        preventAssignment: true
      }),
      resolve({ 
        browser: true,
        preferBuiltins: false
      }),
      commonjs(),
      typescript({ 
        tsconfig: './tsconfig.build.json',
        sourceMap: true,
        inlineSources: true
      }),
      terser()
    ]
  },
  
  // Node.js Build (ES module): the Emscripten glue reaches Node's modules through import.meta.url, so it bundles as is.
  {
    input: 'src/wrapper/index.ts',
    output: {
      file: 'dist/index.node.mjs',
      format: 'es',
      sourcemap: true
    },
    external: ['module'],
    plugins: [
      resolve({ 
        preferBuiltins: true
      }),
      commonjs(),
      typescript({ 
        tsconfig: './tsconfig.build.json',
        sourceMap: true
      })
    ]
  },
  
  // TypeScript Deklarationsdateien
  {
    input: 'src/wrapper/index.ts',
    output: {
      file: 'dist/index.d.ts',
      format: 'es'
    },
    plugins: [dts()]
  }
];