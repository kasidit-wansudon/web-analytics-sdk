import { build, type BuildOptions } from 'esbuild'

const shared = { bundle: true, target: 'es2022', logLevel: 'warning' } satisfies BuildOptions

// For bundlers: readable, they minify it themselves.
export const forBundlers: BuildOptions = { ...shared, entryPoints: ['src/index.ts'], format: 'esm', outfile: 'dist/analytics.js' }

// For a <script> tag: sets window.Analytics.
export const forScriptTag: BuildOptions = {
  ...shared,
  entryPoints: ['src/global.ts'],
  format: 'iife',
  minify: true,
  outfile: 'dist/analytics.min.js',
}

if (import.meta.main ?? process.argv[1] === import.meta.filename) {
  await Promise.all([build(forBundlers), build(forScriptTag)])
}
