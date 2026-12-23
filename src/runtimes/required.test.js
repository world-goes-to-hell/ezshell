import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { requiredFeature } from './required.js'

const ID = 'org.springframework.boot'
const USE_ALIAS = 'plugins {\n  alias(libs.plugins.spring.boot)\n}\n'

let base
beforeEach(async () => { base = await realpath(await mkdtemp(path.join(tmpdir(), 'ezshell-required-'))) })
afterEach(() => rm(base, { recursive: true, force: true }))

async function write(relative, content) {
  const file = path.join(base, relative)
  await mkdir(path.dirname(file), { recursive: true })
  await writeFile(file, content)
}
const catalog = toml => write('gradle/libs.versions.toml', toml)

describe('requiredFeature with the Gradle version catalog', () => {
  it.each([
    ['a version reference', `[versions]\nspringBoot = "3.3.0"\n[plugins]\nspring-boot = { id = "${ID}", version.ref = "springBoot" }`],
    ['a reference listed after the plugin', `[plugins]\nspring-boot = { id = "${ID}", version = { ref = "spring-boot" } }\n[versions]\nspring_boot = "3.1.2"`],
    ['its own version', `[plugins]\nspring-boot = { id = "${ID}", version = "3.3.0" }`],
    ['the short notation', `[plugins]\nspring-boot = "${ID}:3.3.0"`]
  ])('asks for JDK 17 for Spring Boot 3 declared with %s', async (_, toml) => {
    await catalog(toml)
    await write('build.gradle', USE_ALIAS)
    expect(await requiredFeature(base)).toBe(17)
  })

  it('finds the catalog of the build root for a module', async () => {
    await write('settings.gradle', 'include "api"\n')
    await catalog(`[plugins]\nspring-boot = "${ID}:3.3.0"`)
    await write('api/build.gradle.kts', USE_ALIAS)
    expect(await requiredFeature(path.join(base, 'api'))).toBe(17)
  })

  it('leaves Spring Boot 2 and an unused alias without a requirement', async () => {
    await catalog(`[plugins]\nspring-boot = "${ID}:2.7.0"\nboot3 = "${ID}:3.3.0"`)
    await write('build.gradle', USE_ALIAS)
    expect(await requiredFeature(base)).toBeNull()
  })

  it('keeps a higher toolchain version', async () => {
    await catalog(`[plugins]\nspring-boot = "${ID}:3.3.0"`)
    await write('build.gradle', `${USE_ALIAS}java { toolchain { languageVersion = JavaLanguageVersion.of(21) } }\n`)
    expect(await requiredFeature(base)).toBe(21)
  })
})
