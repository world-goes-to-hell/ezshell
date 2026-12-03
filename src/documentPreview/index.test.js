import { describe, expect, it } from 'vitest'
import { zipOf } from '../../e2e/support/jdkFixture.js'
import { readOfficePreview } from './index.js'
import { resolvePart, parseXml } from './xml.js'

describe('document preview worker', () => {
  it('reads stored Office parts and returns structured data', async () => {
    const ns = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main'
    const xlsx = zipOf({
      'xl/workbook.xml': `<workbook xmlns="${ns}" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="수치" sheetId="1" r:id="sheet"/></sheets></workbook>`,
      'xl/_rels/workbook.xml.rels': '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="sheet" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet.xml"/></Relationships>',
      'xl/worksheets/sheet.xml': `<worksheet xmlns="${ns}"><sheetData><row r="1"><c r="A1"><v>7</v></c></row></sheetData></worksheet>`
    })
    const preview = await readOfficePreview('xlsx', xlsx)
    expect(preview).toMatchObject({ kind: 'spreadsheet', sheets: [{ name: '수치', rows: [['7']] }] })
  })

  it('rejects malformed documents and stops work when its caller closes', async () => {
    await expect(readOfficePreview('xlsx', Buffer.from('not an archive'))).rejects.toThrow('문서 내용을 읽을 수 없습니다')
    const abort = new AbortController()
    const reading = readOfficePreview('xlsx', zipOf({ 'xl/workbook.xml': '<workbook/>' }), { signal: abort.signal })
    abort.abort(new Error('closed'))
    await expect(reading).rejects.toThrow('closed')
  })

  it('rejects an Office part declared larger than the XML preview budget', async () => {
    const xlsx = zipOf({ 'xl/workbook.xml': Buffer.alloc(8 * 1024 * 1024 + 1, 0x20) })
    await expect(readOfficePreview('xlsx', xlsx)).rejects.toThrow('문서가 커서 미리볼 수 없습니다')
  })

  it('reads EML and EPUB through the same worker used by the file and attachment windows', async () => {
    const eml = Buffer.from('From: sender@example.invalid\r\nTo: receiver@example.invalid\r\nSubject: Test mail\r\n' +
      'Content-Type: text/plain; charset=UTF-8\r\n\r\n메일 본문')
    const message = await readOfficePreview('eml', eml)
    expect(message.kind).toBe('document')
    expect(JSON.stringify(message.blocks)).toContain('메일 본문')

    const epub = zipOf({
      mimetype: 'application/epub+zip',
      'META-INF/container.xml': '<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OPS/book.opf" media-type="application/oebps-package+xml"/></rootfiles></container>',
      'OPS/book.opf': '<package version="3.0" unique-identifier="uid" xmlns="http://www.idpf.org/2007/opf"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="uid">fixture</dc:identifier><dc:title>전자책</dc:title><dc:language>ko</dc:language></metadata><manifest><item id="start" href="chapter.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="start"/></spine></package>',
      'OPS/chapter.xhtml': '<html xmlns="http://www.w3.org/1999/xhtml"><head><title>첫 장</title></head><body><h1>첫 장</h1><p>전자책 본문</p></body></html>'
    })
    const book = await readOfficePreview('epub', epub)
    expect(book.kind).toBe('document')
    expect(JSON.stringify(book.blocks)).toContain('전자책 본문')
  })

  it('resolves internal parts and refuses external or out-of-package parts and XML entities', () => {
    expect(resolvePart('word/document.xml', 'media/image.png')).toBe('word/media/image.png')
    expect(resolvePart('ppt/slides/slide1.xml', '../media/image%20one.png')).toBe('ppt/media/image one.png')
    expect(resolvePart('word/document.xml', '/word/media/image.png')).toBe('word/media/image.png')
    for (const target of ['../../outside', '/../../outside', 'https://other.invalid/image', '/%2fother/image', 'a%00b', 'a%5cb']) {
      expect(resolvePart('word/document.xml', target)).toBeNull()
    }
    expect(() => parseXml('<!DOCTYPE a SYSTEM "file:///external"><a/>')).toThrow()
    expect(() => parseXml('<a><b></a>')).toThrow()
  })
})
