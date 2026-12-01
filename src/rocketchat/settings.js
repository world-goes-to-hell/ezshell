// Rocket.Chat connection settings. The token is sealed with the OS account (safeStorage, like the remote access
// authenticator secret) and never leaves main: get() only says whether one is stored.
'use strict'

const { normalizeBaseUrl, isRocketChatId } = require('./client.js')

const MAX_PREFACE_LENGTH = 2000

function createRocketChatSettings({ load, save, sealer }) {
  const read = () => {
    const value = load()
    return value && typeof value === 'object' && !Array.isArray(value) ? value : {}
  }

  function unseal(sealed) {
    try {
      return typeof sealed === 'string' && sealer.isAvailable() ? sealer.unseal(sealed) : null
    } catch {
      return null
    }
  }

  // Stage the value so IPC can check the account before committing it.
  function prepare({ enabled, baseUrl, userId, token, preface } = {}) {
    const url = normalizeBaseUrl(baseUrl)
    if (!url) return { success: false, error: '서버 주소는 https:// 로 시작해야 합니다.' }
    if (!isRocketChatId(userId)) return { success: false, error: '유저 ID 형식이 올바르지 않습니다.' }
    if (preface !== undefined && preface !== null && typeof preface !== 'string') return { success: false, error: '머리말 형식이 올바르지 않습니다.' }
    if (token !== undefined && (typeof token !== 'string' || token.length > 4096 || /[\x00-\x1f\x7f]/.test(token))) {
      return { success: false, error: '개인 액세스 토큰 형식을 확인해 주세요.' }
    }
    const current = read()
    const sameAccount = url === normalizeBaseUrl(current.baseUrl) && userId === current.userId
    const supplied = token?.trim()
    let tokenSealed = sameAccount && typeof current.tokenSealed === 'string' ? current.tokenSealed : ''
    if (supplied) {
      try {
        if (!sealer.isAvailable()) return { success: false, error: '이 PC에서는 토큰을 안전하게 저장할 수 없습니다.' }
        tokenSealed = sealer.seal(supplied)
      } catch {
        tokenSealed = null
      }
      if (!tokenSealed) return { success: false, error: '토큰을 안전하게 저장하지 못했습니다.' }
    }
    if (enabled === true && !tokenSealed) return { success: false, error: '개인 액세스 토큰이 필요합니다.' }
    const next = { enabled: enabled === true, baseUrl: url, userId, tokenSealed,
      preface: typeof preface === 'string' ? preface.slice(0, MAX_PREFACE_LENGTH) : null }
    const plain = next.enabled ? supplied || unseal(tokenSealed) : null
    if (next.enabled && !plain) return { success: false, error: '개인 액세스 토큰을 다시 입력해 주세요.' }
    return {
      success: true,
      credentials: plain ? { baseUrl: url, userId, token: plain } : null,
      commit: () => save(next) ? { success: true } : { success: false, error: '설정을 저장하지 못했습니다.' }
    }
  }

  return {
    // What the renderer may see
    get() {
      const value = read()
      return {
        enabled: value.enabled === true,
        baseUrl: normalizeBaseUrl(value.baseUrl) ?? '',
        userId: isRocketChatId(value.userId) ? value.userId : '',
        hasToken: typeof value.tokenSealed === 'string' && value.tokenSealed.length > 0,
        // null: use the default preface. An empty string is allowed: no preface.
        preface: typeof value.preface === 'string' ? value.preface.slice(0, MAX_PREFACE_LENGTH) : null
      }
    },

    // For the client in main only. Null when not usable.
    credentials() {
      const value = read()
      const baseUrl = normalizeBaseUrl(value.baseUrl)
      if (value.enabled !== true || !baseUrl || !isRocketChatId(value.userId) || typeof value.tokenSealed !== 'string') return null
      const token = unseal(value.tokenSealed)
      return token ? { baseUrl, userId: value.userId, token } : null
    },

    // token omitted or empty keeps the stored one
    prepare,
    set(input) {
      const pending = prepare(input)
      return pending.success ? pending.commit() : pending
    },

    clear() {
      return save({}) === true
    }
  }
}

module.exports = { createRocketChatSettings }
