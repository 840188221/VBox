// SPDX-License-Identifier: GPL-3.0-only
// Danmaku appearance helpers: font presets, weights, colors and emoji shortcodes.
import type { DanmakuFontFamily } from '@/types'

export const DEFAULT_DANMAKU_FONT_FAMILY: DanmakuFontFamily = 'default'
export const DEFAULT_DANMAKU_FONT_WEIGHT = 600
export const DEFAULT_DANMAKU_COLOR = '#ffffff'

export const DANMAKU_FONT_OPTIONS: ReadonlyArray<{ id: DanmakuFontFamily; label: string }> = [
  { id: 'default', label: '默认' },
  { id: 'sans', label: '黑体' },
  { id: 'serif', label: '宋体' },
  { id: 'kai', label: '楷体' },
  { id: 'round', label: '圆体' },
]

export const DANMAKU_WEIGHT_OPTIONS: ReadonlyArray<{ value: number; label: string }> = [
  { value: 400, label: '细体' },
  { value: 600, label: '中等' },
  { value: 800, label: '粗体' },
]

export const DANMAKU_COLOR_OPTIONS: ReadonlyArray<{ value: string; label: string }> = [
  { value: '#ffffff', label: '白色' },
  { value: '#ffe066', label: '黄色' },
  { value: '#ffb86b', label: '橙色' },
  { value: '#ff8a8a', label: '红色' },
  { value: '#ff9ecb', label: '粉色' },
  { value: '#c8a8ff', label: '紫色' },
  { value: '#7ee8ff', label: '蓝色' },
  { value: '#9df5a7', label: '绿色' },
]

const EMOJI_FALLBACK =
  '"Segoe UI Emoji", "Apple Color Emoji", "Noto Color Emoji", "Segoe UI Symbol"'

const DANMAKU_FONT_STACKS: Record<DanmakuFontFamily, string> = {
  default: `"Segoe UI", "Microsoft YaHei UI", "PingFang SC", ${EMOJI_FALLBACK}, sans-serif`,
  sans: `"Microsoft YaHei UI", "PingFang SC", "Noto Sans CJK SC", ${EMOJI_FALLBACK}, sans-serif`,
  serif: `"SimSun", "Songti SC", "Noto Serif CJK SC", ${EMOJI_FALLBACK}, serif`,
  kai: `"KaiTi", "STKaiti", "Kaiti SC", "Microsoft YaHei UI", ${EMOJI_FALLBACK}, serif`,
  round: `"YouYuan", "Yuanti SC", "Microsoft YaHei UI", "PingFang SC", ${EMOJI_FALLBACK}, sans-serif`,
}

export function isDanmakuFontFamily(value: unknown): value is DanmakuFontFamily {
  return value === 'default' || value === 'sans' || value === 'serif' || value === 'kai' || value === 'round'
}

export function normalizeDanmakuFontFamily(
  value: unknown,
  fallback: DanmakuFontFamily = DEFAULT_DANMAKU_FONT_FAMILY,
): DanmakuFontFamily {
  return isDanmakuFontFamily(value) ? value : fallback
}

export function normalizeDanmakuFontWeight(value: unknown, fallback = DEFAULT_DANMAKU_FONT_WEIGHT): number {
  const num = Number(value)
  if (!Number.isFinite(num)) return fallback
  return Math.min(900, Math.max(100, Math.round(num / 100) * 100))
}

export function isDanmakuColor(value: unknown): value is string {
  if (typeof value !== 'string') return false
  const text = value.trim()
  if (!text || text.length > 32) return false
  return (
    /^#[0-9a-f]{3,8}$/i.test(text) ||
    /^rgba?\(\s*[\d.%]+(?:\s*,\s*[\d.%]+){2}(?:\s*,\s*[\d.%]+)?\s*\)$/i.test(text) ||
    /^hsla?\(\s*[\d.]+(?:deg)?(?:\s*,\s*[\d.%]+){2}(?:\s*,\s*[\d.%]+)?\s*\)$/i.test(text)
  )
}

export function normalizeDanmakuColor(value: unknown, fallback = DEFAULT_DANMAKU_COLOR): string {
  if (!isDanmakuColor(value)) return fallback
  const text = value.trim()
  return text.startsWith('#') ? text.toLowerCase() : text
}

export function danmakuFontStack(family: unknown): string {
  return DANMAKU_FONT_STACKS[normalizeDanmakuFontFamily(family)]
}

/** 平台弹幕里的 [笑哭] 等表情码转为 Emoji；未知标记原样保留。 */
const DANMAKU_EMOJI_MAP: Record<string, string> = {
  笑哭: '😂',
  大笑: '😆',
  笑死: '🤣',
  微笑: '😊',
  害羞: '😊',
  偷笑: '🤭',
  捂嘴笑: '🤭',
  捂脸: '🤦',
  捂脸哭: '🤦',
  流泪: '😢',
  大哭: '😭',
  泪奔: '😭',
  泪目: '🥹',
  委屈: '🥺',
  可怜: '🥺',
  色: '😍',
  喜欢: '😍',
  花痴: '😍',
  爱心: '❤️',
  心: '❤️',
  心碎: '💔',
  比心: '🫰',
  飞吻: '😘',
  亲亲: '😗',
  调皮: '😜',
  吐舌: '😛',
  白眼: '🙄',
  酷: '😎',
  得意: '😏',
  坏笑: '😏',
  发呆: '😶',
  惊讶: '😲',
  惊恐: '😱',
  害怕: '😨',
  冷汗: '😰',
  尴尬: '😅',
  无语: '😑',
  疯狂: '😵',
  晕: '😵',
  睡: '😴',
  困: '😪',
  叹气: '😮‍💨',
  哈哈: '😄',
  嘿嘿: '😁',
  嘻嘻: '😆',
  赞: '👍',
  点赞: '👍',
  强: '👍',
  棒: '👍',
  鼓掌: '👏',
  握手: '🤝',
  抱拳: '🙏',
  谢谢: '🙏',
  拜托: '🙏',
  ok: '👌',
  OK: '👌',
  胜利: '✌️',
  祈祷: '🙏',
  玫瑰: '🌹',
  送花: '🌹',
  加油: '💪',
  奋斗: '💪',
  拳头: '👊',
  打脸: '🤕',
  狗头: '🐶',
  猫: '🐱',
  狗: '🐶',
  猪: '🐷',
  牛: '🐮',
  羊: '🐑',
  鸡: '🐔',
  鸭: '🦆',
  熊猫: '🐼',
  兔子: '🐰',
  老虎: '🐯',
  狮子: '🦁',
  猴子: '🐵',
  马: '🐴',
  鱼: '🐟',
  虾: '🦐',
  蟹: '🦀',
  太阳: '☀️',
  月亮: '🌙',
  星星: '⭐',
  火: '🔥',
  爆炸: '💥',
  烟花: '🎆',
  庆祝: '🎉',
  礼物: '🎁',
  蛋糕: '🎂',
  咖啡: '☕',
  啤酒: '🍺',
  干杯: '🍻',
  吃瓜: '🍉',
  西瓜: '🍉',
  奶茶: '🧋',
  擦汗: '😅',
  抠鼻: '😏',
  思考: '🤔',
  疑问: '❓',
  问号: '❓',
  灵光: '💡',
  灯泡: '💡',
  警告: '⚠️',
  禁止: '⛔',
  感叹号: '❗',
  666: '👍',
  牛哇: '🐮',
  绝了: '👍',
  生气: '😠',
  发怒: '😡',
  愤怒: '😡',
  可爱: '🥰',
  呲牙: '😁',
  憨笑: '😄',
  脸红: '😳',
  抓狂: '😫',
  吐: '🤮',
  再见: '👋',
  拥抱: '🤗',
  弱: '👎',
  哈欠: '🥱',
  鄙视: '😒',
  快哭了: '😢',
  阴险: '😏',
  嘘: '🤫',
  咒骂: '🤬',
  骷髅: '💀',
  天啊: '😲',
  震惊: '😱',
  吐血: '🤮',
  菜刀: '🔪',
  炸弹: '💣',
  闪电: '⚡',
  足球: '⚽',
  篮球: '🏀',
  乒乓: '🏓',
  饭: '🍚',
  凋谢: '🥀',
  示爱: '😘',
  摸头: '🫳',
  看: '👀',
  灵机一动: '💡',
  舔屏: '😋',
  送心: '💝',
  泣不成声: '😭',
  NO: '🙅',
}

/**
 * 弹幕输入框表情面板：覆盖抖音网页版表情语义的常用 Emoji 全集。
 * 按「表情 → 手势 → 爱心/符号 → 动物 → 自然/食物 → 活动/物件」排序，固定顺序并去重。
 */
const DANMAKU_EMOJI_RAW: readonly string[] = [
  // 表情
  '😀', '😃', '😄', '😁', '😆', '😅', '🤣', '😂',
  '🙂', '🙃', '😉', '😊', '😇', '🥰', '😍', '🤩',
  '😘', '😗', '😙', '😚', '😋', '😛', '😝', '😜',
  '🤪', '🤨', '🧐', '🤓', '😎', '🥸', '🤔', '🤭',
  '🫢', '🫣', '🤫', '🤥', '😶', '😐', '😑', '😬',
  '🫠', '🙄', '😯', '😦', '😧', '😮', '😲', '🥱',
  '😴', '🤤', '😪', '😵', '🤑', '🤐', '🥴', '🤢',
  '🤮', '🤧', '😷', '🤒', '🤕', '🥹', '😢', '😭',
  '😤', '😠', '😡', '🤬', '🤯', '😳', '🥵', '🥶',
  '😱', '😨', '😰', '😥', '😓', '🤗', '😌', '😔',
  '😞', '😟', '😕', '🙁', '☹️', '😣', '😖', '😫',
  '😩', '🥺', '😤', '🥳', '😏', '😒', '😶‍🌫️', '🙃',
  // 手势 / 人物动作
  '👍', '👎', '👌', '✌️', '🤞', '🤟', '🤘', '🤙',
  '👈', '👉', '👆', '👇', '☝️', '✋', '🤚', '🖐️',
  '🖖', '👋', '🤝', '🙏', '✍️', '💪', '🫶', '👏',
  '🙌', '👐', '🤲', '🤜', '🤛', '✊', '👊', '🫰',
  '🫳', '🫴', '🤌', '🤏', '🙇', '🤷', '🙋', '🤦',
  '🙆', '💁', '🙅', '🧎', '🚶', '🏃', '💃', '🕺',
  '👀', '👁️', '🧠', '🫀', '👶', '🧑', '👦', '👧',
  // 爱心 / 情绪 / 符号
  '❤️', '💔', '💕', '💞', '💓', '💗', '💖', '💘',
  '💝', '💟', '💯', '✅', '❌', '❓', '❗', '💡',
  '🔥', '⭐', '🌟', '✨', '💥', '💫', '💦', '💨',
  '🎉', '🎊', '🎈', '🎆', '🎇', '🧨', '🧧', '🏮',
  // 动物
  '🐶', '🐱', '🐭', '🐹', '🐰', '🦊', '🐻', '🐼',
  '🐨', '🐯', '🦁', '🐮', '🐷', '🐸', '🐵', '🐔',
  '🐧', '🐦', '🦆', '🦅', '🦉', '🦄', '🐝', '🦋',
  '🐌', '🐞', '🐢', '🐍', '🐙', '🦀', '🐟', '🐬',
  '🐳', '🦈', '🐊', '🐘', '🦒', '🐴', '🐑', '🐐',
  '🐓', '🐕', '🐈', '🐾', '🕊️', '🦜', '🐿️', '🦔',
  // 自然 / 食物 / 饮品
  '🌹', '🌸', '🌼', '🌻', '🌺', '🌷', '💐', '🥀',
  '🍀', '🍁', '🍂', '🌾', '🌵', '🌴', '🌲', '🌳',
  '☀️', '🌙', '⭐', '⛅', '🌈', '❄️', '⚡', '🌊',
  '🍉', '🍎', '🍓', '🍒', '🍑', '🍋', '🍌', '🍍',
  '🥥', '🥝', '🍅', '🥕', '🌽', '🥒', '🍞', '🍔',
  '🍟', '🍕', '🍿', '🍗', '🍖', '🍚', '🍙', '🍜',
  '🍣', '🍤', '🍦', '🍬', '🍭', '🍫', '🍡', '🍰',
  '🍺', '🍻', '🥂', '☕', '🧋', '🍵', '🥤', '🍷',
  // 活动 / 物件 / 生活
  '⚽', '🏀', '🏓', '🎮', '🎯', '🎳', '🎸', '🎹',
  '🎤', '🎧', '🎵', '🎶', '📱', '💻', '📷', '🚀',
  '✈️', '🚗', '🚲', '🏠', '🏆', '🥇', '🎁', '🎂',
  '💍', '💄', '👑', '💎', '🔮', '🧿', '📿', '🎀',
  '🔞', '💣', '🔪', '🔨', '🪙', '💰', '🗑️', '📦',
  '📚', '✏️', '📝', '💬', '💭', '🗣️', '🤖', '👻',
  '💀', '☠️', '👽', '🎃', '😺', '😸', '😹', '😻',
  '😼', '😽', '🙀', '😿', '😾', '🎅', '🎄', '🧦',
]

export const DANMAKU_EMOJI_OPTIONS: readonly string[] = Array.from(new Set(DANMAKU_EMOJI_RAW))

export function formatDanmakuText(text: string): string {
  if (!text) return ''
  return text.replace(/\[([^\[\]\r\n]{1,12})\]/g, (match, rawName: string) => {
    const name = rawName.trim()
    return DANMAKU_EMOJI_MAP[name] ?? match
  })
}
