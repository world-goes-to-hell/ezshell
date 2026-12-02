const USAGE_KEY = 'ezshell.rocketchat.reaction-usage'
const QUICK_DEFAULTS = [':thumbsup:', ':heart:', ':laughing:', ':tada:', ':eyes:', ':pray:']

export const REACTION_GROUPS = [
  { label: '표정', entries: [
    [':smile:', '😄', '활짝 웃음'], [':laughing:', '😆', '웃겨요'], [':joy:', '😂', '눈물 나게 웃어요'],
    [':blush:', '😊', '미소'], [':grin:', '😁', '함박웃음'], [':heart_eyes:', '😍', '반했어요'],
    [':sunglasses:', '😎', '멋져요'], [':thinking:', '🤔', '생각 중'], [':open_mouth:', '😮', '놀랐어요'],
    [':sob:', '😭', '울어요'], [':confused:', '😕', '헷갈려요'], [':neutral_face:', '😐', '무표정']
  ] },
  { label: '손짓', entries: [
    [':thumbsup:', '👍', '좋아요'], [':thumbsdown:', '👎', '아쉬워요'], [':clap:', '👏', '박수'],
    [':pray:', '🙏', '감사해요'], [':ok_hand:', '👌', '좋습니다'], [':raised_hands:', '🙌', '만세'],
    [':wave:', '👋', '인사'], [':raised_hand:', '✋', '손들기'], [':v:', '✌️', '브이'],
    [':muscle:', '💪', '힘내요'], [':fist:', '✊', '응원'], [':point_right:', '👉', '오른쪽 가리키기']
  ] },
  { label: '공감', entries: [
    [':heart:', '❤️', '하트'], [':blue_heart:', '💙', '파란 하트'], [':green_heart:', '💚', '초록 하트'],
    [':yellow_heart:', '💛', '노란 하트'], [':purple_heart:', '💜', '보라 하트'], [':broken_heart:', '💔', '상심'],
    [':two_hearts:', '💕', '하트 두 개'], [':sparkling_heart:', '💖', '반짝이는 하트'], [':star:', '⭐', '별'],
    [':sparkles:', '✨', '반짝임'], [':100:', '💯', '백 점'], [':fire:', '🔥', '불타오르네요']
  ] },
  { label: '확인·축하', entries: [
    [':eyes:', '👀', '확인 중'], [':white_check_mark:', '✅', '확인 완료'], [':heavy_check_mark:', '✔️', '확인'],
    [':warning:', '⚠️', '주의'], [':bulb:', '💡', '아이디어'], [':rocket:', '🚀', '로켓'],
    [':tada:', '🎉', '축하해요'], [':confetti_ball:', '🎊', '축하 폭죽'], [':trophy:', '🏆', '트로피'],
    [':memo:', '📝', '메모'], [':pushpin:', '📌', '중요해요'], [':hourglass_flowing_sand:', '⏳', '기다리는 중']
  ] }
] as const

export const REACTION_CHOICES = new Map<string, { symbol: string; label: string }>(
  REACTION_GROUPS.flatMap(({ entries }) => entries.map(([emoji, symbol, label]) => [emoji, { symbol, label }]))
)

export type ReactionUsage = Partial<Record<string, { count: number; lastUsed: number }>>

export function readReactionUsage(): ReactionUsage {
  try {
    const saved = JSON.parse(localStorage.getItem(USAGE_KEY) ?? '{}')
    return Object.fromEntries([...REACTION_CHOICES.keys()].flatMap(emoji => {
      const entry = saved?.[emoji]
      return Number.isSafeInteger(entry?.count) && entry.count > 0 && Number.isFinite(entry.lastUsed) ? [[emoji, entry]] : []
    }))
  } catch {
    return {}
  }
}

export function recordReactionUse(usage: ReactionUsage, emoji: string): ReactionUsage {
  if (!REACTION_CHOICES.has(emoji)) return usage
  const next = { ...usage, [emoji]: { count: (usage[emoji]?.count ?? 0) + 1, lastUsed: Date.now() } }
  try { localStorage.setItem(USAGE_KEY, JSON.stringify(next)) } catch { /* Keep this window's ranking if storage is unavailable. */ }
  return next
}

export function quickReactions(usage: ReactionUsage): string[] {
  const ranked = Object.entries(usage).sort(([, a], [, b]) =>
    (b?.count ?? 0) - (a?.count ?? 0) || (b?.lastUsed ?? 0) - (a?.lastUsed ?? 0))
  return [...new Set([...ranked.map(([emoji]) => emoji), ...QUICK_DEFAULTS])].slice(0, QUICK_DEFAULTS.length)
}
