import { readFileSync } from 'node:fs'

import { expect, it } from 'vitest'

import { USER_AGENT } from '../functions/client.js'
import { VERSION } from '../src/version.js'

it('src/version.ts carries the version of package.json', () => {
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version: string }
  expect(VERSION).toBe(pkg.version)
  expect(USER_AGENT).toBe(`VocalStack-Contentful/${pkg.version}`)
})
