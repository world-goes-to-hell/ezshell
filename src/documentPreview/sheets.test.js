import { describe, expect, it } from 'vitest'
import { readSheets } from './sheets'
import { parseXml } from './xml'

const relationshipNamespace = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64')
const relationships = content => `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${content}</Relationships>`
const relation = (id, type, target, mode = '') =>
  `<Relationship Id="${id}" Type="${relationshipNamespace}/${type}" Target="${target}"${mode ? ` TargetMode="${mode}"` : ''}/>`
const workbook = content => `<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="${relationshipNamespace}"><sheets>${content}</sheets></workbook>`
const worksheet = content => `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${content}</sheetData></worksheet>`
const odsDocument = content => `<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0"
  xmlns:draw="urn:oasis:names:tc:opendocument:xmlns:drawing:1.0" xmlns:svg="urn:oasis:names:tc:opendocument:xmlns:svg-compatible:1.0" xmlns:xlink="http://www.w3.org/1999/xlink">
  <office:body><office:spreadsheet>${content}</office:spreadsheet></office:body>
</office:document-content>`

function archive(parts) {
  return {
    names: Object.keys(parts),
    opened: [],
    imagesRead: [],
    async xml(name) {
      this.opened.push(name)
      return Object.hasOwn(parts, name) ? parseXml(parts[name]) : null
    },
    async bytes(name) {
      this.imagesRead.push(name)
      return Buffer.isBuffer(parts[name]) ? parts[name] : null
    }
  }
}

describe('XLSX preview', () => {
  it('resolves workbook and sheet relationships in workbook order, without reading external parts', async () => {
    const input = archive({
      '_rels/.rels': relationships(relation('book', 'officeDocument', '/custom/book.xml')),
      'custom/book.xml': workbook('<sheet name="수식" r:id="one"/><sheet name="외부" r:id="bad"/><sheet name="링크" r:id="unsafe"/><sheet name="원본" r:id="two"/>'),
      'custom/_rels/book.xml.rels': relationships(
        relation('two', 'worksheet', '../data/detail.xml') +
        relation('unsafe', 'worksheet', '../../outside.xml') +
        relation('bad', 'worksheet', 'https://example.invalid/sheet.xml', 'External') +
        relation('one', 'worksheet', '/data/summary.xml') +
        relation('strings', 'sharedStrings', 'labels%20list.xml')
      ),
      'custom/labels list.xml': '<sst><si><r><t>공</t></r><r><t>유</t></r><rPh><t>읽지 않음</t></rPh></si></sst>',
      'data/summary.xml': worksheet(`<row r="2">
        <c r="B2" t="s"><v>0</v></c>
        <c r="D2"><f>SUM(1,2)</f><v>3</v></c>
        <c r="E2" t="b"><f>2&gt;1</f><v>1</v></c>
        <c r="F2" t="e"><v>#DIV/0!</v></c>
        <c r="G2"><f>WEBSERVICE(&quot;https://example.invalid&quot;)</f></c>
      </row><row><c r="C4" t="inlineStr"><is><t>007</t></is></c><c><v>1796184936308511600</v></c></row>`),
      'data/detail.xml': worksheet('<row><c t="inlineStr"><is><r><t>원본</t></r><r><t> 데이터</t></r></is></c></row>')
    })
    const result = await readSheets('xlsx', input)
    expect(result).toEqual({
      kind: 'spreadsheet',
      sheets: [
        { name: '수식', rows: [[], ['', '공유', '', '3', 'TRUE', '#DIV/0!'], [], ['', '', '007', '1796184936308511600']] },
        { name: '원본', rows: [['원본 데이터']] }
      ],
      truncated: true
    })
    expect(input.opened).toEqual(['_rels/.rels', 'custom/book.xml', 'custom/_rels/book.xml.rels', 'custom/labels list.xml', 'data/summary.xml', 'data/detail.xml'])
  })

  it('reads a named web hyperlink and a literal formula without following references', async () => {
    const file = archive({
      'xl/workbook.xml': workbook('<sheet name="링크" r:id="sheet"/>'),
      'xl/_rels/workbook.xml.rels': relationships(relation('sheet', 'worksheet', 'worksheets/a.xml')),
      'xl/worksheets/a.xml': `<worksheet xmlns:r="${relationshipNamespace}"><sheetData><row>
        <c r="A1" t="inlineStr"><is><t>안내</t></is></c>
        <c r="B1" t="str"><f>HYPERLINK("https://example.invalid/reference","자료")</f><v>자료</v></c>
        <c r="C1" t="str"><f>HYPERLINK(A2,"동적")</f><v>동적</v></c>
        </row></sheetData><hyperlinks><hyperlink ref="A1" r:id="site"/>
        <hyperlink ref="D1" r:id="local"/><hyperlink ref="E1" location="A2"/></hyperlinks></worksheet>`,
      'xl/worksheets/_rels/a.xml.rels': relationships(relation('site', 'hyperlink', 'https://example.invalid/docs?q=1&amp;x=2', 'External') +
        relation('local', 'hyperlink', 'file:///sample.exe', 'External'))
    })
    const [sheet] = (await readSheets('xlsx', file)).sheets
    expect(sheet.rows).toEqual([['안내', '자료', '동적']])
    expect(sheet.links).toEqual([
      { row: 0, column: 1, url: 'https://example.invalid/reference' },
      { row: 0, column: 0, url: 'https://example.invalid/docs?q=1&x=2' }
    ])
    expect(file.opened.every(name => !name.includes('://'))).toBe(true)
  })

  it('bounds preview coordinates and cell text even when dimensions claim millions of rows', async () => {
    const prefix = '긴'.repeat(32_766)
    const fullValue = '첫째 줄\n' + '내용'.repeat(2500)
    const result = await readSheets('xlsx', archive({
      'xl/workbook.xml': workbook('<sheet name="큰 시트" r:id="sheet"/>'),
      'xl/_rels/workbook.xml.rels': relationships(relation('sheet', 'worksheet', 'worksheets/a.xml')),
      'xl/worksheets/a.xml': worksheet(`<row r="1"><c r="A1" t="inlineStr"><is><t>${prefix}📌끝</t></is></c>
        <c r="B1" t="inlineStr"><is><t>${fullValue}</t></is></c>
        <c r="XFD1"><v>1</v></c></row><row r="1048576"><c r="A1048576"><v>2</v></c></row>`)
    }))
    const [sheet] = result.sheets
    expect(sheet.truncated).toBe(true)
    expect(sheet.shortenedCells).toEqual([[0, 0]])
    expect(sheet.rows).toEqual([[prefix, fullValue]])
  })

  it('anchors embedded and floating pictures by sheet relationships while refusing external and out-of-preview pictures', async () => {
    const picture = (id, name) => `<pic><nvPicPr><cNvPr descr="${name}"/></nvPicPr><blipFill><blip r:embed="${id}"/></blipFill></pic>`
    const file = archive({
      'xl/workbook.xml': workbook('<sheet name="그림" r:id="sheet"/>'),
      'xl/_rels/workbook.xml.rels': relationships(relation('sheet', 'worksheet', 'worksheets/a.xml') +
        relation('meta', 'sheetMetadata', 'metadata.xml') + relation('data', 'rdRichValue', 'rich/data.xml') +
        relation('struct', 'rdRichValueStructure', 'rich/struct.xml') + relation('rels', 'richValueRel', 'rich/images.xml')),
      'xl/worksheets/a.xml': `<worksheet xmlns:r="${relationshipNamespace}"><sheetData>
        <row><c r="A1"><v>7</v></c></row><row r="2"><c r="C2" vm="1" t="e"><v>#VALUE!</v></c>
        <c r="D2" vm="2" t="e"><v>#VALUE!</v></c></row></sheetData><drawing r:id="art"/></worksheet>`,
      'xl/worksheets/_rels/a.xml.rels': relationships(relation('art', 'drawing', '../drawings/art.xml')),
      'xl/drawings/art.xml': `<wsDr xmlns:r="${relationshipNamespace}">
        <twoCellAnchor><from><row>4</row><col>1</col></from>${picture('inside', '셀 위')}</twoCellAnchor>
        <absoluteAnchor><pos x="609600" y="190500"/>${picture('inside', '절대 좌표')}</absoluteAnchor>
        <oneCellAnchor><from><row>1000</row><col>0</col></from>${picture('offscreen', '범위 밖')}</oneCellAnchor>
        <oneCellAnchor><from><row>0</row><col>0</col></from>${picture('external', '외부 주소')}</oneCellAnchor>
      </wsDr>`,
      'xl/drawings/_rels/art.xml.rels': relationships(relation('inside', 'image', '../media/image.png') +
        relation('offscreen', 'image', '../media/oversized.png') + relation('external', 'image', '../media/secret.png', 'External')),
      'xl/metadata.xml': '<metadata><metadataTypes><metadataType name="XLDAPR"/><metadataType name="XLRICHVALUE"/></metadataTypes>' +
        '<futureMetadata name="XLRICHVALUE"><bk><extLst><ext><rvb i="0"/></ext></extLst></bk></futureMetadata>' +
        '<valueMetadata><bk><rc t="2" v="0"/></bk><bk><rc t="1" v="0"/></bk></valueMetadata></metadata>',
      'xl/rich/data.xml': '<rvData><rv s="0"><v>셀 안</v><v>0</v></rv></rvData>',
      'xl/rich/struct.xml': '<rvStructures><s t="_localImage"><k n="Text"/><k n="_rvRel:LocalImageIdentifier"/></s></rvStructures>',
      'xl/rich/images.xml': `<richValueRels xmlns:r="${relationshipNamespace}"><rel r:id="picture"/></richValueRels>`,
      'xl/rich/_rels/images.xml.rels': relationships(relation('picture', 'image', '../media/image.png')),
      'xl/media/image.png': png
    })
    const [sheet] = (await readSheets('xlsx', file)).sheets
    expect(sheet.rows).toEqual([['7'], ['', '', '', '#VALUE!']])
    expect(sheet.images.map(({ row, column, mime, alt }) => [row, column, mime, alt])).toEqual([
      [1, 2, 'image/png', '셀 안'], [4, 1, 'image/png', '셀 위'], [1, 1, 'image/png', '절대 좌표']
    ])
    expect(sheet.truncated).toBe(true)
    expect(file.imagesRead).toEqual(['xl/media/image.png'])
  })
})

describe('ODS preview', () => {
  it('keeps web links in repeated cells with their display text', async () => {
    const file = archive({ 'content.xml': odsDocument(`<table:table table:name="문서"><table:table-row>
      <table:table-cell table:number-columns-repeated="2"><text:p><text:a xlink:href="https://example.invalid/ods">도움말</text:a></text:p></table:table-cell>
      </table:table-row></table:table>`) })
    const [sheet] = (await readSheets('ods', file)).sheets
    expect(sheet.rows).toEqual([['도움말', '도움말']])
    expect(sheet.links).toEqual([0, 1].map(column => ({ row: 0, column, url: 'https://example.invalid/ods' })))
  })

  it('keeps package pictures in repeated cells and on sheets that only contain images', async () => {
    const file = archive({
      'content.xml': odsDocument(`<table:table table:name="그림 표"><table:table-row>
        <table:table-cell table:number-columns-repeated="2"/>
        <table:table-cell table:number-columns-repeated="2"><draw:frame><draw:image xlink:href="Pictures/image.png"/><svg:desc>사진</svg:desc></draw:frame></table:table-cell>
        <table:table-cell><draw:frame><draw:image xlink:href="https://example.invalid/tracker.png"/></draw:frame></table:table-cell>
        </table:table-row></table:table><table:table table:name="그림만"><table:shapes>
          <draw:frame svg:x="64px" svg:y="40px"><draw:image xlink:href="./Pictures/image.png"/></draw:frame>
        </table:shapes></table:table>`),
      'Pictures/image.png': png
    })
    const [table, pictures] = (await readSheets('ods', file)).sheets
    expect(table.images.map(({ row, column, alt }) => [row, column, alt])).toEqual([[0, 2, '사진'], [0, 3, '사진']])
    expect(pictures).toMatchObject({ rows: [], images: [{ row: 2, column: 1, mime: 'image/png' }] })
    expect(file.imagesRead).toEqual(['Pictures/image.png'])
  })
  it('keeps repeated cells and rows, covers merged cells, and uses stored values without evaluating formulas', async () => {
    const result = await readSheets('ods', archive({
      'content.xml': odsDocument(`<table:table table:name="목록">
        <table:table-header-rows><table:table-row>
          <table:table-cell><text:p>코드</text:p></table:table-cell>
          <table:covered-table-cell/>
          <table:table-cell><text:p>설명<text:s text:c="2"/><text:span>열</text:span><text:line-break/>둘째 줄</text:p></table:table-cell>
        </table:table-row></table:table-header-rows>
        <table:table-row-group><table:table-row table:number-rows-repeated="2">
          <table:table-cell office:value-type="string" office:string-value="001" table:number-columns-repeated="2"/>
          <table:table-cell table:formula="of:=1+2" office:value-type="float" office:value="3"/>
          <table:table-cell office:value-type="date" office:date-value="2026-01-01"/>
        </table:table-row></table:table-row-group>
        <table:table-row table:number-rows-repeated="1048000"><table:table-cell table:number-columns-repeated="16384"/></table:table-row>
      </table:table><table:table table:name="빈 시트"><table:table-row><table:table-cell/></table:table-row></table:table>`)
    }))
    expect(result).toEqual({
      kind: 'spreadsheet',
      sheets: [
        { name: '목록', rows: [['코드', '', '설명  열\n둘째 줄'], ['001', '001', '3', '2026-01-01'], ['001', '001', '3', '2026-01-01']] },
        { name: '빈 시트', rows: [] }
      ]
    })
  })

  it('does not expand oversized repeated data beyond sheet and workbook bounds', async () => {
    const sheet = `<table:table><table:table-row table:number-rows-repeated="99999999999999999999999">
      <table:table-cell table:number-columns-repeated="99999999999999999999999" office:value="1"/>
    </table:table-row></table:table>`
    const input = archive({ 'content.xml': odsDocument(sheet.repeat(35)) })
    const result = await readSheets('ods', input)
    expect(result.truncated).toBe(true)
    expect(result.sheets).toHaveLength(32)
    expect(result.sheets[0]).toMatchObject({ name: '시트 1', truncated: true })
    expect(result.sheets[0].rows).toHaveLength(1000)
    expect(result.sheets[0].rows[0]).toHaveLength(64)
    expect(result.sheets.flatMap(sheet => sheet.rows).reduce((cells, row) => cells + row.length, 0)).toBe(160_000)
  })
})
