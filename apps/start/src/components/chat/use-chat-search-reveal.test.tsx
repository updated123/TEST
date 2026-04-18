import type { UIMessage } from 'ai'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const highlightSearchQueryInMessageMock = vi.fn((_input?: unknown) => true)
const clearSearchHighlightsMock = vi.fn()

vi.mock('./chat-search-highlight', () => ({
  highlightSearchQueryInMessage: (input: unknown) =>
    highlightSearchQueryInMessageMock(input),
  clearSearchHighlights: (input: unknown) => clearSearchHighlightsMock(input),
}))

type HookSlot = {
  readonly deps?: ReadonlyArray<unknown>
  readonly effect: () => void | (() => void)
  cleanup?: (() => void) | void
}

type FakeScrollTo = (options?: number | ScrollToOptions, y?: number) => void

class FakeElement {
  id = ''
  parentElement: FakeElement | null = null
  style: { overflowY?: string } = {}
  scrollTop = 0
  scrollHeight = 0
  clientHeight = 0
  scrollIntoView: (options?: ScrollIntoViewOptions) => void = () => undefined
  scrollTo: FakeScrollTo = () => undefined
  getBoundingClientRect(): DOMRect {
    return {
      top: 0,
      bottom: 0,
      left: 0,
      right: 0,
      width: 0,
      height: 0,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    } as DOMRect
  }
}

function depsChanged(
  previous: ReadonlyArray<unknown> | undefined,
  next: ReadonlyArray<unknown> | undefined,
): boolean {
  if (!previous || !next) return true
  if (previous.length !== next.length) return true
  return previous.some((value, index) => !Object.is(value, next[index]))
}

function createHookRuntime() {
  const stateSlots: unknown[] = []
  const refSlots: Array<{ current: unknown }> = []
  const effectSlots: HookSlot[] = []
  let stateCursor = 0
  let refCursor = 0
  let effectCursor = 0
  let needsRender = false
  let currentRender: (() => unknown) | null = null
  let currentResult: unknown
  let pendingEffects: number[] = []

  const runPendingEffects = () => {
    for (const index of pendingEffects) {
      const slot = effectSlots[index]
      slot.cleanup?.()
      slot.cleanup = slot.effect()
    }
    pendingEffects = []
  }

  const executeRender = () => {
    if (!currentRender) {
      throw new Error('Expected a render function before executing hook runtime')
    }

    do {
      needsRender = false
      stateCursor = 0
      refCursor = 0
      effectCursor = 0
      pendingEffects = []
      currentResult = currentRender()
      runPendingEffects()
    } while (needsRender)

    return currentResult
  }

  return {
    useState<T>(initialValue: T | (() => T)) {
      const slotIndex = stateCursor++
      if (!(slotIndex in stateSlots)) {
        stateSlots[slotIndex] =
          typeof initialValue === 'function'
            ? (initialValue as () => T)()
            : initialValue
      }

      const setState = (nextValue: T | ((current: T) => T)) => {
        const current = stateSlots[slotIndex] as T
        const resolved = typeof nextValue === 'function'
          ? (nextValue as (current: T) => T)(current)
          : nextValue
        if (!Object.is(current, resolved)) {
          stateSlots[slotIndex] = resolved
          needsRender = true
        }
      }

      return [stateSlots[slotIndex] as T, setState] as const
    },
    useRef<T>(initialValue: T) {
      const slotIndex = refCursor++
      if (!(slotIndex in refSlots)) {
        refSlots[slotIndex] = { current: initialValue }
      }
      return refSlots[slotIndex] as { current: T }
    },
    useEffect(effect: () => void | (() => void), deps?: ReadonlyArray<unknown>) {
      const slotIndex = effectCursor++
      const previous = effectSlots[slotIndex]
      if (!previous || depsChanged(previous.deps, deps)) {
        effectSlots[slotIndex] = {
          deps,
          effect,
          cleanup: previous?.cleanup,
        }
        pendingEffects.push(slotIndex)
      }
    },
    render<T>(renderHook: () => T): T {
      currentRender = renderHook
      return executeRender() as T
    },
    async flush(): Promise<void> {
      await Promise.resolve()
      if (needsRender) {
        executeRender()
      }
      await Promise.resolve()
      if (needsRender) {
        executeRender()
      }
    },
    cleanup() {
      for (const slot of effectSlots) {
        slot.cleanup?.()
      }
    },
    get result() {
      return currentResult
    },
  }
}

type HookModule = typeof import('./use-chat-search-reveal')
type RevealStoreModule = typeof import('./chat-search-reveal-store')

let useChatSearchReveal: HookModule['useChatSearchReveal']
let revealStore: RevealStoreModule
let hookRuntime: ReturnType<typeof createHookRuntime>
let originalGlobals: {
  window: typeof globalThis.window | undefined
  document: typeof globalThis.document | undefined
  HTMLElement: typeof globalThis.HTMLElement | undefined
}
let domElements: Map<string, FakeElement>

async function loadHookModule() {
  vi.resetModules()
  hookRuntime = createHookRuntime()
  vi.doMock('react', () => ({
    useState: hookRuntime.useState,
    useRef: hookRuntime.useRef,
    useEffect: hookRuntime.useEffect,
  }))

  revealStore = await import('./chat-search-reveal-store')
  const module = await import('./use-chat-search-reveal')
  useChatSearchReveal = module.useChatSearchReveal
}

function installFakeDom() {
  domElements = new Map<string, FakeElement>()
  originalGlobals = {
    window: globalThis.window,
    document: globalThis.document,
    HTMLElement: globalThis.HTMLElement,
  }

  const fakeWindow = {
    getComputedStyle: (element: FakeElement) => ({
      overflowY: element.style.overflowY ?? 'visible',
    }),
    requestAnimationFrame: (callback: FrameRequestCallback) => {
      callback(0)
      return 1
    },
    setTimeout: globalThis.setTimeout.bind(globalThis),
    clearTimeout: globalThis.clearTimeout.bind(globalThis),
  }

  const fakeDocument = {
    body: { innerHTML: '' },
    getElementById: (id: string) => domElements.get(id) ?? null,
  }

  Object.assign(globalThis, {
    window: fakeWindow,
    document: fakeDocument,
    HTMLElement: FakeElement,
    requestAnimationFrame: fakeWindow.requestAnimationFrame,
  })
}

function restoreFakeDom() {
  if (originalGlobals.window === undefined) delete (globalThis as Record<string, unknown>).window
  else globalThis.window = originalGlobals.window

  if (originalGlobals.document === undefined) delete (globalThis as Record<string, unknown>).document
  else globalThis.document = originalGlobals.document

  if (originalGlobals.HTMLElement === undefined) delete (globalThis as Record<string, unknown>).HTMLElement
  else globalThis.HTMLElement = originalGlobals.HTMLElement

  delete (globalThis as Record<string, unknown>).requestAnimationFrame
}

function registerMessages(messages: readonly UIMessage[]): {
  readonly scrollContainer: FakeElement
  readonly messageElements: Map<string, FakeElement>
} {
  const nextElementIds = new Set<string>(['scroll-container'])
  for (const message of messages) {
    nextElementIds.add(`chat-message-${message.id}`)
  }
  for (const existingId of Array.from(domElements.keys())) {
    if (!nextElementIds.has(existingId)) {
      domElements.delete(existingId)
    }
  }

  const scrollContainer = domElements.get('scroll-container') ?? new FakeElement()
  scrollContainer.id = 'scroll-container'
  scrollContainer.style.overflowY = 'auto'
  domElements.set(scrollContainer.id, scrollContainer)

  const messageElements = new Map<string, FakeElement>()
  for (const message of messages) {
    const elementId = `chat-message-${message.id}`
    const element = domElements.get(elementId) ?? new FakeElement()
    element.id = elementId
    element.parentElement = scrollContainer
    domElements.set(element.id, element)
    messageElements.set(message.id, element)
  }

  return { scrollContainer, messageElements }
}

function renderHook(input: {
  readonly activeThreadId?: string
  readonly canResolveReveal?: boolean
  readonly messages: readonly UIMessage[]
  readonly revealMessageBranch: (input: { messageId: string }) => Promise<boolean>
}) {
  const dom = registerMessages(input.messages)
  const result = hookRuntime.render(() => useChatSearchReveal(input))
  return {
    dom,
    result,
    rerender(nextInput: typeof input) {
      return renderHook(nextInput)
    },
  }
}

describe('useChatSearchReveal', () => {
  beforeEach(async () => {
    vi.useFakeTimers()
    highlightSearchQueryInMessageMock.mockClear()
    clearSearchHighlightsMock.mockClear()
    installFakeDom()
    await loadHookModule()
    revealStore.clearPendingChatSearchReveal()
  })

  afterEach(() => {
    hookRuntime.cleanup()
    revealStore.clearPendingChatSearchReveal()
    restoreFakeDom()
    vi.useRealTimers()
    vi.doUnmock('react')
  })

  it('activates a hidden branch first, then highlights once the message becomes visible', async () => {
    const revealMessageBranch = vi.fn(async () => true)

    revealStore.setPendingChatSearchReveal({
      threadId: 'thread-1',
      messageId: 'hidden-message',
      query: 'target',
      nonce: '1',
    })

    let view = renderHook({
      activeThreadId: 'thread-1',
      messages: [
        {
          id: 'visible-message',
          role: 'assistant',
          parts: [{ type: 'text', text: 'visible' }],
        },
      ],
      revealMessageBranch,
    })

    await hookRuntime.flush()

    expect(revealMessageBranch).toHaveBeenCalledWith({
      messageId: 'hidden-message',
    })

    const scrollIntoViewMock = vi.fn()
    const hiddenMessageElement = new FakeElement()
    hiddenMessageElement.id = 'chat-message-hidden-message'
    hiddenMessageElement.scrollIntoView = scrollIntoViewMock
    domElements.set(hiddenMessageElement.id, hiddenMessageElement)

    view = view.rerender({
      activeThreadId: 'thread-1',
      messages: [
        {
          id: 'hidden-message',
          role: 'assistant',
          parts: [{ type: 'text', text: 'search target' }],
        },
      ],
      revealMessageBranch,
    })

    expect(scrollIntoViewMock).toHaveBeenCalled()
    expect(highlightSearchQueryInMessageMock).toHaveBeenCalled()

    vi.advanceTimersByTime(3200)
    await hookRuntime.flush()

    expect(clearSearchHighlightsMock).toHaveBeenCalled()
  })

  it('clears the pending reveal after a hidden-branch activation fails', async () => {
    const revealMessageBranch = vi.fn(async () => false)

    revealStore.setPendingChatSearchReveal({
      threadId: 'thread-2',
      messageId: 'missing-message',
      query: 'target',
      nonce: '2',
    })

    let view = renderHook({
      activeThreadId: 'thread-2',
      messages: [
        {
          id: 'visible-message',
          role: 'assistant',
          parts: [{ type: 'text', text: 'visible' }],
        },
      ],
      revealMessageBranch,
    })

    expect(view.result.disableInitialAlignment).toBe(true)

    await hookRuntime.flush()

    expect(revealMessageBranch).toHaveBeenCalledWith({
      messageId: 'missing-message',
    })
    expect(revealStore.getPendingChatSearchReveal()).toBeNull()

    view = view.rerender({
      activeThreadId: 'thread-2',
      messages: [
        {
          id: 'visible-message',
          role: 'assistant',
          parts: [{ type: 'text', text: 'visible' }],
        },
      ],
      revealMessageBranch,
    })

    expect(view.result.disableInitialAlignment).toBe(false)
  })

  it('waits for thread hydration before attempting hidden-branch activation', async () => {
    const revealMessageBranch = vi.fn(async () => false)

    revealStore.setPendingChatSearchReveal({
      threadId: 'thread-5',
      messageId: 'hydration-wait-message',
      query: 'target',
      nonce: '5',
    })

    let view = renderHook({
      activeThreadId: 'thread-5',
      canResolveReveal: false,
      messages: [
        {
          id: 'visible-message',
          role: 'assistant',
          parts: [{ type: 'text', text: 'visible' }],
        },
      ],
      revealMessageBranch,
    })

    await hookRuntime.flush()

    expect(revealMessageBranch).not.toHaveBeenCalled()
    expect(revealStore.getPendingChatSearchReveal()).not.toBeNull()
    expect(view.result.disableInitialAlignment).toBe(true)

    view = view.rerender({
      activeThreadId: 'thread-5',
      canResolveReveal: true,
      messages: [
        {
          id: 'visible-message',
          role: 'assistant',
          parts: [{ type: 'text', text: 'visible' }],
        },
      ],
      revealMessageBranch,
    })

    await hookRuntime.flush()

    expect(revealMessageBranch).toHaveBeenCalledWith({
      messageId: 'hydration-wait-message',
    })
    expect(revealStore.getPendingChatSearchReveal()).toBeNull()
  })

  it('scrolls with top padding when target is near the top edge of a scroll container', async () => {
    const revealMessageBranch = vi.fn(async () => true)
    const scrollIntoViewMock = vi.fn()

    let view = renderHook({
      activeThreadId: 'thread-3',
      messages: [
        {
          id: 'edge-message',
          role: 'assistant',
          parts: [{ type: 'text', text: 'near top edge' }],
        },
      ],
      revealMessageBranch,
    })

    const scrollContainer = view.dom.scrollContainer
    const target = view.dom.messageElements.get('edge-message')
    if (!target) {
      throw new Error('Expected target message element to exist')
    }

    target.scrollIntoView = scrollIntoViewMock
    scrollContainer.clientHeight = 400
    scrollContainer.scrollHeight = 1600
    scrollContainer.scrollTop = 500
    scrollContainer.getBoundingClientRect = () =>
      ({
        top: 100,
        bottom: 500,
        left: 0,
        right: 800,
        width: 800,
        height: 400,
        x: 0,
        y: 100,
        toJSON: () => ({}),
      }) as DOMRect
    target.getBoundingClientRect = () =>
      ({
        top: 110,
        bottom: 170,
        left: 0,
        right: 800,
        width: 800,
        height: 60,
        x: 0,
        y: 110,
        toJSON: () => ({}),
      }) as DOMRect

    const scrollToMock = vi.fn(
      (options: number | ScrollToOptions | undefined, _y?: number) => {
        if (typeof options === 'object' && options?.top != null) {
          scrollContainer.scrollTop = options.top
        }
      },
    )
    scrollContainer.scrollTo = scrollToMock

    revealStore.setPendingChatSearchReveal({
      threadId: 'thread-3',
      messageId: 'edge-message',
      query: 'edge',
      nonce: '3',
    })

    await hookRuntime.flush()
    view = view.rerender({
      activeThreadId: 'thread-3',
      messages: [
        {
          id: 'edge-message',
          role: 'assistant',
          parts: [{ type: 'text', text: 'near top edge' }],
        },
      ],
      revealMessageBranch,
    })

    expect(scrollToMock).toHaveBeenCalledWith({
      top: 438,
      behavior: 'smooth',
    })
    expect(scrollIntoViewMock).not.toHaveBeenCalled()
    expect(view.result.disableInitialAlignment).toBe(true)
  })

  it('does not scroll when target is already comfortably inside padded viewport bounds', async () => {
    const revealMessageBranch = vi.fn(async () => true)
    const scrollIntoViewMock = vi.fn()

    let view = renderHook({
      activeThreadId: 'thread-4',
      messages: [
        {
          id: 'visible-message',
          role: 'assistant',
          parts: [{ type: 'text', text: 'already visible' }],
        },
      ],
      revealMessageBranch,
    })

    const scrollContainer = view.dom.scrollContainer
    const target = view.dom.messageElements.get('visible-message')
    if (!target) {
      throw new Error('Expected target message element to exist')
    }

    target.scrollIntoView = scrollIntoViewMock
    scrollContainer.clientHeight = 400
    scrollContainer.scrollHeight = 1600
    scrollContainer.scrollTop = 500
    scrollContainer.getBoundingClientRect = () =>
      ({
        top: 100,
        bottom: 500,
        left: 0,
        right: 800,
        width: 800,
        height: 400,
        x: 0,
        y: 100,
        toJSON: () => ({}),
      }) as DOMRect
    target.getBoundingClientRect = () =>
      ({
        top: 220,
        bottom: 280,
        left: 0,
        right: 800,
        width: 800,
        height: 60,
        x: 0,
        y: 220,
        toJSON: () => ({}),
      }) as DOMRect

    const scrollToMock = vi.fn()
    scrollContainer.scrollTo = scrollToMock

    revealStore.setPendingChatSearchReveal({
      threadId: 'thread-4',
      messageId: 'visible-message',
      query: 'visible',
      nonce: '4',
    })

    await hookRuntime.flush()
    view = view.rerender({
      activeThreadId: 'thread-4',
      messages: [
        {
          id: 'visible-message',
          role: 'assistant',
          parts: [{ type: 'text', text: 'already visible' }],
        },
      ],
      revealMessageBranch,
    })

    expect(scrollToMock).not.toHaveBeenCalled()
    expect(scrollIntoViewMock).not.toHaveBeenCalled()
    expect(view.result.disableInitialAlignment).toBe(true)
  })
})
