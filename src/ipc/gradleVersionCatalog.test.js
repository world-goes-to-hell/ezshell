import { describe, expect, it } from 'vitest'
import { pluginAliases, referencedPlugins } from './gradleVersionCatalog.js'

const ID = 'org.springframework.boot'
const accessors = toml => [...pluginAliases(toml, ID).keys()]
const versions = toml => [...pluginAliases(toml, ID).values()]

describe('pluginAliases', () => {
  it.each([
    ['inline table', `[plugins]\nspring-boot = { id = "${ID}", version = "3.3.0" }`, 'spring.boot'],
    ['short notation', `[plugins]\nspring_boot = "${ID}:3.3.0"`, 'spring.boot'],
    ['dotted key', `[plugins]\nspringBoot.id = '${ID}'\nspringBoot.version = '3.3.0'`, 'springBoot'],
    ['sub table', `[plugins.boot]\nid = "${ID}"\nversion = "3.3.0"`, 'boot'],
    ['quoted key with a comment', `[plugins] # plugins\n"spring-boot" = { version = "3.3.0", id = "${ID}" } # web`, 'spring.boot']
  ])('reads the %s form', (_, toml, expected) => {
    expect(accessors(toml)).toEqual([expected])
  })

  it.each([
    ['a version reference', `[versions]\nboot = "3.3.0"\n[plugins]\na = { id = "${ID}", version.ref = "boot" }`, '3.3.0'],
    ['a rich referenced version', `[versions]\nboot = { strictly = "3.2.1" }\n[plugins]\na = { id = "${ID}", version = { ref = "boot" } }`, '3.2.1'],
    ['dotted keys', `[versions]\nspring-boot = "3.1.0"\n[plugins]\na.id = "${ID}"\na.version.ref = "spring.boot"`, '3.1.0'],
    ['a sub table', `[plugins.a]\nid = "${ID}"\nversion = "2.7.0"`, '2.7.0'],
    ['no version', `[plugins]\na = { id = "${ID}" }`, '']
  ])('reads the version from %s', (_, toml, expected) => {
    expect(versions(toml)).toEqual([expected])
  })

  it('ignores other plugins, libraries and commented lines', () => {
    expect(accessors(`[libraries]\nboot = "${ID}:spring-boot:3.3.0"\n[plugins]\n# spring-boot = "${ID}:3.3.0"\naot = "${ID}.aot:3.3.0"`)).toEqual([])
  })
})

describe('referencedPlugins', () => {
  const names = new Set(['spring.boot'])
  it.each([
    'alias(libs.plugins.spring.boot)',
    'alias libs.plugins.spring.boot apply false',
    'apply plugin: libs.plugins.spring.boot.get().pluginId'
  ])('accepts %s', script => {
    expect(referencedPlugins(script, names)).toEqual(['spring.boot'])
  })

  it.each([
    'alias(libs.plugins.spring.boot.aot)',
    '  // alias(libs.plugins.spring.boot)',
    '/*\n alias(libs.plugins.spring.boot)\n*/',
    'implementation(libs.spring.boot)'
  ])('rejects %s', script => {
    expect(referencedPlugins(script, names)).toEqual([])
  })

  it('keeps a plugins block that follows a glob in a string', () => {
    expect(referencedPlugins("exclude '**/*.class'\nalias(libs.plugins.spring.boot)\nexclude '**/*/'", names)).toEqual(['spring.boot'])
  })
})
