/** 复制文本到剪贴板；`navigator.clipboard` 不可用时退回临时 textarea。 */
export async function copyToClipboard(text: string): Promise<void> {
  if (navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text)
      return
    } catch {
      // 某些环境（非安全上下文/权限被拒）会 reject，继续尝试兜底方案
    }
  }

  const textarea = document.createElement('textarea')
  textarea.value = text
  textarea.setAttribute('readonly', '')
  textarea.style.position = 'fixed'
  textarea.style.top = '-1000px'
  textarea.style.opacity = '0'
  document.body.appendChild(textarea)
  try {
    textarea.select()
    if (!document.execCommand('copy')) throw new Error('当前环境不允许写入剪贴板')
  } finally {
    document.body.removeChild(textarea)
  }
}
