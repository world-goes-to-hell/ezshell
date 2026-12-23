import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { inspectDevelopmentTasks } from './localDevelopmentTasks.js'

const CATALOG = `[versions]
boot = "3.3.0"

[libraries]
spring-web = { module = "org.springframework.boot:spring-boot-starter-web" }

[plugins]
spring-boot = { id = "org.springframework.boot", version.ref = "boot" }
lombok = { id = "io.freefair.lombok", version = "8.0" }
`

let base
beforeEach(async () => { base = await realpath(await mkdtemp(path.join(tmpdir(), 'ezshell-tasks-'))) })
afterEach(() => rm(base, { recursive: true, force: true }))

async function write(relative, content) {
  const file = path.join(base, relative)
  await mkdir(path.dirname(file), { recursive: true })
  await writeFile(file, content)
}
const ids = async (folder, options) => (await inspectDevelopmentTasks(path.join(base, folder), 'win32', options)).tasks.map(task => task.id)

describe('Spring Boot declared through the Gradle version catalog', () => {
  it('finds bootRun from an alias in build.gradle', async () => {
    await write('app/settings.gradle', "rootProject.name = 'app'\n")
    await write('app/gradle/libs.versions.toml', CATALOG)
    await write('app/build.gradle', 'plugins {\n  alias(libs.plugins.spring.boot)\n}\n')
    expect(await ids('app', { rootOnly: true })).toEqual(['.:gradle'])
  })

  it('reads the catalog at the build root for a module below it', async () => {
    await write('app/settings.gradle.kts', 'include("api")\n')
    await write('app/gradle/libs.versions.toml', CATALOG)
    await write('app/api/build.gradle.kts', 'plugins {\n  alias(libs.plugins.spring.boot)\n}\n')
    expect(await ids('app/api', { rootOnly: true })).toEqual(['.:gradle'])
  })

  it('leaves a module without the Spring Boot plugin alone', async () => {
    await write('lib/settings.gradle', '')
    await write('lib/gradle/libs.versions.toml', CATALOG)
    await write('lib/build.gradle', 'plugins {\n  alias(libs.plugins.lombok)\n}\ndependencies { implementation libs.spring.web }\n')
    expect(await ids('lib', { rootOnly: true })).toEqual([])
  })

  it('does not read a catalog above another build', async () => {
    await write('gradle/libs.versions.toml', CATALOG)
    await write('other/settings.gradle', '')
    await write('other/build.gradle', 'plugins {\n  alias(libs.plugins.spring.boot)\n}\n')
    expect(await ids('other', { rootOnly: true })).toEqual([])
  })
})
