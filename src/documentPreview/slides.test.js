import { describe, expect, it, vi } from 'vitest'
import { readSlides } from './slides'
import { parseXml } from './xml'

const PPT = 'http://schemas.openxmlformats.org/presentationml/2006/main'
const DRAWING = 'http://schemas.openxmlformats.org/drawingml/2006/main'
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
const PACKAGE = 'http://schemas.openxmlformats.org/package/2006/relationships'
const ODF = 'urn:oasis:names:tc:opendocument:xmlns:'
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAACklEQVR4nGMAAQAABQABDQottAAAAABJRU5ErkJggg==', 'base64')

function archive(files) {
  return {
    xml: async name => typeof files[name] === 'string' ? parseXml(files[name]) : null,
    bytes: vi.fn(async name => Buffer.isBuffer(files[name]) ? files[name] : null),
    names: Object.keys(files)
  }
}

const ppt = (tag, content) => `<p:${tag} xmlns:p="${PPT}" xmlns:a="${DRAWING}" xmlns:r="${R}">${content}</p:${tag}>`
const rel = (id, type, target, mode = '') => `<Relationship Id="${id}" Type="${R}/${type}" Target="${target}" ${mode ? `TargetMode="${mode}"` : ''}/>`
const rels = (...relationships) => `<Relationships xmlns="${PACKAGE}">${relationships.join('')}</Relationships>`
const box = (x, y, width, height) => `<a:xfrm><a:off x="${x}" y="${y}"/><a:ext cx="${width}" cy="${height}"/></a:xfrm>`
const pic = id => `<p:pic><p:nvPicPr><p:cNvPr descr="썸네일"/></p:nvPicPr><p:blipFill><a:blip r:embed="${id}"/></p:blipFill>
  <p:spPr>${box(1, 2, 3, 4)}</p:spPr></p:pic>`

function odf(tag, content) {
  return `<office:${tag} xmlns:office="${ODF}office:1.0" xmlns:draw="${ODF}drawing:1.0"
    xmlns:presentation="${ODF}presentation:1.0" xmlns:style="${ODF}style:1.0" xmlns:text="${ODF}text:1.0"
    xmlns:svg="${ODF}svg-compatible:1.0" xmlns:fo="${ODF}xsl-fo-compatible:1.0" xmlns:xlink="http://www.w3.org/1999/xlink">
    ${content}</office:${tag}>`
}

describe('presentation previews', () => {
  it('follows the PPTX presentation order and uses the layout for title placeholders', async () => {
    const placeholder = '<p:nvSpPr><p:nvPr><p:ph type="title" idx="1"/></p:nvPr></p:nvSpPr>'
    const file = archive({
      'ppt/presentation.xml': ppt('presentation', `
        <p:sldIdLst><p:sldId id="257" r:id="second"/><p:sldId id="256" r:id="first"/></p:sldIdLst>
        <p:sldSz cx="9144000" cy="5143500"/>`),
      'ppt/_rels/presentation.xml.rels': rels(
        rel('first', 'slide', 'slides/slide1.xml'), rel('second', 'slide', 'slides/slide2.xml')
      ),
      'ppt/slides/slide1.xml': ppt('sld', '<p:cSld name="다음 슬라이드"><p:spTree/></p:cSld>'),
      'ppt/slides/slide2.xml': ppt('sld', `<p:cSld><p:bg><p:bgPr><a:solidFill><a:srgbClr val="101020"/></a:solidFill></p:bgPr></p:bg>
        <p:spTree><p:sp>${placeholder}<p:txBody><a:p><a:r><a:rPr sz="3200"/><a:t>표지</a:t></a:r></a:p></p:txBody></p:sp>
        <p:sp><p:spPr>${box(10, 20, 30, 40)}<a:prstGeom prst="ellipse"/><a:solidFill><a:srgbClr val="336699"/></a:solidFill></p:spPr></p:sp>
        ${pic('embedded')}${pic('external')}${pic('escape')}${pic('vector')}</p:spTree></p:cSld>`),
      'ppt/slides/_rels/slide2.xml.rels': rels(
        rel('layout', 'slideLayout', '../slideLayouts/slideLayout1.xml'),
        rel('embedded', 'image', '../media/cover%20image.png'),
        rel('external', 'image', 'https://example.invalid/remote.png', 'External'),
        rel('escape', 'image', '../../../outside.png'),
        rel('vector', 'image', '../media/vector.svg')
      ),
      'ppt/slideLayouts/slideLayout1.xml': ppt('sldLayout', `<p:cSld><p:spTree>
        <p:sp>${placeholder}<p:spPr>${box(400, 600, 5000, 1000)}</p:spPr></p:sp>
        </p:spTree></p:cSld>`),
      'ppt/media/cover image.png': png,
      'ppt/media/vector.svg': Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>')
    })

    const result = await readSlides('pptx', file)
    expect(result.kind).toBe('presentation')
    expect(result.slides.map(slide => slide.title)).toEqual(['표지', '다음 슬라이드'])
    expect(result.slides[0]).toMatchObject({ width: 9144000, height: 5143500, background: '#101020' })
    expect(result.slides[0].items).toEqual([
      expect.objectContaining({ kind: 'text', text: '표지', x: 400, y: 600, width: 5000, fontSize: 406400, color: '#ffffff' }),
      expect.objectContaining({ kind: 'shape', geometry: 'ellipse', fill: '#336699' }),
      expect.objectContaining({ kind: 'image', mime: 'image/png', bytes: new Uint8Array(png), alt: '썸네일' })
    ])
    expect(file.bytes.mock.calls.flat()).toEqual(['ppt/media/cover image.png', 'ppt/media/vector.svg'])
  })

  it('reads ODP page dimensions, text spacing, and embedded images', async () => {
    const file = archive({
      'content.xml': odf('document-content', `
        <office:body><office:presentation>
        <draw:page draw:name="페이지" draw:master-page-name="Wide">
          <draw:frame svg:x="2cm" svg:y="1cm" svg:width="12cm" svg:height="2cm" presentation:class="title">
            <draw:text-box><text:p text:style-name="Caption">A<text:s text:c="2"/>B<text:line-break/>C</text:p></draw:text-box>
          </draw:frame>
          <draw:frame svg:width="5cm" svg:height="3cm"><draw:image xlink:href="./Pictures/local.png"/></draw:frame>
          <draw:frame svg:width="5cm" svg:height="3cm"><draw:image xlink:href="https://example.invalid/remote.png"/></draw:frame>
        </draw:page></office:presentation></office:body>`),
      'styles.xml': odf('document-styles', `
        <office:styles><style:style style:name="Caption"><style:text-properties fo:font-size="18pt" fo:color="#556677"/></style:style></office:styles>
        <office:automatic-styles><style:page-layout style:name="L"><style:page-layout-properties fo:page-width="10in"
          fo:page-height="6in"/></style:page-layout></office:automatic-styles>
        <office:master-styles><style:master-page style:name="Wide" style:page-layout-name="L"/></office:master-styles>`),
      'Pictures/local.png': png
    })

    const { slides } = await readSlides('odp', file)
    expect(slides).toHaveLength(1)
    expect(slides[0]).toMatchObject({ title: 'A  B', width: 960, height: 576 })
    expect(slides[0].items).toEqual([
      expect.objectContaining({ kind: 'text', text: 'A  B\nC', fontSize: 24, color: '#556677' }),
      expect.objectContaining({ kind: 'image', mime: 'image/png' })
    ])
    expect(file.bytes.mock.calls.flat()).toEqual(['Pictures/local.png'])
  })

  it('reports a bounded preview for long text and large slide decks', async () => {
    const page = `<draw:page><draw:frame svg:width="5cm" svg:height="3cm">
      <draw:text-box><text:p>${'다'.repeat(4100)}</text:p></draw:text-box></draw:frame></draw:page>`
    const file = archive({
      'content.xml': odf('document-content', `<office:body><office:presentation>${page.repeat(61)}</office:presentation></office:body>`)
    })
    const result = await readSlides('odp', file)
    expect(result.truncated).toBe(true)
    expect(result.slides).toHaveLength(60)
    expect(result.slides[0].items[0].text).toHaveLength(4000)
  })

  it('rejects a package without presentation content', async () => {
    await expect(readSlides('pptx', archive({}))).rejects.toThrow('발표 자료 형식')
    await expect(readSlides('odp', archive({ 'content.xml': odf('document-content', '<office:body/>') })))
      .rejects.toThrow('발표 자료 형식')
  })
})
