// Claude's AskUserQuestion on the phone: a card for the question screen the PC shows. The phone names
// the question (its tool item id) and sends the choices by number and any typed text; the PC reads the
// questions from its own transcript and presses the keys (src/remoteAccess/agentBridge.js).
(() => {
  'use strict'
  const ns = (window.ezRemote = window.ezRemote || {})
  const OTHER_MAX = 500
  let nextCard = 0

  function el(tag, className, text) {
    const node = document.createElement(tag)
    if (className) node.className = className
    if (text != null) node.textContent = text
    return node
  }

  const compact = text => String(text ?? '').replace(/\s/g, '')
  const isWaiting = item => item.tool.result === undefined && !item.tool.isError

  /** The newest question not answered yet, of the question items the chat holds (oldest first) */
  ns.pendingQuestion = asks => {
    const latest = [...asks.values()].at(-1)
    return latest && isWaiting(latest) ? latest : null
  }

  /** Whether the PC's screen shows one of the item's questions (its top may be cut off in a low pane) */
  ns.isQuestionShown = (item, shown) => !compact(shown)
    || item.tool.question.questions.some(entry => compact(entry.question).endsWith(compact(shown)))

  /** The question in the conversation: its questions, and their answers once given */
  ns.questionSummary = tool => {
    const waiting = tool.result === undefined && !tool.isError
    const box = el('div', 'remote-chat-asked')
    box.append(el('strong', '', waiting ? '질문 · 답변 대기 중' : tool.isError ? '질문 · 답하지 않음' : '질문 · 답함'))
    tool.question.questions.forEach((entry, index) => {
      box.append(el('p', 'remote-chat-asked-question', entry.question))
      if (!waiting) box.append(el('p', 'remote-chat-asked-answer', tool.answers?.[index] ?? '—'))
    })
    return box
  }

  function field(question, name, update) {
    const group = el('fieldset', 'remote-ask-group')
    group.append(el('legend', 'remote-ask-question', question.question))
    if (question.multiSelect) group.append(el('p', 'remote-chat-note', '여러 개를 고를 수 있습니다'))
    let other = null
    const picks = question.options.map((option) => {
      const label = el('label', 'remote-ask-option')
      const pick = el('input', 'remote-ask-pick')
      pick.type = question.multiSelect ? 'checkbox' : 'radio'
      pick.name = name
      pick.addEventListener('change', () => {
        // A single choice is one choice or a typed answer, as in the CLI
        if (!question.multiSelect && other) other.value = ''
        update()
      })
      const text = el('span', 'remote-ask-text')
      text.append(el('span', 'remote-ask-label', option.label))
      if (option.description) text.append(el('span', 'remote-ask-description', option.description))
      if (option.preview) text.append(el('pre', 'remote-ask-preview', option.preview))
      label.append(pick, text)
      group.append(label)
      return pick
    })
    // Questions with previews have no typed answer in the CLI
    if (!question.preview) {
      other = el('input', 'remote-ask-other')
      other.type = 'text'
      other.value = ''
      other.maxLength = OTHER_MAX
      other.placeholder = '직접 입력'
      other.setAttribute('aria-label', `${question.question} 직접 입력`)
      other.addEventListener('input', () => {
        if (!question.multiSelect && other.value.trim()) for (const pick of picks) pick.checked = false
        update()
      })
      group.append(other)
    }
    const answer = () => {
      const chosen = picks.flatMap((pick, index) => (pick.checked ? [index] : []))
      const typed = other?.value.trim() || null
      const count = chosen.length + (typed ? 1 : 0)
      return (question.multiSelect ? count >= 1 : count === 1) ? { picks: chosen, other: typed } : null
    }
    const controls = other ? [...picks, other] : picks
    return { group, answer, controls }
  }

  /**
   * The card of one question item: { node, setEnabled(boolean), showSent() }. `onSubmit(answers)` is
   * called once every question has an answer and the send button is pressed.
   */
  ns.createQuestionCard = (item, onSubmit, agentName = 'Claude') => {
    const name = `remote-ask-${++nextCard}`
    const node = el('div', 'remote-ask')
    node.append(el('strong', 'remote-chat-approval-question', `${agentName} 의 질문`))
    let enabled = false
    const submit = el('button', 'primary remote-ask-send', '답 보내기')
    submit.type = 'button'
    const update = () => { submit.disabled = !enabled || fields.some(entry => !entry.answer()) }
    const fields = item.tool.question.questions.map((question, index) => field(question, `${name}-${index}`, update))
    submit.addEventListener('click', () => {
      const answers = fields.map(entry => entry.answer())
      if (!submit.disabled && answers.every(Boolean)) onSubmit(answers)
    })
    node.append(...fields.map(entry => entry.group), submit)
    update()
    return {
      node,
      setEnabled(value) {
        enabled = value
        update()
      },
      showSent() {
        node.replaceChildren(el('p', 'remote-chat-note', '답을 보냈습니다'))
      }
    }
  }
})()
