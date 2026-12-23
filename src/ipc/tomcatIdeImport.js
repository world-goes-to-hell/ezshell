const fs = require('node:fs/promises')
const path = require('node:path')
const { createHash } = require('node:crypto')
const { parse } = require('jsonc-parser')
const { parseXml } = require('../sessionImport/filezilla.js')
const { isLocalFilePath } = require('../localKeyPath.js')
const { readPrefix, resolveLocalPreviewPath } = require('../agentChat/localPreview.js')
const { sameOrInside } = require('../localFiles/roots.js')
const { presetRelative } = require('./runPresetStore.js')
const { validContextPath, vmOptionTokens, webDirectory, workspaceVmArguments } = require('./tomcatRun.js')

const MAX_BYTES = 256 * 1024
const MAX_CONFIGS = 24
const CONTROL = /[\p{Cc}\p{Cf}\p{Cs}]/u
const SMART_TOMCAT = 'com.poratu.idea.plugins.tomcat'
const LEGACY_EGOV_REPOSITORY = /^(?:https?:\/\/maven\.egovframe\.(?:kr(?::443|:8080)?|go\.kr:8080)|http:\/\/(?:maven|www)\.egovframe\.go\.kr)\/maven\/?$/i
const IDEA_TOMCAT = new Set(['#com.intellij.j2ee.web.tomcat.TomcatRunConfigurationFactory',
  'com.intellij.j2ee.web.tomcat.TomcatRunConfigurationFactory', 'TomcatRunConfiguration'])
const RSP_TOMCAT = /^org\.jboss\.ide\.eclipse\.as\.server\.tomcat\.\d+$/
const children = (node, name) => Array.isArray(node?.children) ? node.children.filter(item => item?.name === name) : []
const child = (node, name) => children(node, name)[0]
const options = node => new Map(children(node, 'option').map(({ attrs }) => [attrs.name, attrs.value]))
const safeName = value => typeof value === 'string' && !CONTROL.test(value) && value.trim().slice(0, 120)
const portOf = value => (typeof value === 'number' || typeof value === 'string') &&
  /^\d{1,5}$/.test(value) && Number(value) >= 1 && Number(value) <= 65535 ? Number(value) : undefined

function relativePath(root, value) {
  if (!sameOrInside(root, value)) return null
  try { return presetRelative(path.relative(root, value) || '.') } catch { return null }
}

/** Resolve supported project macros without evaluating commands, environment or other IDE variables. */
function projectPath(root, base, value, from = base) {
  if (typeof value !== 'string' || !value || value.length > 4096 || CONTROL.test(value)) return null
  const expanded = value.replace(/^file:\/\/(?=\$PROJECT_DIR\$|\$MODULE_DIR\$)/, '')
    .replace(/^\$PROJECT_DIR\$(?=$|[\\/])|^\$\{workspaceFolder\}(?=$|[\\/])/, () => base)
    .replace(/^\$MODULE_DIR\$(?=$|[\\/])/, () => from)
  if (/\$\{|\$[A-Z_]+\$/i.test(expanded)) return null
  if (!path.isAbsolute(expanded) && /^[/\\]|:/.test(expanded)) return null
  const location = path.resolve(from, expanded)
  return isLocalFilePath(location) && relativePath(root, location) !== null ? location : null
}

async function exactEntry(file, directory = false) {
  if (!file || !path.isAbsolute(file) || !isLocalFilePath(file) || CONTROL.test(file) ||
      path.normalize(file).split(/[\\/]+/).some(part => part.toLowerCase() === '.git')) return null
  const entry = await resolveLocalPreviewPath(file).catch(() => null)
  return entry && path.relative(entry.path, file) === '' && (directory ? entry.stat.isDirectory() : entry.stat.isFile()) ? entry : null
}

async function readConfiguration(file, allowed) {
  if (!allowed()) throw new Error('먼저 잠금을 해제해 주세요.')
  const entry = await exactEntry(file)
  if (!entry) return null
  if (entry.stat.size > MAX_BYTES) throw new Error('IDE 설정 파일이 너무 큽니다.')
  const bytes = await readPrefix(entry, MAX_BYTES + 1, allowed)
  if (bytes.length > MAX_BYTES) throw new Error('IDE 설정 파일이 너무 큽니다.')
  const body = bytes.toString('utf8').replace(/^\uFEFF/, '').trim()
  if (body.startsWith('<')) return parseXml(body)
  const errors = []
  const config = parse(body, errors, { allowTrailingComma: true })
  if (errors.length) throw new Error('IDE 설정 파일을 읽지 못했습니다.')
  return config
}

async function matchingXml(base, relative, pattern) {
  const dir = await exactEntry(path.join(base, relative), true)
  if (!dir) return []
  const found = []
  const entries = await fs.opendir(dir.path)
  for await (const entry of entries) {
    if (entry.isFile() && !CONTROL.test(entry.name) && pattern.test(entry.name)) found.push(path.join(dir.path, entry.name))
    if (found.length === 32) break
  }
  return found.sort()
}

function ideaCandidates(xml) {
  const managers = xml?.name === 'component' ? [xml] : children(xml, 'component')
  const configs = xml?.name === 'configuration' ? [xml] : managers
    .filter(node => ['RunManager', 'ProjectRunConfigurationManager'].includes(node.attrs.name)).flatMap(node => children(node, 'configuration'))
  return configs.flatMap(config => {
    const { type, name, factoryName } = config.attrs
    if (config.attrs.default === 'true') return []
    const fields = options(config)
    if (type === SMART_TOMCAT) return [{ name, source: 'Smart Tomcat', port: fields.get('port') ?? 8080,
      context: fields.get('contextPath'), web: fields.get('docBase'), vm: fields.get('vmOptions') }]
    if (!IDEA_TOMCAT.has(type) || factoryName && factoryName.toLowerCase() !== 'local') return []
    const server = options(child(config, 'server-settings'))
    const run = children(config, 'ConfigurationWrapper').find(node => node.attrs.RunnerId === 'Run')
    const vm = options(run).get('VM_PARAMETERS') ?? fields.get('VM_PARAMETERS')
    const deploy = child(config, 'deployment')?.children.filter(node => ['artifact', 'file', 'external'].includes(node.name)) ?? []
    const common = { name, source: 'IntelliJ', port: server.get('HTTP_PORT') ?? fields.get('HTTP_PORT'), vm }
    return deploy.length ? deploy.slice(0, MAX_CONFIGS).map(item => ({ ...common,
      name: deploy.length > 1 && safeName(item.attrs.name) ? `${name} · ${item.attrs.name}` : name,
      context: options(child(item, 'settings')).get('CONTEXT_PATH') ?? options(item).get('CONTEXT_PATH'),
      artifact: item.name === 'artifact' ? item.attrs.name ?? '' : undefined,
      web: item.name === 'artifact' ? undefined : item.attrs.path ?? item.attrs.name })) : [common]
  })
}

function vscodeCandidates(config) {
  const serverType = config?.['org.jboss.tools.rsp.server.typeId']
  if (typeof serverType === 'string' && RSP_TOMCAT.test(serverType)) {
    const deployments = Object.values(config.deployables ?? {}).slice(0, MAX_CONFIGS)
    const common = { name: config.id, source: 'VS Code · Community Server Connectors',
      port: config['server.http.port'], catalina: config['server.base.dir'] ?? config['server.home.dir'],
      vm: [true, 'true'].includes(config['args.override.boolean']) ? config['args.vm.override.string'] : undefined }
    return deployments.length ? deployments.map(item => {
      const output = item?.options?.option?.['deployment.output.name']
      return { ...common, deploy: item?.path, context: safeName(output) ? `/${output.replace(/\.war$/i, '')}` : undefined }
    }) : [common]
  }
  const launches = Array.isArray(config?.configurations) ? config.configurations : [config]
  return launches.slice(0, MAX_CONFIGS).filter(item => item?.type === 'java' && item.request === 'launch' &&
    item.mainClass === 'org.apache.catalina.startup.Bootstrap')
    .map(item => ({ name: item.name, source: 'VS Code', vm: item.vmArgs, cwd: item.cwd }))
}

function tokenizeVm(raw) {
  if (raw === undefined) return []
  const text = Array.isArray(raw) && raw.every(arg => typeof arg === 'string' && !/["']/u.test(arg))
    ? raw.map(arg => /\s/u.test(arg) ? `"${arg}"` : arg).join(' ') : raw
  if (typeof text !== 'string') throw new Error('VM 인자 형식')
  return vmOptionTokens(text.replace(/[\r\n]+/g, ' '), 'VM 인자 형식', true)
}

function importVm(tokens) {
  const portable = tokens.filter(arg => !/["']|\$\{|\$[A-Z_]+\$/i.test(arg) &&
    /^(?:-D[\w.-]+(?:=.*)?|-X(?:ms|mx|ss)\d+[kmg]?|-XX:[+-]Use\w+GC|-(?:ea|da)|--add-(?:opens|exports|reads)=[\w.$/-]+=[\w.$,-]+)$/i.test(arg) &&
    !/^-D(?:java\.system\.class\.loader|java\.library\.path|java\.security\..*|java\.util\.logging\.manager)(?:=|$)/i.test(arg))
  const { vmArgs } = workspaceVmArguments(portable.map(arg => /\s/u.test(arg) ? `"${arg}"` : arg).join(' '))
  return vmArgs
}

async function candidatesIn(base, allowed, notes) {
  const files = [
    ...await matchingXml(base, '.run', /\.run\.xml$/i),
    ...await matchingXml(base, '.idea/runConfigurations', /\.xml$/i),
    path.join(base, '.idea/workspace.xml'),
    ...await matchingXml(base, '.vscode', /\.json$/i)
  ]
  const candidates = []
  for (const file of files) {
    if (!allowed()) break
    try {
      const config = await readConfiguration(file, allowed)
      candidates.push(...(/\.xml$/i.test(file) ? ideaCandidates(config) : vscodeCandidates(config)))
    } catch { notes.add('읽을 수 없는 IDE 설정 파일이 있습니다.') }
    if (candidates.length >= MAX_CONFIGS) break
  }
  return candidates.slice(0, MAX_CONFIGS)
}

async function artifactFolder(base, name, allowed) {
  for (const file of await matchingXml(base, '.idea/artifacts', /\.xml$/i)) {
    if (!allowed()) return
    const xml = await readConfiguration(file, allowed).catch(() => null)
    const artifact = children(xml, 'artifact').find(item => item.attrs.name === name)
    if (artifact) return child(artifact, 'output-path')?.text
  }
}

async function verifiedWebapp(root, folder) {
  if (!folder) return undefined
  const relative = relativePath(root, folder)
  if (relative === null) return undefined
  const verified = await webDirectory(root, relative).catch(() => null)
  return verified && path.relative(verified, folder) === '' ? relative : undefined
}

async function webFolder(root, base, cwd, candidate) {
  const deployed = projectPath(root, base, candidate.deploy)
  const explicit = projectPath(root, base, candidate.web, candidate.webBase ?? cwd)
  const folders = candidate.web ? [explicit] : [
    explicit,
    deployed, ...['src/main/webapp', 'WebContent', 'WebRoot', '.'].map(folder => path.resolve(cwd, folder)),
    ...(deployed && deployed !== cwd ? ['src/main/webapp', 'WebContent', 'WebRoot'].map(folder => path.resolve(deployed, folder)) : [])
  ]
  const usable = new Set()
  for (const folder of folders.filter(Boolean)) {
    const relative = await verifiedWebapp(root, folder)
    if (relative === undefined) continue
    if (folder === explicit || folder === deployed) return relative
    usable.add(relative)
  }
  return usable.size === 1 ? [...usable][0] : undefined
}

function mavenWarPlugin(build) {
  return [build, child(build, 'pluginManagement')].flatMap(node => children(child(node, 'plugins'), 'plugin'))
    .filter(plugin => child(plugin, 'artifactId')?.text === 'maven-war-plugin')
}

// Read the local WAR layout without running Maven, including explicit output overrides. Unresolved
// expressions stay unknown. Maven still resolves the effective POM and runs only after approval.
async function mavenWar(root, cwd, allowed, parsed) {
  const pom = parsed ?? await readConfiguration(path.join(cwd, 'pom.xml'), allowed).catch(() => null)
  if (pom?.name !== 'project') return null
  const build = child(pom, 'build')
  const artifactId = child(pom, 'artifactId')?.text
  const version = child(pom, 'version')?.text ?? child(child(pom, 'parent'), 'version')?.text
  const values = new Map(child(pom, 'properties')?.children.map(item => [item.name, item.text]) ?? [])
  for (const [name, value] of Object.entries({
    basedir: cwd, 'project.basedir': cwd, artifactId, version, 'project.artifactId': artifactId, 'project.version': version,
    'project.build.directory': child(build, 'directory')?.text ?? '${project.basedir}/target',
    'project.build.finalName': child(build, 'finalName')?.text ?? '${project.artifactId}-${project.version}'
  })) values.set(name, value)
  const resolve = value => {
    if (typeof value !== 'string') return undefined
    for (let step = 0; step < 12 && value.length <= 4096; step++) {
      if (!value.includes('${')) return value
      const next = value.replace(/\$\{([^{}]+)\}/g, (match, name) => values.get(name) ?? match)
      if (next === value) break
      value = next
    }
    return undefined
  }
  if (resolve(child(pom, 'packaging')?.text) !== 'war') return null
  const plugins = mavenWarPlugin(build)
  const settings = name => plugins.map(plugin => {
    const execution = children(child(plugin, 'executions'), 'execution').find(item => child(item, 'id')?.text === 'default-war')
    return child(child(execution, 'configuration'), name)?.text ?? child(child(plugin, 'configuration'), name)?.text
  }).find(value => value !== undefined)
  if (resolve(settings('skip') ?? values.get('maven.war.skip')) === 'true') return null
  const output = resolve(settings('webappDirectory') ?? '${project.build.directory}/${project.build.finalName}')
  const deploy = output && projectPath(root, cwd, output)
  if (!deploy) return null
  const source = resolve(settings('warSourceDirectory') ?? '${project.basedir}/src/main/webapp')
  const webSource = source && projectPath(root, cwd, source)
  const containerConfig = resolve(settings('containerConfigXML'))
  const contextFile = (containerConfig && projectPath(root, cwd, containerConfig))
    || (webSource && path.join(webSource, 'META-INF/context.xml'))
  const missing = []
  for (const dependency of children(child(pom, 'dependencies'), 'dependency')) {
    if (child(dependency, 'scope')?.text !== 'system') continue
    const value = resolve(child(dependency, 'systemPath')?.text)
    const jar = value && projectPath(root, cwd, value)
    if (jar && path.extname(jar).toLowerCase() === '.jar' && !(await exactEntry(jar))) missing.push(path.basename(jar))
  }
  const deploymentNotice = missing.length
    ? `pom.xml에서 직접 참조하는 로컬 JAR ${missing.length}개를 찾지 못했습니다. Maven 빌드 전에 원본에서 복원하세요 (${missing.slice(0, 5).join(', ')}${missing.length > 5 ? ' 외' : ''}).`
    : undefined
  return { webapp: relativePath(root, deploy), contextFile, source: 'Maven WAR',
    prepare: { tool: 'maven', goals: 'package' }, deploymentNotice }
}

function mavenRepositoryNotice(pom) {
  const repositories = [
    ...children(child(pom, 'repositories'), 'repository'),
    ...children(child(pom, 'pluginRepositories'), 'pluginRepository')
  ]
  for (const repo of repositories) {
    const repositoryId = child(repo, 'id')?.text
    const previousUrl = child(repo, 'url')?.text
    if (repositoryId === 'egovframe' && LEGACY_EGOV_REPOSITORY.test(previousUrl ?? '')) {
      return { repositoryId, previousUrl, url: 'https://maven.egovframe.go.kr/maven/' }
    }
  }
}

async function inspectMavenRepository(cwd, allowed) {
  const pom = await readConfiguration(path.join(cwd, 'pom.xml'), allowed).catch(() => null)
  return pom?.name === 'project' ? mavenRepositoryNotice(pom) : undefined
}

// The agent setup reads the same WAR layout as IDE import and adds the hints it can verify in the POM.
async function mavenWarSetup(root, cwd, allowed) {
  const pom = await readConfiguration(path.join(cwd, 'pom.xml'), allowed).catch(() => null)
  if (pom?.name !== 'project') return null
  const war = await mavenWar(root, cwd, allowed, pom)
  if (!war) return null
  const properties = child(pom, 'properties')
  const build = child(pom, 'build')
  const compiler = [build, child(build, 'pluginManagement')].flatMap(node => children(child(node, 'plugins'), 'plugin'))
    .find(item => child(item, 'artifactId')?.text === 'maven-compiler-plugin')
  const config = child(compiler, 'configuration')
  const javaFeature = ['release', 'source', 'target'].flatMap(name =>
    [child(properties, 'maven.compiler.' + name)?.text, child(config, name)?.text]).concat(child(properties, 'java.version')?.text)
    .map(value => {
      const property = /^\$\{([\w.-]+)\}$/.exec(value ?? '')?.[1]
      const resolved = property ? child(properties, property)?.text : value
      return Number(/^(?:1\.)?(\d{1,2})$/.exec(resolved ?? '')?.[1]) || 0
    }).find(Boolean) ?? null
  const jakarta = children(child(pom, 'dependencies'), 'dependency')
    .some(item => child(item, 'groupId')?.text === 'jakarta.servlet' && child(item, 'artifactId')?.text === 'jakarta.servlet-api')
  const pomHash = createHash('sha256').update(JSON.stringify(pom)).digest('hex')
  return { ...war, contextXml: (await deployContext(root, war.webapp, war.contextFile, allowed)).contextXml,
    javaFeature, jakarta, repositoryNotice: mavenRepositoryNotice(pom), pomHash }
}

async function deployContext(root, webapp, source, allowed) {
  const output = webapp && path.join(root, webapp, 'META-INF/context.xml')
  for (const file of [output, source].filter(Boolean)) {
    const config = await readConfiguration(file, allowed).catch(() => null)
    if (config?.name === 'Context') return { contextXml: relativePath(root, file) }
  }
  return {}
}

/** Inspect only the worktree and the selected module. A picked IDE file authorizes only that one file. */
async function importTomcatIde(root, cwd, file, allowed = () => true) {
  const notes = new Set()
  const found = []
  if (file) {
    const config = await readConfiguration(file, allowed).catch(() => { throw new Error('선택한 IDE 설정 파일을 읽지 못했습니다.') })
    if (!config) throw new Error('이 PC의 일반 IDE 설정 파일을 선택해 주세요.')
    const candidates = config.name && Array.isArray(config.children) ? ideaCandidates(config) : vscodeCandidates(config)
    found.push(...candidates.map(candidate => ({ candidate, base: root })))
  } else {
    for (const base of new Set([cwd, root])) {
      const candidates = await candidatesIn(base, allowed, notes)
      found.push(...candidates.map(candidate => ({ candidate, base })))
    }
  }
  const servers = new Map()
  const artifacts = new Map()
  let maven
  const fromMaven = () => (maven ??= mavenWar(root, cwd, allowed))
  const deployments = new Set(found.filter(({ base, candidate }) => base === cwd && candidate.artifact !== undefined)
    .map(({ candidate }) => candidate.artifact))
  for (const { candidate, base } of found.slice(0, MAX_CONFIGS)) {
    if (!allowed()) break
    const name = safeName(candidate.name) || candidate.source
    let tokens = []
    let vmArgs
    try {
      tokens = tokenizeVm(candidate.vm)
      vmArgs = importVm(tokens)
      if (tokens.length > vmOptionTokens(vmArgs).length) notes.add('IDE 전용, 자격 증명 또는 지원 범위 밖의 VM 인자를 건너뛰었습니다.')
    } catch { notes.add('일부 VM 인자를 읽지 못했습니다.') }
    const catalina = candidate.catalina ?? tokens.find(arg => /^-Dcatalina\.base=/i.test(arg))?.split('=').slice(1).join('=')
    const working = projectPath(root, base, candidate.cwd) ?? base
    const catalinaPath = projectPath(root, base, catalina, working)
    const config = catalinaPath && await readConfiguration(path.join(catalinaPath, 'conf/server.xml'), allowed).catch(() => null)
    const services = config?.name === 'Server' ? children(config, 'Service') : []
    const connector = services.flatMap(service => children(service, 'Connector')).find(({ attrs }) =>
      /^(?:HTTP\/|org\.apache\.coyote\.http11\.|$)/i.test(attrs.protocol ?? '') && attrs.SSLEnabled !== 'true')
    const contexts = services.flatMap(service => children(child(service, 'Engine'), 'Host'))
      .flatMap(host => children(host, 'Context').map(context => ({ context: context.attrs, host: host.attrs })))
    const single = contexts.length === 1 ? contexts[0] : undefined
    const port = portOf(candidate.port) ?? portOf(connector?.attrs.port)
    const contextPath = candidate.context ?? (single && (single.context.path || '/'))
    let deployment
    let contextFile
    if (candidate.artifact !== undefined) {
      const artifactKey = JSON.stringify([base, candidate.artifact])
      if (!artifacts.has(artifactKey)) artifacts.set(artifactKey, await artifactFolder(base, candidate.artifact, allowed))
      const folder = projectPath(root, base, artifacts.get(artifactKey))
      const webapp = await verifiedWebapp(root, folder)
      const war = !webapp && base === cwd && deployments.size === 1 ? await fromMaven() : null
      if (war) {
        const { webapp, prepare, deploymentNotice } = war
        deployment = { webapp, prepare, ...(deploymentNotice && { deploymentNotice }) }
        contextFile = war.contextFile
      } else {
        deployment = { webapp: webapp ?? '', prepare: null,
          ...(!webapp && { deploymentNotice: 'IntelliJ 배포 폴더를 확인할 수 없습니다. WEB-INF가 있는 배포 폴더를 지정하거나 기동 전 빌드를 설정하세요.' }) }
      }
    } else {
      const docBase = single?.context.docBase
      const hostBase = single && projectPath(root, base, single.host.appBase ?? 'webapps', catalinaPath)
      const web = candidate.web ?? (docBase && (path.isAbsolute(docBase) || hostBase) ? docBase : undefined)
      const webapp = await webFolder(root, base, cwd, { ...candidate, web, webBase: candidate.web ? cwd : hostBase })
      deployment = webapp ? { webapp } : {}
    }
    const server = { name, source: candidate.source, ...deployment, ...(port && { port }), ...(vmArgs && { vmArgs }),
      ...(validContextPath(contextPath) && { contextPath }),
      ...await deployContext(root, deployment.webapp, contextFile, allowed) }
    servers.set(JSON.stringify(server), server)
  }
  if (!file && servers.size === 0) {
    const war = await fromMaven()
    if (war) {
      const { contextFile, deploymentNotice, ...deployment } = war
      const server = { name: 'Maven WAR', ...deployment, ...(deploymentNotice && { deploymentNotice }),
        ...await deployContext(root, deployment.webapp, contextFile, allowed) }
      servers.set(JSON.stringify(server), server)
    }
  }
  return { servers: [...servers.values()], notes: [...notes] }
}

module.exports = { importTomcatIde, inspectMavenRepository, mavenWarSetup, readConfiguration, importVm }
