import { describe, expect, it } from 'vitest'
import { readSheets } from './sheets'
import { parseXml } from './xml'

const relationshipNamespace = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
const relationships = content => `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${content}</Relationships>`
const relation = (id, type, target, mode = '') =>
  `<Relationship Id="${id}" Type="${relationshipNamespace}/${type}" Target="${target}"${mode ? ` TargetMode="${mode}"` : ''}/>`
const workbook = content => `<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="${relationshipNamespace}"><sheets>${content}</sheets></workbook>`
const worksheet = content => `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${content}</sheetData></worksheet>`
const odsDocument = content => `<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0">
  <office:body><office:spreadsheet>${content}</office:spreadsheet></office:body>
</office:document-content>`

function archive(parts) {
  return {
    names: Object.keys(parts),
    opened: [],
    async xml(name) {
      this.opened.push(name)
      return Object.hasOwn(parts, name) ? parseXml(parts[name]) : null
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

  it('bounds preview coordinates and cell text even when dimensions claim millions of rows', async () => {
    const value = '긴'.repeat(5000)
    const result = await readSheets('xlsx', archive({
      'xl/workbook.xml': workbook('<sheet name="큰 시트" r:id="sheet"/>'),
      'xl/_rels/workbook.xml.rels': relationships(relation('sheet', 'worksheet', 'worksheets/a.xml')),
      'xl/worksheets/a.xml': worksheet(`<row r="1"><c r="A1" t="inlineStr"><is><t>${value}</t></is></c>
        <c r="XFD1"><v>1</v></c></row><row r="1048576"><c r="A1048576"><v>2</v></c></row>`)
    }))
    const [sheet] = result.sheets
    expect(sheet.truncated).toBe(true)
    expect(sheet.rows).toHaveLength(1)
    expect(sheet.rows[0]).toHaveLength(1)
    expect(sheet.rows[0][0]).toBe(value.slice(0, 4096))
  })
})

describe('ODS preview', () => {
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
