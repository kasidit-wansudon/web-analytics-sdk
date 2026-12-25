import assert from 'node:assert/strict'
import { test } from 'node:test'
import { gzipSync } from 'node:zlib'
import { build } from 'esbuild'
import { forScriptTag } from '../build.ts'

const LIMIT = 3000

// Built from the sources, so an old dist/ folder cannot make it pass.
test(`the script tag costs less than ${LIMIT} bytes gzipped`, async () => {
  const { outputFiles } = await build({ ...forScriptTag, write: false })
  const { length } = gzipSync(outputFiles![0]!.contents, { level: 9 })
  assert.ok(length < LIMIT, `${length} bytes`)
})
