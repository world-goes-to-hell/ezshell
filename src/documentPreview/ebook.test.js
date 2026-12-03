import { describe, expect, it, vi } from 'vitest'
import { zipOf } from '../../e2e/support/jdkFixture.js'
import { openPackage } from './archive.js'
import { readEbook } from './ebook.js'

const ocf = 'urn:oasis:names:tc:opendocument:xmlns:container'
const opf = 'http://www.idpf.org/2007/opf'
const xhtml = 'http://www.w3.org/1999/xhtml'
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jcNwAAAAASUVORK5CYII=', 'base64')

function chapter(body, title = '') {
  return `<html xmlns="${xhtml}"><head><title>${title}</title></head><body>${body}</body></html>`
}

function book({ order = ['main'], items = [], parts = {}, rootfile = 'Book%20Text/book.opf', version = '3.0' } = {}) {
  return zipOf({
    mimetype: 'application/epub+zip',
    'META-INF/container.xml': `<container xmlns="${ocf}" version="1.0"><rootfiles><rootfile full-path="${rootfile}" media-type="application/oebps-package+xml"/></rootfiles></container>`,
    'Book Text/book.opf': `<package xmlns="${opf}" version="${version}"><manifest>` +
      '<item id="main" href="chapter/main.xhtml" media-type="application/xhtml+xml"/>' + items.join('') +
      '</manifest><spine>' + order.map(id => `<itemref idref="${id}"/>`).join('') + '</spine></package>',
    'Book Text/chapter/main.xhtml': chapter('<p>본문</p>'),
    ...parts
  })
}

async function preview(zip, verifyReads = () => {}) {
  const archive = await openPackage(zip)
  const read = vi.spyOn(archive, 'bytes')
  try { return await readEbook(archive) }
  finally {
    archive.close()
    verifyReads(read.mock.calls.map(([part]) => part))
  }
}

function protection(part, algorithm = 'http://www.idpf.org/2008/embedding') {
  return `<encryption xmlns="${ocf}" xmlns:enc="http://www.w3.org/2001/04/xmlenc#">` +
    `<enc:EncryptedData><enc:EncryptionMethod Algorithm="${algorithm}"/><enc:CipherData>` +
    `<enc:CipherReference URI="${part}"/></enc:CipherData></enc:EncryptedData></encryption>`
}

describe('EPUB preview', () => {
  it('follows the spine and renders chapter titles, formatted body, tables and package raster images', async () => {
    const result = await preview(book({
      order: ['intro', 'main'],
      items: [
        '<item id="intro" href="chapter/intro.xhtml" media-type="application/xhtml+xml"/>',
        '<item id="cover" href="art/cover%20one.png" media-type="image/png"/>'
      ],
      parts: {
        'Book Text/chapter/intro.xhtml': '<!DOCTYPE html>' + chapter('<p>이 책의 첫 장.</p>', '머리말'),
        'Book Text/chapter/main.xhtml': chapter('<h2>둘째 장</h2>' +
          '<p>본문 <strong>강조 <em>기울임</em></strong><br/><u>다음 줄</u></p>' +
          '<p>그림 앞<img src="../art/cover%20one.png" alt="표지"/>그림 뒤</p>' +
          '<table><thead><tr><th>이름</th><th>수량</th></tr></thead>' +
          '<tbody><tr><td><p>첫 항목</p><p>보충</p></td><td>7</td></tr></tbody></table>', '중복 제목'),
        'Book Text/art/cover one.png': png
      }
    }), names => expect(names).toEqual(['mimetype', 'Book Text/chapter/intro.xhtml', 'Book Text/chapter/main.xhtml', 'Book Text/art/cover one.png']))
    expect(result).toEqual({ kind: 'document', blocks: [
      { kind: 'paragraph', heading: 1, runs: [{ text: '머리말' }] },
      { kind: 'paragraph', runs: [{ text: '이 책의 첫 장.' }] },
      { kind: 'paragraph', heading: 2, runs: [{ text: '둘째 장' }] },
      { kind: 'paragraph', runs: [
        { text: '본문' }, { text: ' 강조', bold: true }, { text: ' 기울임', bold: true, italic: true },
        { text: '\n' }, { text: '다음 줄', underline: true }
      ] },
      { kind: 'paragraph', runs: [{ text: '그림 앞' }] },
      { kind: 'image', mime: 'image/png', bytes: Uint8Array.from(png), alt: '표지' },
      { kind: 'paragraph', runs: [{ text: '그림 뒤' }] },
      { kind: 'table', rows: [['이름', '수량'], ['첫 항목\n보충', '7']] }
    ] })
  })

  it('reads EPUB 2 named entities and a packaged raster cover inside SVG', async () => {
    const doctype = '<?xml version="1.0"?>\n<!-- legacy -->\n<!DOCTYPE html PUBLIC "-//W3C//DTD XHTML 1.1//EN" "http://www.w3.org/TR/xhtml11/DTD/xhtml11.dtd">'
    const result = await preview(book({
      version: '2.0',
      items: ['<item id="cover" href="cover.png" media-type="image/png"/>'],
      parts: {
        'Book Text/cover.png': png,
        'Book Text/chapter/main.xhtml': doctype + chapter('<p>제목&nbsp;&mdash; 부제</p>' +
          '<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink">' +
          '<image xlink:href="../cover.png"/></svg>')
      }
    }))
    expect(result.blocks).toEqual([
      { kind: 'paragraph', runs: [{ text: '제목\u00a0— 부제' }] },
      { kind: 'image', mime: 'image/png', bytes: Uint8Array.from(png) }
    ])
  })

  it('does not read active content, external locations, undeclared images or unsupported image types', async () => {
    const result = await preview(book({
      items: ['<item id="vector" href="active.svg" media-type="image/svg+xml"/>'],
      parts: {
        'Book Text/active.svg': '<svg/>',
        'Book Text/undeclared.png': png,
        'Book Text/chapter/main.xhtml': chapter('<p onclick="not shown">읽을 글</p>' +
          '<script>not shown</script><style>not shown</style><iframe src="https://example.invalid/"/>' +
          '<object data="/Book%20Text/undeclared.png"><p>not shown</p></object><p hidden="hidden">not shown</p>' +
          '<img src="https://example.invalid/cover.png"/><img src="//example.invalid/cover.png"/>' +
          '<img src="../../../undeclared.png"/><img src="../undeclared.png"/><img src="../active.svg"/>')
      }
    }), names => expect(names).toEqual(['mimetype', 'Book Text/chapter/main.xhtml']))
    expect(result).toEqual({ kind: 'document', blocks: [{ kind: 'paragraph', runs: [{ text: '읽을 글' }] }], truncated: true })
  })

  it('rejects DRM before reading any chapters but can show books with unused obfuscated fonts', async () => {
    const protectedBook = book({ parts: {
      'META-INF/encryption.xml': protection('Book%20Text/chapter/main.xhtml', 'http://www.w3.org/2001/04/xmlenc#aes128-cbc')
    } })
    await expect(preview(protectedBook, names => expect(names).toEqual(['mimetype']))).rejects.toThrow('DRM-protected')
    await expect(preview(book({ parts: { 'META-INF/license.lcpl': '{}' } }))).rejects.toThrow('DRM-protected')
    const result = await preview(book({
      items: ['<item id="font" href="font.woff" media-type="font/woff"/>'],
      parts: { 'META-INF/encryption.xml': protection('Book%20Text/font.woff'), 'Book Text/font.woff': 'obfuscated' }
    }), names => expect(names).toEqual(['mimetype', 'Book Text/chapter/main.xhtml']))
    expect(result.blocks).toEqual([{ kind: 'paragraph', runs: [{ text: '본문' }] }])
  })

  it('supports manifest fallbacks while refusing missing and cyclic spine references', async () => {
    const alternative = '<item id="alternative" href="cover.svg" media-type="image/svg+xml" fallback="main"/>'
    await expect(preview(book({ order: ['alternative'], items: [alternative] }))).resolves.toMatchObject({ kind: 'document' })
    await expect(preview(book({ order: ['missing'] }))).rejects.toThrow('Unknown EPUB spine item')
    await expect(preview(book({ order: ['alternative'], items: [alternative.replace('fallback="main"', 'fallback="alternative"')] })))
      .rejects.toThrow('Cyclic EPUB manifest fallback')
  })

  it('rejects an invalid package location and chapter-defined XML entities', async () => {
    await expect(preview(book({ rootfile: '../outside.opf' }))).rejects.toThrow('Invalid EPUB package path')
    await expect(preview(book({ parts: { mimetype: 'application/zip' } }))).rejects.toThrow('Invalid EPUB media type')
    await expect(preview(book({ parts: {
      'Book Text/chapter/main.xhtml': '<!DOCTYPE html [<!ENTITY remote SYSTEM "https://example.invalid/">]>' + chapter('<p>&remote;</p>')
    } }))).rejects.toThrow('XML declarations')
    await expect(preview(book({ parts: { 'Book Text/chapter/main.xhtml': `<html xmlns="${xhtml}"><head/></html>` } })))
      .rejects.toThrow('Missing EPUB chapter body')
  })

  it('enforces ZIP chapter and image limits and truncates by text, block and chapter counts', async () => {
    const oversized = 'a'.repeat(4 * 1024 * 1024 + 1)
    await expect(preview(book({ parts: { 'Book Text/chapter/main.xhtml': oversized } }))).rejects.toThrow('preview limits')
    const image = await preview(book({
      items: ['<item id="large" href="large.png" media-type="image/png"/>'],
      parts: { 'Book Text/large.png': oversized, 'Book Text/chapter/main.xhtml': chapter('<img src="../large.png"/><p>유지되는 본문</p>') }
    }))
    expect(image).toEqual({ kind: 'document', blocks: [{ kind: 'paragraph', runs: [{ text: '유지되는 본문' }] }], truncated: true })
    const prefix = 'a'.repeat(159_999)
    const text = await preview(book({ parts: { 'Book Text/chapter/main.xhtml': chapter(`<p>${prefix}😀</p>`) } }))
    expect(text.truncated).toBe(true)
    expect(text.blocks[0].runs[0].text).toBe(prefix)
    const blocks = await preview(book({ parts: { 'Book Text/chapter/main.xhtml': chapter('<p>문단</p>'.repeat(810)) } }))
    expect(blocks.truncated).toBe(true)
    expect(blocks.blocks).toHaveLength(800)
    const chapters = await preview(book({ order: Array(50).fill('main') }))
    expect(chapters.truncated).toBe(true)
    expect(chapters.blocks).toHaveLength(48)
  })
})
