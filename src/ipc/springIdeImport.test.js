import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { importSpringLaunches } from './springIdeImport.js'

let fixture
let root

beforeEach(async () => {
  fixture = await realpath(await mkdtemp(path.join(tmpdir(), 'ezshell-ide-spring-')))
  root = path.join(fixture, 'project')
  await mkdir(root)
})
afterEach(async () => rm(fixture, { recursive: true, force: true }))

async function launch(base, configurations) {
  const file = path.join(base, '.vscode/launch.json')
  await mkdir(path.dirname(file), { recursive: true })
  await writeFile(file, `// VS Code 는 주석을 허용한다\n${JSON.stringify({ version: '0.2.0', configurations })}`)
}
const boot = extra => ({ type: 'java', request: 'launch', name: 'API', mainClass: 'com.example.ApiApplication', ...extra })

describe('VS Code Spring Boot launches', () => {
  it('reads the port, profile and VM options of a launch', async () => {
    await launch(root, [boot({ vmArgs: '-Xmx1g -Dfile.encoding=UTF-8', args: '--spring.profiles.active=local --server.port=8081' })])
    const result = await importSpringLaunches(root, root)
    expect(result.launches).toEqual([{ name: 'API', mainClass: 'ApiApplication', port: 8081,
      vmArgs: '-Xmx1g -Dfile.encoding=UTF-8 -Dspring.profiles.active=local', notes: [] }])
  })

  it('takes program arguments over VM options over environment variables', async () => {
    await launch(root, [
      boot({ name: 'args', args: ['--server.port=1001'], vmArgs: ['-Dserver.port=1002', '-Dspring.profiles.active=vm'], env: { SERVER_PORT: '1003', SPRING_PROFILES_ACTIVE: 'env' } }),
      boot({ name: 'env', env: { SERVER_PORT: '1003', SPRING_PROFILES_ACTIVE: 'dev,local' } })
    ])
    const { launches } = await importSpringLaunches(root, root)
    expect(launches.map(({ port, vmArgs }) => ({ port, vmArgs }))).toEqual([
      { port: 1001, vmArgs: '-Dspring.profiles.active=vm' },
      { port: 1003, vmArgs: '-Dspring.profiles.active=dev,local' }
    ])
  })

  it('never copies credentials, other environment values or other program arguments', async () => {
    await launch(root, [boot({
      vmArgs: '-Dspring.datasource.password=vmsecret -Dapp.url=jdbc:mysql://admin:urlsecret@db/app -Ddb.query=jdbc:h2:x?password=querysecret -Xmx512m',
      args: '--spring.datasource.password=argsecret --app.name=shop',
      env: { DB_PASSWORD: 'envsecret', APP_MODE: 'plainvalue' },
      envFile: '${workspaceFolder}/.env'
    })])
    const result = await importSpringLaunches(root, root)
    expect(result.launches[0].vmArgs).toBe('-Xmx512m')
    expect(JSON.stringify(result)).not.toMatch(/secret|plainvalue/)
    expect(result.launches[0].notes.join(' ')).toContain('DB_PASSWORD, APP_MODE')
    expect(result.launches[0].notes.join(' ')).toContain('프로그램 인자 2개')
    expect(result.launches[0].notes.join(' ')).toContain('envFile')
  })

  it('skips Tomcat, current-file, attach and non-Java configurations', async () => {
    await launch(root, [
      boot({ name: 'tomcat', mainClass: 'org.apache.catalina.startup.Bootstrap' }),
      boot({ name: 'file', mainClass: '${file}' }),
      boot({ name: 'attach', request: 'attach' }),
      { type: 'node', request: 'launch', name: 'web', program: 'app.js' },
      boot({ name: 'kept' })
    ])
    const { launches } = await importSpringLaunches(root, root)
    expect(launches.map(item => item.name)).toEqual(['kept'])
  })

  it('leaves out values that need VS Code to resolve them', async () => {
    await launch(root, [boot({ vmArgs: '-Dapp.home=${workspaceFolder}/home -Xmx1g', args: '--server.port=${env:PORT}', env: { SPRING_PROFILES_ACTIVE: '${input:profile}' } })])
    const [item] = (await importSpringLaunches(root, root)).launches
    expect(item.port).toBeUndefined()
    expect(item.vmArgs).toBe('-Xmx1g')
  })

  it('reads the run folder first, then the worktree root', async () => {
    const cwd = path.join(root, 'backend')
    await launch(root, [boot({ name: 'root launch' })])
    await launch(cwd, [boot({ name: 'backend launch' })])
    const { launches } = await importSpringLaunches(root, cwd)
    expect(launches.map(item => item.name)).toEqual(['backend launch', 'root launch'])
  })

  it('reports an unreadable file and finds nothing without one', async () => {
    expect(await importSpringLaunches(root, root)).toEqual({ launches: [], notes: [] })
    await mkdir(path.join(root, '.vscode'))
    await writeFile(path.join(root, '.vscode/launch.json'), '{ broken')
    const result = await importSpringLaunches(root, root)
    expect(result.launches).toEqual([])
    expect(result.notes.join(' ')).toContain('읽지 못했습니다')
  })

  it('reads nothing while the app is locked', async () => {
    await launch(root, [boot()])
    expect((await importSpringLaunches(root, root, () => false)).launches).toEqual([])
  })
})
