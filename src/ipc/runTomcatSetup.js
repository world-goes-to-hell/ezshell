const path = require('node:path')
const { resolveLocalPreviewPath } = require('../agentChat/localPreview.js')
const { sameOrInside } = require('../localFiles/roots.js')
const { jdkHome, selectMavenJdk } = require('../runtimes/mavenJdk.js')
const { directoryInProject, presetRelative } = require('./runPresetStore.js')
const { loadEclipseProject } = require('./eclipseProject.js')
const { mavenWarSetup } = require('./tomcatIdeImport.js')
const { validContextPath, planTomcat } = require('./tomcatRun.js')

const EGOV_MIRROR = { repositoryId: 'egovframe', url: 'https://maven.egovframe.go.kr/maven/' }
const local = file => resolveLocalPreviewPath(file).catch(() => null)

async function localMaven(cwd, options) {
  const name = process.platform === 'win32' ? 'mvnw.cmd' : 'mvnw'
  const wrapper = await local(path.join(cwd, name))
  if (wrapper?.stat.isFile() && sameOrInside(cwd, wrapper.path)) return { label: name }
  const home = await options.toolHomeFor('maven')
  const cli = process.platform === 'win32' ? 'mvn.cmd' : 'mvn'
  const installed = home && await local(path.join(home, 'bin', cli))
  if (installed?.stat.isFile()) return { label: path.basename(home), executable: installed.path }
  const search = process.env.PATH?.split(path.delimiter) ?? []
  for (const folder of search) {
    const clean = folder.replace(/^"|"$/g, '')
    if (!path.isAbsolute(clean)) continue
    const found = await local(path.join(clean, cli))
    if (found?.stat.isFile()) return { label: 'PATH의 ' + cli, executable: found.path }
  }
  return null
}

async function makeTomcatSetup(project, { relative, pickedJdk }, options, allowed) {
  const cwd = await directoryInProject(project.worktree, relative)
  const [war, eclipse, jdks, tools, maven] = await Promise.all([
    mavenWarSetup(project.worktree, cwd, allowed),
    loadEclipseProject(project.worktree, cwd).catch(() => null),
    options.listJdks(), options.listTools(), localMaven(cwd, options)
  ])
  if (!war) throw new Error('현재 작업 폴더의 pom.xml에서 Maven WAR 배포 경로를 확인하지 못했습니다.')
  const java = Math.max(war.jakarta ? 11 : 0, war.javaFeature ?? eclipse?.release ?? 17)
  const tomcatSeries = war.jakarta ? '10.1' : java <= 7 ? '7' : '9'
  const tomcat = tools.find(item => item.tool === 'tomcat' && item.series === tomcatSeries)
  const candidate = jdks.find(item => item.feature === java)
  let projectJdk = await jdkHome(pickedJdk)
  if (projectJdk?.feature !== java) projectJdk = await jdkHome(candidate && await options.javaHomeOf(candidate.id))
  if (projectJdk?.feature !== java) projectJdk = null
  const explicit = projectJdk && projectJdk.home === pickedJdk
  const runner = java < 17 ? await selectMavenJdk({ jdks, javaHomeOf: options.javaHomeOf }) : null
  const contextPath = validContextPath(eclipse?.draft.contextPath) ? eclipse.draft.contextPath : '/'
  const mavenMirrors = war.egovHttp ? [EGOV_MIRROR] : []
  const input = {
    name: 'Tomcat', kind: 'tomcat', relative, tomcat: tomcat?.id, webapp: war.webapp, port: 8080, contextPath,
    jdk: explicit ? 'system' : candidate?.id,
    env: explicit ? { JAVA_HOME: projectJdk.home, JRE_HOME: projectJdk.home } : {},
    prepare: war.prepare, contextXml: war.contextXml, mavenRunner: runner?.id, mavenSplit: Boolean(runner)
  }
  const launch = tomcat ? await planTomcat({ ...input, vmArgs: '' }, cwd, options).catch(() => null) : null
  const missing = []
  if (!launch) missing.push('tomcat')
  if (!projectJdk) missing.push('jdk')
  if (java < 17 && !runner) missing.push('mavenJdk')
  if (!maven) missing.push('maven')
  const details = {
    name: input.name, relative, webapp: war.webapp, contextPath, contextXml: war.contextXml, port: input.port, java,
    jdkPath: explicit ? projectJdk.home : undefined, tomcatSeries, tomcatVersion: tomcat?.version,
    maven: maven?.label, mavenJava: runner?.feature ?? Math.max(java, 17), mirrors: mavenMirrors, missing, notice: war.deploymentNotice
  }
  return { input, mavenMirrors, details, pomHash: war.pomHash,
    runtimePaths: [projectJdk?.home, runner?.home, launch?.home, maven?.executable, launch?.prepareCommand], cwd }
}

async function chooseTomcatSetupJdk(chosen, java) {
  const picked = await jdkHome(chosen)
  if (picked?.feature !== java) throw new Error(`bin에 java와 javac가 있는 JDK ${java} 설치 폴더를 선택해 주세요.`)
  return picked.home
}

function tomcatSetupFolder(project) {
  const relative = path.relative(project.worktree, project.cwd || project.worktree)
  return presetRelative(relative || '.')
}

module.exports = { makeTomcatSetup, chooseTomcatSetupJdk, tomcatSetupFolder }
