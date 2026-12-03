const { zipOf } = require('./jdkFixture')

const wordNamespace = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main'
const sheetNamespace = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main'
const relNamespace = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
const packageRelNamespace = 'http://schemas.openxmlformats.org/package/2006/relationships'
const contentTypesNamespace = 'http://schemas.openxmlformats.org/package/2006/content-types'

const wordDocument = () => zipOf({
  '[Content_Types].xml': `<Types xmlns="${contentTypesNamespace}"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`,
  '_rels/.rels': `<Relationships xmlns="${packageRelNamespace}"><Relationship Id="doc" Type="${relNamespace}/officeDocument" Target="word/document.xml"/></Relationships>`,
  'word/document.xml': `<w:document xmlns:w="${wordNamespace}"><w:body>
    <w:p><w:r><w:rPr><w:b/></w:rPr><w:t>로컬 문서 미리보기</w:t></w:r></w:p>
    <w:tbl><w:tr><w:tc><w:p><w:r><w:t>검증용 표</w:t></w:r></w:p></w:tc></w:tr></w:tbl>
  </w:body></w:document>`
})

const workbook = () => zipOf({
  '[Content_Types].xml': `<Types xmlns="${contentTypesNamespace}"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>`,
  '_rels/.rels': `<Relationships xmlns="${packageRelNamespace}"><Relationship Id="book" Type="${relNamespace}/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
  'xl/workbook.xml': `<workbook xmlns="${sheetNamespace}" xmlns:r="${relNamespace}"><sheets><sheet name="검증 시트" sheetId="1" r:id="sheet1"/></sheets></workbook>`,
  'xl/_rels/workbook.xml.rels': `<Relationships xmlns="${packageRelNamespace}"><Relationship Id="sheet1" Type="${relNamespace}/worksheet" Target="worksheets/sheet1.xml"/></Relationships>`,
  'xl/worksheets/sheet1.xml': `<worksheet xmlns="${sheetNamespace}"><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>받은 통합 문서</t></is></c><c r="B1"><v>42</v></c></row></sheetData></worksheet>`
})

module.exports = { wordDocument, workbook }
