import { describe, expect, it } from 'vitest'
import { linkKeysIn, linkTarget } from './links.js'

describe('links in an agent\'s answer', () => {
  it('reads files of this PC and web pages, one key whatever the spelling', () => {
    expect(linkTarget('C:/Users/me/a.txt', 'win32')).toEqual({ kind: 'path', path: 'C:\\Users\\me\\a.txt', key: 'c:\\users\\me\\a.txt' })
    expect(linkTarget('file:///C:/Users/me/a%20b.txt', 'win32')?.path).toBe('C:\\Users\\me\\a b.txt')
    expect(linkTarget('C:/Users/me/a%20b.txt', 'win32')?.key).toBe('c:\\users\\me\\a b.txt')
    expect(linkTarget('/home/me/a.txt', 'linux')).toEqual({ kind: 'path', path: '/home/me/a.txt', key: '/home/me/a.txt' })
    expect(linkTarget('https://example.com/docs', 'win32')).toEqual({ kind: 'url', url: 'https://example.com/docs', key: 'https://example.com/docs' })
  })

  it('refuses network shares, relative paths and other schemes', () => {
    for (const bad of ['\\\\host\\share\\a', '//host/share', 'file://host/share/a', 'a.txt', '../a', 'javascript:alert(1)', '%APPDATA%\\a', 'C:/a\nb']) {
      expect(linkTarget(bad, 'win32')).toBeNull()
    }
  })

  it('reads a slash-prefixed Windows drive path and authorizes the same file under either spelling', () => {
    const href = '/D:/proj/my%20file.sql:42:5'
    const native = 'D:/proj/my%20file.sql:42:5'
    expect(linkTarget(href, 'win32')).toEqual({ kind: 'path', path: 'D:\\proj\\my file.sql', key: 'd:\\proj\\my file.sql', line: 42 })
    expect(linkKeysIn(`[SQL](${href}) [SQL](${native})`, 'win32')).toEqual(['d:\\proj\\my file.sql'])
    expect(linkTarget('//D:/proj/my.sql', 'win32')).toBeNull()
    expect(linkTarget('/D:/proj/my.sql', 'linux')?.path).toBe('/D:/proj/my.sql')
  })

  it('takes the line off a link to a place in a file (Codex: path:187, GitHub style: #L12)', () => {
    expect(linkTarget('D:/proj/README.md:187', 'win32')).toEqual({ kind: 'path', path: 'D:\\proj\\README.md', key: 'd:\\proj\\readme.md', line: 187 })
    expect(linkTarget('D:/proj/app.ts:12:5', 'win32')).toMatchObject({ path: 'D:\\proj\\app.ts', line: 12 })
    expect(linkTarget('/home/me/app.py#L42', 'linux')).toMatchObject({ path: '/home/me/app.py', line: 42 })
    expect(linkTarget('/home/me/app.py#L42-L50', 'linux')).toMatchObject({ path: '/home/me/app.py', line: 42 })
    // The drive letter is not a line
    expect(linkTarget('D:/proj', 'win32')).toEqual({ kind: 'path', path: 'D:\\proj', key: 'd:\\proj' })
  })

  it('reads a relative link against the agent\'s folder (Claude writes docs/x.md), never without one', () => {
    expect(linkTarget('docs/figma/plugin.md', 'win32', 'D:\\proj')).toMatchObject({ path: 'D:\\proj\\docs\\figma\\plugin.md', key: 'd:\\proj\\docs\\figma\\plugin.md' })
    expect(linkTarget('../plan/a.md:3', 'win32', 'D:\\proj\\docs')).toMatchObject({ path: 'D:\\proj\\plan\\a.md', line: 3 })
    expect(linkTarget('./src/a.ts', 'linux', '/home/me/proj')).toMatchObject({ path: '/home/me/proj/src/a.ts' })
    expect(linkTarget('docs/x.md', 'win32')).toBeNull()
    // Not paths: other schemes, placeholders and patterns from code
    for (const bad of ['app://{{connector_id}}', 'plugin://x', '?:\\s|$', '#anchor', 'mailto:a@b.c', '${bad}', 'a\\\\host']) {
      expect(linkTarget(bad, 'win32', 'D:\\proj')).toBeNull()
    }
  })

  it('finds the links of Markdown, autolinks and bare addresses', () => {
    const text = '- [mcp.json](C:/Users/me/mcp.json) · [문서](https://example.com/a)\n- <https://example.com/b> and https://example.com/c.\n- [share](\\\\host\\x)'
    expect(linkKeysIn(text, 'win32')).toEqual(['c:\\users\\me\\mcp.json', 'https://example.com/a', 'https://example.com/b', 'https://example.com/c'])
    // A relative link counts with the agent's folder; a line does not change the key
    expect(linkKeysIn('[plan](docs/plan.md) [r](D:/proj/README.md:9)', 'win32', 'D:\\proj')).toEqual(['d:\\proj\\docs\\plan.md', 'd:\\proj\\readme.md'])
  })

  it('matches the exact destination of a bare address in formatted prose', () => {
    const address = 'http://127.0.0.1:47294/ezshell/file-owners.html'
    expect(linkKeysIn(`**${address}**\n\n(${address}?view=(all))`)).toEqual([address, `${address}?view=(all)`])
  })

  it('authorizes link destinations without counting URL examples, image sources or nested labels', () => {
    const text = '`https://example.com/code`\n\n```sh\n[code](https://example.com/fenced)\n```\n\n'
      + '![image](https://example.com/img) [https://example.com/label](https://example.com/destination)\n\n'
      + '[`docs/inside.md`](docs/destination.md) and [reference][ref]\n\n[ref]: https://example.com/reference'
    expect(linkKeysIn(text, 'win32', 'D:\\proj')).toEqual([
      'https://example.com/destination', 'd:\\proj\\docs\\destination.md', 'https://example.com/reference'
    ])
  })

  it('finds a path written as inline code, as the chat draws it (2026-11-23 user report)', () => {
    const text = '파일 위치: `D:\\DEV\\work\\db\\rsrc-mng-role-existing-emp.sql`\n- `src/ipc/a.js:12` · `docs/plan/` · `../b.md`'
    expect(linkKeysIn(text, 'win32', 'D:\\proj')).toEqual([
      'd:\\dev\\work\\db\\rsrc-mng-role-existing-emp.sql', 'd:\\proj\\src\\ipc\\a.js', 'd:\\proj\\docs\\plan', 'd:\\b.md'
    ])
    // Names, slash commands, branches and bare file names are not paths
    expect(linkKeysIn('`role_sn` `/compact` `feat/log-view` `rsrc-mng-role.sql` `a b/c.md` `\\\\host\\x\\a.sql`', 'win32', 'D:\\proj')).toEqual([])
  })
})
