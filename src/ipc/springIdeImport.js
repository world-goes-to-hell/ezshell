// VS Code `.vscode/launch.json` Java launches as Spring Boot preset drafts: the port, the profile and the
// JVM options the preset dialog has fields for. A launch.json often holds passwords, so nothing else is
// copied: other environment variables are only named and other program arguments only counted.
const path = require('node:path')
const { readConfiguration, importVm } = require('./tomcatIdeImport.js')
const { vmOptionTokens } = require('./tomcatRun.js')
const { redactRunSecrets } = require('./runSecrets.js')

const MAX_LAUNCHES = 24
const MAX_VM_ARGS = 4096
const MAX_NAMES = 8
const TOMCAT_MAIN = 'org.apache.catalina.startup.Bootstrap'
const CONTROL = /[\p{Cc}\p{Cf}\p{Cs}]/u
const PROFILE_NAMES = /^[\w.,-]{1,200}$/
const ENV_NAME = /^[A-Za-z_]\w{0,127}$/
const VARIABLE = /\$\{/

const label = value => typeof value === 'string' && !CONTROL.test(value) ? value.trim().slice(0, 120) : ''
const portOf = value => /^\d{1,5}$/.test(String(value)) && Number(value) >= 1 && Number(value) <= 65535 ? Number(value) : undefined
const profileOf = value => typeof value === 'string' && PROFILE_NAMES.test(value) ? value : undefined

/** launch.json takes a command line or a list; quotes only group words */
function words(raw) {
  if (Array.isArray(raw)) return raw.filter(word => typeof word === 'string')
  if (typeof raw !== 'string') return []
  return (raw.match(/(?:"[^"]*"|'[^']*'|[^\s"'])+/g) ?? []).map(word => word.replace(/["']/g, ''))
}

function vmTokens(raw, notes) {
  if (raw === undefined) return []
  const text = Array.isArray(raw) ? words(raw).map(word => /\s/u.test(word) ? `"${word}"` : word).join(' ') : raw
  try {
    if (typeof text !== 'string') throw new Error('VM 인자 형식')
    return vmOptionTokens(text.replace(/[\r\n]+/g, ' '), 'VM 인자 형식', true)
  } catch {
    notes.push('VM 인자를 읽지 못했습니다.')
    return []
  }
}

/** The value of `name=value` in the first word that starts with one of the prefixes */
const valueOf = (list, prefix) => list.findLast(word => word.startsWith(prefix))?.slice(prefix.length)

// One option at a time: a single option the Windows shell rules refuse must not drop the others
function allowedVm(token) {
  try { return redactRunSecrets(token) === token ? importVm([token]) : '' } catch { return '' }
}

function draftOf(item) {
  const notes = []
  const args = words(item.args)
  const vm = vmTokens(item.vmArgs, notes)
  const env = item.env && typeof item.env === 'object' && !Array.isArray(item.env) ? item.env : {}
  const profiles = [valueOf(args, '--spring.profiles.active='), valueOf(vm, '-Dspring.profiles.active='), env.SPRING_PROFILES_ACTIVE]
  const ports = [valueOf(args, '--server.port='), valueOf(vm, '-Dserver.port='), env.SERVER_PORT]
  const profile = profiles.map(profileOf).find(Boolean)
  const port = ports.map(portOf).find(Boolean)

  const rest = vm.filter(token => !/^-D(?:spring\.profiles\.active|server\.port)=/.test(token))
  const kept = rest.map(allowedVm).filter(Boolean)
  const vmArgs = [...kept, ...(profile ? [`-Dspring.profiles.active=${profile}`] : [])].join(' ')

  if ([...profiles, ...ports, ...rest].some(value => typeof value === 'string' && VARIABLE.test(value))) {
    notes.push('VS Code 변수(${…})가 든 값은 가져오지 않았습니다.')
  }
  const skipped = rest.filter(token => !VARIABLE.test(token)).length - kept.length
  if (skipped > 0) notes.push(`자격 증명으로 보이거나 지원하지 않는 VM 인자 ${skipped}개를 건너뛰었습니다.`)
  const others = args.filter(word => !/^--(?:spring\.profiles\.active|server\.port)=/.test(word)).length
  if (others > 0) notes.push(`프로그램 인자 ${others}개는 가져오지 않았습니다.`)
  const names = Object.keys(env).filter(name => ENV_NAME.test(name) && !['SPRING_PROFILES_ACTIVE', 'SERVER_PORT'].includes(name))
  if (names.length > 0) {
    notes.push(`환경 변수 ${names.slice(0, MAX_NAMES).join(', ')}${names.length > MAX_NAMES ? ' 외' : ''}는 가져오지 않았습니다. 필요하면 고급 설정에 입력하세요.`)
  }
  if (item.envFile !== undefined) notes.push('envFile 은 읽지 않았습니다.')

  const mainClass = label(item.mainClass).split('.').pop()
  return {
    name: label(item.name) || mainClass,
    mainClass,
    ...(port && { port }),
    ...(vmArgs && vmArgs.length <= MAX_VM_ARGS && { vmArgs }),
    notes
  }
}

const isApplication = item => item?.type === 'java' && item.request === 'launch' && typeof item.mainClass === 'string' &&
  item.mainClass !== TOMCAT_MAIN && !VARIABLE.test(item.mainClass)

/** The run folder's launch.json first, then the worktree root's */
async function importSpringLaunches(root, cwd, allowed = () => true) {
  const launches = []
  const notes = []
  for (const base of new Set([cwd, root])) {
    if (!allowed() || launches.length >= MAX_LAUNCHES) break
    try {
      const config = await readConfiguration(path.join(base, '.vscode/launch.json'), allowed)
      const configurations = Array.isArray(config?.configurations) ? config.configurations : []
      launches.push(...configurations.filter(isApplication).slice(0, MAX_LAUNCHES - launches.length).map(draftOf))
    } catch {
      notes.push('.vscode/launch.json 을 읽지 못했습니다.')
    }
  }
  return { launches, notes }
}

module.exports = { importSpringLaunches }
