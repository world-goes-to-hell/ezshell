import { describe, expect, it } from 'vitest'
import { deflateRawSync } from 'node:zlib'
import cfb from 'cfb'
import { readWord } from './word'
import { parseXml } from './xml'

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jcNwAAAAASUVORK5CYII=', 'base64')
const relations = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
const word = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main'
const hancom = 'http://www.hancom.co.kr/hwpml/2011'

function archive(parts) {
  return {
    names: Object.keys(parts),
    opened: [],
    async xml(name) { return Object.hasOwn(parts, name) ? parseXml(parts[name]) : null },
    async bytes(name) {
      this.opened.push(name)
      return parts[name] ?? null
    }
  }
}

describe('word document previews', () => {
  it('reads DOCX through package relationships with formatting, tables and local images', async () => {
    const zip = archive({
      '_rels/.rels': '<Relationships><Relationship Type="' + relations + '/officeDocument" Target="custom/body.xml"/></Relationships>',
      'custom/body.xml': '<w:document xmlns:w="' + word + '" xmlns:r="' + relations + '" xmlns:a="urn:test:drawing"><w:body>' +
        '<w:p><w:pPr><w:pStyle w:val="LocalTitle"/></w:pPr><w:r><w:t>안내</w:t></w:r></w:p>' +
        '<w:p><w:ins><w:r><w:rPr><w:b/><w:i/><w:u w:val="single"/></w:rPr><w:t>본문</w:t><w:tab/><w:t>002</w:t></w:r></w:ins>' +
        '<w:del><w:r><w:t>삭제된 원문</w:t></w:r></w:del></w:p>' +
        '<w:tbl><w:tr><w:tc><w:p><w:r><w:t>첫 셀</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>끝 셀</w:t>' +
        '<w:drawing><a:blip r:embed="internal"/></w:drawing></w:r></w:p></w:tc></w:tr></w:tbl>' +
        '<w:p><w:r><w:drawing><a:blip r:embed="internal"/><a:blip r:embed="external"/><a:blip r:embed="traversal"/></w:drawing></w:r></w:p>' +
        '</w:body></w:document>',
      'custom/_rels/body.xml.rels': '<Relationships><Relationship Id="style" Type="' + relations + '/styles" Target="format.xml"/>' +
        '<Relationship Id="internal" Type="' + relations + '/image" Target="../media/thumbnail.png"/>' +
        '<Relationship Id="external" Type="' + relations + '/image" Target="https://example.invalid/img.png" TargetMode="External"/>' +
        '<Relationship Id="traversal" Type="' + relations + '/image" Target="../../secret.png"/></Relationships>',
      'custom/format.xml': '<w:styles xmlns:w="' + word + '"><w:style w:styleId="LocalTitle"><w:name w:val="Heading 2"/></w:style></w:styles>',
      'media/thumbnail.png': png
    })
    const preview = await readWord('docx', zip)
    expect(preview).toEqual({
      kind: 'document',
      blocks: [
        { kind: 'paragraph', heading: 2, runs: [{ text: '안내' }] },
        { kind: 'paragraph', runs: ['본문', '\t', '002'].map(text => ({ text, bold: true, italic: true, underline: true })) },
        { kind: 'table', rows: [['첫 셀', '끝 셀']], images: [{ row: 0, column: 1, mime: 'image/png', bytes: Uint8Array.from(png) }] },
        { kind: 'image', mime: 'image/png', bytes: Uint8Array.from(png) }
      ]
    })
    expect(zip.opened).toEqual(['media/thumbnail.png', 'media/thumbnail.png'])
  })

  it('reads HWPX spine order and preserves inline objects between text blocks', async () => {
    const section = inner => '<hs:sec xmlns:hs="' + hancom + '/section" xmlns:hp="' + hancom + '/paragraph" xmlns:hc="' + hancom + '/core">' + inner + '</hs:sec>'
    const zip = archive({
      'Contents/content.hpf': '<p:package xmlns:p="http://www.idpf.org/2007/opf/"><p:manifest>' +
        '<p:item id="one" href="Contents/section0.xml"/><p:item id="two" href="section1.xml"/><p:item id="image1" href="BinData/image1.png"/>' +
        '</p:manifest><p:spine><p:itemref idref="two"/><p:itemref idref="one"/></p:spine></p:package>',
      'Contents/header.xml': '<hh:head xmlns:hh="' + hancom + '/head"><hh:refList><hh:charPr id="4"><hh:bold/><hh:italic/></hh:charPr></hh:refList></hh:head>',
      'Contents/section0.xml': section('<hp:p><hp:run><hp:t>마지막</hp:t></hp:run></hp:p>'),
      'Contents/section1.xml': section('<hp:p><hp:run charPrIDRef="4"><hp:t>앞<hp:lineBreak/></hp:t></hp:run></hp:p>' +
        '<hp:p><hp:run><hp:t>표 앞</hp:t><hp:tbl><hp:tr><hp:tc><hp:subList><hp:p><hp:run><hp:t>0100</hp:t>' +
        '<hp:pic><hc:img binaryItemIDRef="image1"/></hp:pic></hp:run></hp:p></hp:subList></hp:tc></hp:tr></hp:tbl>' +
        '<hp:pic><hc:img binaryItemIDRef="image1"/><hp:shapeComment>사진</hp:shapeComment></hp:pic><hp:t>사진 뒤</hp:t></hp:run></hp:p>'),
      'BinData/image1.png': png
    })
    const preview = await readWord('hwpx', zip)
    expect(preview.blocks).toEqual([
      { kind: 'paragraph', runs: [{ text: '앞\n', bold: true, italic: true }] },
      { kind: 'paragraph', runs: [{ text: '표 앞' }] },
      { kind: 'table', rows: [['0100']], images: [{ row: 0, column: 0, mime: 'image/png', bytes: Uint8Array.from(png) }] },
      { kind: 'image', alt: '사진', mime: 'image/png', bytes: Uint8Array.from(png) },
      { kind: 'paragraph', runs: [{ text: '사진 뒤' }] },
      { kind: 'paragraph', runs: [{ text: '마지막' }] }
    ])
  })

  it('clips ODT repeated table dimensions and keeps heading and explicit whitespace', async () => {
    const zip = archive({
      'content.xml': '<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0">' +
        '<office:body><office:text><text:h text:outline-level="3">문서</text:h><text:p>두<text:s text:c="2"/>칸</text:p>' +
        '<table:table><table:table-row table:number-rows-repeated="500"><table:table-cell table:number-columns-repeated="80"><text:p>001</text:p></table:table-cell></table:table-row></table:table>' +
        '</office:text></office:body></office:document-content>'
    })
    const result = await readWord('odt', zip)
    expect(result.truncated).toBe(true)
    expect(result.blocks[0]).toEqual({ kind: 'paragraph', heading: 3, runs: [{ text: '문서' }] })
    expect(result.blocks[1].runs.map(run => run.text).join('')).toBe('두  칸')
    expect(result.blocks[2].rows).toHaveLength(100)
    expect(result.blocks[2].rows[0]).toEqual(Array(32).fill('001'))
  })

  it('keeps ODT pictures in the document body and in the row and column of their table cell', async () => {
    const frame = '<draw:frame><draw:image xlink:href="Pictures/photo.png"/><svg:desc>사진</svg:desc></draw:frame>'
    const zip = archive({
      'content.xml': `<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0"
        xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0"
        xmlns:draw="urn:oasis:names:tc:opendocument:xmlns:drawing:1.0" xmlns:xlink="http://www.w3.org/1999/xlink" xmlns:svg="urn:oasis:names:tc:opendocument:xmlns:svg-compatible:1.0">
        <office:body><office:text><text:p>${frame}</text:p><table:table><table:table-row>
          <table:table-cell><text:p>글</text:p></table:table-cell><table:table-cell><text:p>${frame}</text:p></table:table-cell>
        </table:table-row></table:table></office:text></office:body></office:document-content>`,
      'Pictures/photo.png': png
    })
    const result = await readWord('odt', zip)
    expect(result.blocks).toEqual([
      { kind: 'image', mime: 'image/png', bytes: Uint8Array.from(png), alt: '사진' },
      { kind: 'table', rows: [['글', '']], images: [{ row: 0, column: 1, mime: 'image/png', bytes: Uint8Array.from(png), alt: '사진' }] }
    ])
  })

  it('reads HWP5 CFB sections in numeric order, strips controls, and resolves included pictures', async () => {
    const data = cfb.utils.cfb_new()
    const header = Buffer.alloc(256)
    header.write('HWP Document File')
    header[35] = 5
    header.writeUInt32LE(1, 36)
    cfb.utils.cfb_add(data, 'FileHeader', header)
    const control = Buffer.alloc(16)
    control.writeUInt16LE(2, 0)
    control.write('dces', 2)
    control.writeUInt16LE(2, 14)
    const record = (tag, level, payload) => {
      const prefix = Buffer.alloc(4)
      prefix.writeUInt32LE((payload.length << 20) | (level << 10) | tag)
      return Buffer.concat([prefix, payload])
    }
    const paragraph = payload => Buffer.concat([record(66, 0, Buffer.alloc(22)), record(67, 1, payload)])
    const picture = Buffer.alloc(73)
    picture.writeUInt16LE(2, 71)
    const table = Buffer.alloc(8)
    table.writeUInt16LE(1, 4)
    table.writeUInt16LE(1, 6)
    const chapter = text => deflateRawSync(paragraph(Buffer.from(text + '\r', 'utf16le')))
    cfb.utils.cfb_add(data, 'BodyText/Section10', chapter('맨 뒤'))
    cfb.utils.cfb_add(data, 'BodyText/Section2', chapter('다음 구역'))
    cfb.utils.cfb_add(data, 'BodyText/Section0', deflateRawSync(Buffer.concat([
      paragraph(Buffer.concat([control, Buffer.from('첫 구역\r', 'utf16le')])),
      record(85, 3, picture),
      record(71, 1, Buffer.from(' lbt')), record(77, 2, table), record(72, 2, Buffer.alloc(32)), record(85, 5, picture)
    ])))
    cfb.utils.cfb_add(data, 'DocInfo', deflateRawSync(Buffer.concat([
      record(18, 0, Buffer.alloc(6)), // Linked picture
      record(18, 0, Buffer.from([0x21, 0, 0x0a, 0, 3, 0, 0x70, 0, 0x6e, 0, 0x67, 0])) // Embedded, locally uncompressed
    ])))
    cfb.utils.cfb_add(data, 'BinData/BIN000A.png', png)
    const bytes = cfb.write(data, { type: 'buffer' })
    expect((await readWord('hwp', null, bytes)).blocks).toEqual([
      { kind: 'paragraph', runs: [{ text: '첫 구역' }] },
      { kind: 'image', mime: 'image/png', bytes: Uint8Array.from(png) },
      { kind: 'table', rows: [['']], images: [{ row: 0, column: 0, mime: 'image/png', bytes: Uint8Array.from(png) }] },
      { kind: 'paragraph', runs: [{ text: '다음 구역' }] },
      { kind: 'paragraph', runs: [{ text: '맨 뒤' }] }
    ])
  })

  it('keeps RTF Unicode and formatting without displaying object or instruction groups', async () => {
    const source = '{\\rtf1\\ansi\\ansicpg949\\uc1{\\fonttbl{\\f0 Font Name;}}' +
      "\\u54620?\\'b1\\'db " +
      '{\\b 공지}\\line\\tab{\\field{\\*\\fldinst HYPERLINK hidden}{\\fldrslt 링크}}' +
      '{\\object\\objdata not visible}\\par 다음 줄}'
    const encoded = source.replace(/[^\x00-\x7f]/g, char => '\\u' + char.charCodeAt(0) + '?')
    const result = await readWord('rtf', null, Buffer.from(encoded, 'latin1'))
    expect(result.blocks).toEqual([
      { kind: 'paragraph', runs: [{ text: '한글 ' }, { text: '공지', bold: true }, { text: '\n\t링크' }] },
      { kind: 'paragraph', runs: [{ text: '다음 줄' }] }
    ])
    await expect(readWord('rtf', null, Buffer.from('{\\rtf1 cut'))).rejects.toThrow('Incomplete RTF group')
  })
})
