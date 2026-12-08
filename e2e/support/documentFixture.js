const fs = require('node:fs')
const path = require('node:path')
const { zipOf } = require('./jdkFixture')

const wordNamespace = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main'
const sheetNamespace = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main'
const relNamespace = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
const packageRelNamespace = 'http://schemas.openxmlformats.org/package/2006/relationships'
const contentTypesNamespace = 'http://schemas.openxmlformats.org/package/2006/content-types'
const drawingNamespace = 'http://schemas.openxmlformats.org/drawingml/2006/main'
const sheetDrawingNamespace = 'http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing'
const presentationNamespace = 'http://schemas.openxmlformats.org/presentationml/2006/main'
const picture = () => fs.readFileSync(path.join(__dirname, '../../assets/icon.png'))
const relationships = (...items) => `<Relationships xmlns="${packageRelNamespace}">${items.map(([id, type, target, mode]) =>
  `<Relationship Id="${id}" Type="${type.includes('/') ? type : `${relNamespace}/${type}`}" Target="${target}"${mode ? ` TargetMode="${mode}"` : ''}/>`).join('')}</Relationships>`

const wordDocument = () => zipOf({
  '[Content_Types].xml': `<Types xmlns="${contentTypesNamespace}"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="png" ContentType="image/png"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`,
  '_rels/.rels': `<Relationships xmlns="${packageRelNamespace}"><Relationship Id="doc" Type="${relNamespace}/officeDocument" Target="word/document.xml"/></Relationships>`,
  'word/_rels/document.xml.rels': relationships(['image', 'image', 'media/picture.png']),
  'word/media/picture.png': picture(),
  'word/document.xml': `<w:document xmlns:w="${wordNamespace}" xmlns:r="${relNamespace}" xmlns:a="${drawingNamespace}" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"><w:body>
    <w:p><w:r><w:rPr><w:b/></w:rPr><w:t>로컬 문서 미리보기</w:t></w:r></w:p>
    <w:tbl><w:tr><w:tc><w:p><w:r><w:t>검증용 표</w:t></w:r><w:r><w:drawing><wp:inline><wp:docPr id="1" name="Picture" descr="문서 표의 이미지"/><a:graphic><a:graphicData><a:blip r:embed="image"/></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p></w:tc></w:tr></w:tbl>
  </w:body></w:document>`
})

const workbookCellText = '검토 순서와 판단 기준입니다.\n  첫 줄의 공백도 그대로 유지합니다.\n\n' +
  '세부 항목을 원본 시트와 대조해 검토합니다. '.repeat(180) + '마지막 값 <확인>'
const previewWebAddress = 'https://example.invalid/preview-guide'

const workbook = ({ extraRows = 0 } = {}) => zipOf({
  '[Content_Types].xml': `<Types xmlns="${contentTypesNamespace}"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="png" ContentType="image/png"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>`,
  '_rels/.rels': relationships(['book', 'officeDocument', 'xl/workbook.xml']),
  'xl/workbook.xml': `<workbook xmlns="${sheetNamespace}" xmlns:r="${relNamespace}"><sheets><sheet name="검증 시트" sheetId="1" r:id="sheet1"/><sheet name="사진 시트" sheetId="2" r:id="sheet2"/></sheets></workbook>`,
  'xl/_rels/workbook.xml.rels': relationships(['sheet1', 'worksheet', 'worksheets/sheet1.xml'],
    ['sheet2', 'worksheet', 'worksheets/sheet2.xml'], ['meta', 'sheetMetadata', 'metadata.xml'],
    ['value', 'http://schemas.microsoft.com/office/2017/06/relationships/rdRichValue', 'rich/value.xml'],
    ['keys', 'http://schemas.microsoft.com/office/2017/06/relationships/rdRichValueStructure', 'rich/structure.xml'],
    ['pictures', 'http://schemas.microsoft.com/office/2022/10/relationships/richValueRel', 'rich/images.xml']),
  'xl/worksheets/sheet1.xml': `<worksheet xmlns="${sheetNamespace}" xmlns:r="${relNamespace}"><sheetData>
    <row r="1"><c r="A1" t="inlineStr"><is><t>받은 통합 문서</t></is></c><c r="B1"><v>42</v></c></row>
    <row r="2"><c r="A2" t="inlineStr"><is><t>${previewWebAddress}</t></is></c><c r="C2" t="inlineStr"><is><t>이용 안내</t></is></c>
      <c r="D2" t="inlineStr"><is><t xml:space="preserve">${workbookCellText.replaceAll('<', '&lt;').replaceAll('>', '&gt;')}</t></is></c></row>
    <row r="3"><c r="A3" t="inlineStr"><is><t>file:///sample.exe</t></is></c><c r="C3" t="e" vm="1"><v>#VALUE!</v></c></row>
    ${Array.from({ length: extraRows }, (_, index) => `<row r="${index + 4}"><c r="A${index + 4}"><v>${index + 4}</v></c></row>`).join('')}
    </sheetData><hyperlinks><hyperlink ref="C2" r:id="web"/></hyperlinks><drawing r:id="drawing"/></worksheet>`,
  'xl/worksheets/sheet2.xml': `<worksheet xmlns="${sheetNamespace}" xmlns:r="${relNamespace}"><sheetData/><drawing r:id="drawing"/></worksheet>`,
  'xl/worksheets/_rels/sheet1.xml.rels': relationships(['drawing', 'drawing', '../drawings/pictures.xml'], ['web', 'hyperlink', previewWebAddress, 'External']),
  'xl/worksheets/_rels/sheet2.xml.rels': relationships(['drawing', 'drawing', '../drawings/pictures.xml']),
  'xl/drawings/pictures.xml': `<xdr:wsDr xmlns:xdr="${sheetDrawingNamespace}" xmlns:a="${drawingNamespace}" xmlns:r="${relNamespace}">
    <xdr:oneCellAnchor><xdr:from><xdr:col>1</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>1</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:from><xdr:ext cx="952500" cy="952500"/>
    <xdr:pic><xdr:nvPicPr><xdr:cNvPr id="1" name="Picture" descr="셀 위에 삽입한 이미지"/></xdr:nvPicPr><xdr:blipFill><a:blip r:embed="photo"/></xdr:blipFill></xdr:pic><xdr:clientData/></xdr:oneCellAnchor></xdr:wsDr>`,
  'xl/drawings/_rels/pictures.xml.rels': relationships(['photo', 'image', '../media/picture.png']),
  'xl/metadata.xml': '<metadata><metadataTypes><metadataType name="XLRICHVALUE"/></metadataTypes><futureMetadata name="XLRICHVALUE"><bk><extLst><ext><rvb i="0"/></ext></extLst></bk></futureMetadata><valueMetadata><bk><rc t="1" v="0"/></bk></valueMetadata></metadata>',
  'xl/rich/value.xml': '<rvData><rv s="0"><v>0</v><v>셀 안에 삽입한 이미지</v></rv></rvData>',
  'xl/rich/structure.xml': '<rvStructures><s t="_localImage"><k n="_rvRel:LocalImageIdentifier"/><k n="Text"/></s></rvStructures>',
  'xl/rich/images.xml': `<richValueRels xmlns:r="${relNamespace}"><rel r:id="photo"/></richValueRels>`,
  'xl/rich/_rels/images.xml.rels': relationships(['photo', 'image', '../media/picture.png']),
  'xl/media/picture.png': picture()
})

const presentation = () => zipOf({
  '_rels/.rels': relationships(['deck', 'officeDocument', 'ppt/presentation.xml']),
  'ppt/presentation.xml': `<p:presentation xmlns:p="${presentationNamespace}" xmlns:r="${relNamespace}"><p:sldIdLst><p:sldId id="256" r:id="slide"/></p:sldIdLst><p:sldSz cx="9144000" cy="5143500"/></p:presentation>`,
  'ppt/_rels/presentation.xml.rels': relationships(['slide', 'slide', 'slides/slide1.xml']),
  'ppt/slides/slide1.xml': `<p:sld xmlns:p="${presentationNamespace}" xmlns:a="${drawingNamespace}" xmlns:r="${relNamespace}"><p:cSld name="그림 슬라이드"><p:spTree>
    <p:pic><p:nvPicPr><p:cNvPr descr="슬라이드 이미지"/></p:nvPicPr><p:blipFill><a:blip r:embed="image"/></p:blipFill>
    <p:spPr><a:xfrm><a:off x="1800000" y="900000"/><a:ext cx="3100000" cy="3100000"/></a:xfrm></p:spPr></p:pic></p:spTree></p:cSld></p:sld>`,
  'ppt/slides/_rels/slide1.xml.rels': relationships(['image', 'image', '../media/picture.png']),
  'ppt/media/picture.png': picture()
})

module.exports = { wordDocument, workbook, workbookCellText, presentation, previewWebAddress }
