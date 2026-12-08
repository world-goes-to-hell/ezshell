import { describe, expect, it } from 'vitest'
import { previewWebUrl, previewWebUrls } from './previewWebLinks'

describe('document preview web links', () => {
  it('finds explicit addresses in a cell and keeps local web servers usable', () => {
    expect(previewWebUrls('  http://localhost:8080/app?mode=preview#section  ')).toEqual(['http://localhost:8080/app?mode=preview#section'])
    expect(previewWebUrls('A (https://example.invalid/docs), B https://example.invalid/docs')).toEqual(['https://example.invalid/docs'])
  })

  it('rejects file paths, credentials, unsupported protocols and malformed URLs', () => {
    for (const value of ['file:///sample.exe', 'javascript:alert(1)', '//example.invalid', 'https://name:secret@example.invalid', 'https:///example.invalid', 'https://']) {
      expect(previewWebUrl(value)).toBeNull()
      expect(previewWebUrls(value)).toEqual([])
    }
  })
})
