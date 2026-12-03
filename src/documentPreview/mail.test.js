import { describe, expect, it } from 'vitest'
import iconv from 'iconv-lite'
import { readMail } from './mail'

const raw = (...lines) => Buffer.from(lines.join('\r\n'))
const paragraphs = preview => preview.blocks.map(block => block.runs.map(run => run.text).join(''))

describe('EML preview', () => {
  it('decodes folded Korean headers and a quoted-printable Korean body', async () => {
    const korean = value => iconv.encode(value, 'euc-kr').toString('base64')
    const body = koreanBody => [...iconv.encode(koreanBody, 'cp949')].map(byte => `=${byte.toString(16).padStart(2, '0').toUpperCase()}`).join('')
    const preview = await readMail(raw(
      `\ufeffFrom: =?EUC-KR?B?${korean('홍길동')}?= <sender@example.test>`,
      'To: 팀: One <one@example.test>, two@example.test;',
      'Cc: three@example.test',
      'Bcc: four@example.test',
      `Subject: =?EUC-KR?B?${korean('한글 제목')}?=`,
      ` =?UTF-8?B?${Buffer.from('입니다').toString('base64')}?=`,
      'Content-Type: text/plain; charset=windows-949',
      'Content-Transfer-Encoding: quoted-printable', '',
      body('  본문입니다') + '=', body(' 이어지는 줄'), body('두 번째 줄')
    ))
    expect(preview.kind).toBe('document')
    expect(paragraphs(preview)).toEqual([
      '한글 제목입니다', '보낸 사람 홍길동 <sender@example.test>',
      '받는 사람 팀: One <one@example.test>, two@example.test;', '참조 three@example.test', '숨은 참조 four@example.test',
      '  본문입니다 이어지는 줄\n두 번째 줄'
    ])
  })

  it('uses the plain alternative and lists decoded filenames without attached content', async () => {
    const preview = await readMail(raw(
      'Subject: Report', 'MIME-Version: 1.0', 'Content-Type: multipart/mixed; boundary="outer"', '',
      '--outer', 'Content-Type: multipart/alternative; boundary="alt"', '',
      '--alt', 'Content-Type: text/plain; charset=utf-8', 'Content-Transfer-Encoding: base64', '',
      Buffer.from('본문\n내용').toString('base64'),
      '--alt', 'Content-Type: text/html; charset=utf-8', '', '<p>other version</p>', '--alt--',
      '--outer', 'Content-Type: application/octet-stream', 'Content-Transfer-Encoding: base64',
      "Content-Disposition: attachment; filename*0*=UTF-8''%EB%B3%B4%EA%B3%A0;", ' filename*1*=.txt', '',
      Buffer.from('secret attachment bytes').toString('base64'),
      '--outer', 'Content-Type: message/rfc822', '', 'Subject: Forwarded subject', '', 'Hidden forwarded body', '--outer--'
    ))
    expect(paragraphs(preview)).toEqual(['Report', '본문\n내용', '첨부파일', '보고.txt', '첨부 메일'])
  })

  it('shows text from an HTML-only message without images, scripts, styles or link targets', async () => {
    const message = raw(
      'Content-Type: text/html; charset=UTF-8', 'Subject: HTML', '',
      '<head><title>Hidden title</title><style>Hidden style</style></head>',
      '<body><p>안녕하세요 &amp; 확인<br>다음 줄</p><script>Hidden script</script>',
      '<p><a href="https://example.test/private">링크 이름</a></p>',
      '<img src="https://example.test/pixel" alt="Hidden image"><span hidden>Hidden content</span></body>'
    )
    const preview = await readMail(message)
    expect(preview.blocks.every(block => block.kind === 'paragraph')).toBe(true)
    expect(paragraphs(preview)).toEqual(['HTML', '안녕하세요 & 확인\n다음 줄\n\n링크 이름'])
  })

  it('rejects invalid inputs and bounds the input, headers, nesting and parts', async () => {
    await expect(readMail(Buffer.from('not a mail message'))).rejects.toThrow('Invalid EML')
    await expect(readMail(Buffer.alloc(20 * 1024 * 1024 + 1))).rejects.toThrow('preview limit')
    await expect(readMail(raw('Subject: ' + 'x'.repeat(256 * 1024), '', 'Body'))).rejects.toThrow('preview limit')

    const depth = Array.from({ length: 30 }, (_, i) => [
      `Content-Type: multipart/mixed; boundary="level-${i}"`, '', `--level-${i}`
    ].join('\r\n'))
    await expect(readMail(raw(...depth, 'Content-Type: text/plain', '', 'Nested',
      ...depth.map((_, i) => `--level-${i}--`).reverse()))).rejects.toThrow('preview limit')

    const parts = '--parts\r\nContent-Type: text/plain\r\n\r\nx\r\n'.repeat(512)
    await expect(readMail(raw('Content-Type: multipart/mixed; boundary="parts"', '', parts + '--parts--'))).rejects.toThrow('preview limit')
  })

  it('marks oversized previews and preserves complete characters at the cutoff', async () => {
    const preview = await readMail(raw('Content-Type: text/plain; charset=utf-8', '', '가'.repeat(159_999) + '🌱'))
    expect(preview.truncated).toBe(true)
    expect(paragraphs(preview)).toEqual(['제목 없음', '가'.repeat(159_999)])
  })
})
