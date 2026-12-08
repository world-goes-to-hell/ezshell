import { describe, expect, it } from 'vitest'
import { renderRocketChatMarkdown } from './rocketChatMarkdown'

describe('Rocket.Chat Markdown', () => {
  it('renders the Rocket.Chat inline markers alongside standard Markdown', () => {
    const html = renderRocketChatMarkdown('*굵게* **표준 굵게** _기울임_ ~취소선~ ~~표준 취소선~~ `*코드*`', true)
    expect(html).toContain('<strong>굵게</strong> <strong>표준 굵게</strong> <em>기울임</em> <s>취소선</s> <s>표준 취소선</s> <code>*코드*</code>')
    expect(renderRocketChatMarkdown('9~10시와 11~12시\n\n두 번째 줄  들여쓰기', true)).toBeNull()
  })

  it('renders a heading, a quote, a table, a code block and read-only tasks', () => {
    const text = '# 제목\n\n> 인용\n\n- [x] 완료\n- [ ] 남은 일\n\n| 이름 | 상태 |\n| --- | --- |\n| 하나 | 준비 |\n\n```txt\n<raw>\n```'
    const html = renderRocketChatMarkdown(text, true)
    expect(html).toContain('<h1>제목</h1>')
    expect(html).toContain('<blockquote>')
    expect(html).toContain('aria-label="완료">☑')
    expect(html).toContain('aria-label="미완료">☐')
    expect(html).not.toContain('<input')
    expect(html).toContain('<td>하나</td>')
    expect(html).toContain('<pre><code class="language-txt">&lt;raw&gt;')
  })

  it('keeps raw tags and images inert and renders a menu trigger for safe link destinations', () => {
    const text = '<b>원문</b> ![대체 문구](https://example.com/private.png) [정상 링크](https://example.com/?a=1&b=2) [파일](file:///C:/test.txt)'
    const html = renderRocketChatMarkdown(text, true)
    expect(html).toContain('&lt;b&gt;원문&lt;/b&gt;')
    expect(html).toContain('[대체 문구]')
    expect(html).toContain('data-href="https://example.com/?a=1&amp;b=2"')
    expect(html).toContain('aria-haspopup="menu"')
    expect(html?.match(/data-href=/g)).toHaveLength(1)
    expect(html).not.toContain('<img')
    expect(html).not.toContain('<a ')
    expect(renderRocketChatMarkdown(text, false)).not.toContain('<button')
  })

  it('displays escaped mention names in formatted text and preserves code and unconfirmed handles', () => {
    const mentions = new Map([['7024', '테스트 <사용자> & 팀'], ['duri', '']])
    const html = renderRocketChatMarkdown('*@7024* @Duri. 일반 @7000 `@7024`', true, mentions)
    expect(html).toContain('<strong><span class="rocketchat-message-mention">@테스트 &lt;사용자&gt; &amp; 팀</span></strong>')
    expect(html).toContain('<span class="rocketchat-message-mention">@Duri</span>. 일반 @7000 <code>@7024</code>')
    expect(html?.match(/rocketchat-message-mention/g)).toHaveLength(2)
  })
})
