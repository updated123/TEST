'use client'

import { startTransition, useEffect, useState } from 'react'
import type { PluginConfig } from 'streamdown'
import { waitForPageSettled } from '@/lib/frontend/performance/page-settled'

const KATEX_STYLES_LINK_ID = 'streamdown-katex-styles'

let mathPluginPromise: Promise<typeof import('@streamdown/math')> | undefined
let mermaidPluginPromise:
  | Promise<typeof import('@streamdown/mermaid')>
  | undefined
let mathStylesHrefPromise: Promise<string> | undefined
let streamdownPluginsPromise: Promise<PluginConfig> | undefined
let cachedStreamdownPlugins: PluginConfig | undefined

const mermaidFencePattern = /(^|\n)```(?:\s*)mermaid(?:\s*\n|$)/i
const looseMermaidLabelPattern = /(^|\n)\s*mermaid\s*\n\s*(?:flowchart|graph|sequenceDiagram|classDiagram|stateDiagram|stateDiagram-v2|erDiagram|gantt|journey|gitGraph|pie|mindmap|timeline|quadrantChart|xychart-beta|block-beta|architecture-beta|C4Context)\b/i
const mermaidStartDirectivePattern = /^\s*(?:flowchart|graph|sequenceDiagram|classDiagram|stateDiagram|stateDiagram-v2|erDiagram|gantt|journey|gitGraph|pie|mindmap|timeline|quadrantChart|xychart-beta|block-beta|architecture-beta|C4Context)\b/i

export function containsMermaidFence(text: string | undefined): boolean {
  return Boolean(
    text &&
      (mermaidFencePattern.test(text) || looseMermaidLabelPattern.test(text)),
  )
}

export function normalizeLooseMermaidBlocks(text: string): string {
  if (!looseMermaidLabelPattern.test(text)) return text

  const lines = text.split(/\r?\n/)
  const output: string[] = []
  let index = 0

  while (index < lines.length) {
    const line = lines[index] ?? ''
    const nextLine = lines[index + 1] ?? ''

    if (
      line.trim().toLowerCase() === 'mermaid' &&
      mermaidStartDirectivePattern.test(nextLine)
    ) {
      output.push('```mermaid')
      index += 1

      while (index < lines.length) {
        const diagramLine = lines[index] ?? ''
        const hasDiagramContent = output.at(-1) !== '```mermaid'

        if (diagramLine.trim() === '' && hasDiagramContent) {
          output.push('```')
          output.push(diagramLine)
          index += 1
          break
        }

        if (/^\s{0,3}#{1,6}\s+\S/.test(diagramLine) && hasDiagramContent) {
          output.push('```')
          break
        }

        output.push(diagramLine)
        index += 1
      }

      if (output.at(-1) !== '```' && index >= lines.length) {
        output.push('```')
      }
      continue
    }

    output.push(line)
    index += 1
  }

  return output.join('\n')
}

async function ensureStylesheet(href: string): Promise<void> {
  if (typeof document === 'undefined') return

  const existingLink = document.getElementById(
    KATEX_STYLES_LINK_ID,
  ) as HTMLLinkElement | null
  if (existingLink) {
    if (existingLink.dataset.loaded === 'true') {
      return
    }

    await new Promise<void>((resolve, reject) => {
      existingLink.addEventListener(
        'load',
        () => {
          existingLink.dataset.loaded = 'true'
          resolve()
        },
        { once: true },
      )
      existingLink.addEventListener(
        'error',
        () => {
          reject(new Error('Failed to load KaTeX stylesheet'))
        },
        { once: true },
      )
    })
    return
  }

  const link = document.createElement('link')
  link.id = KATEX_STYLES_LINK_ID
  link.rel = 'stylesheet'
  link.href = href

  await new Promise<void>((resolve, reject) => {
    link.addEventListener(
      'load',
      () => {
        link.dataset.loaded = 'true'
        resolve()
      },
      { once: true },
    )
    link.addEventListener(
      'error',
      () => {
        reject(new Error('Failed to load KaTeX stylesheet'))
      },
      { once: true },
    )
    document.head.appendChild(link)
  })
}

function loadMathPlugin() {
  mathPluginPromise ??= import('@streamdown/math')
  return mathPluginPromise
}

function loadMathStylesHref() {
  mathStylesHrefPromise ??= import('./streamdown-math-styles').then(
    ({ katexStylesHref }) => katexStylesHref,
  )
  return mathStylesHrefPromise
}

function loadMermaidPlugin() {
  mermaidPluginPromise ??= import('@streamdown/mermaid')
  return mermaidPluginPromise
}

async function loadStreamdownPlugins(): Promise<PluginConfig> {
  if (cachedStreamdownPlugins) {
    return cachedStreamdownPlugins
  }

  streamdownPluginsPromise ??= (async () => {
    const [mathModule, mathStylesHref, mermaidModule] = await Promise.all([
      loadMathPlugin(),
      loadMathStylesHref(),
      loadMermaidPlugin(),
    ])

    await ensureStylesheet(mathStylesHref)

    cachedStreamdownPlugins = {
      math: mathModule.math,
      mermaid: mermaidModule.mermaid,
    }

    return cachedStreamdownPlugins
  })()

  return streamdownPluginsPromise
}

/**
 * Streamdown's optional plugins stay off the critical path by loading once
 * after the page has finished its initial work. Keeping this hook global and
 * shared avoids per-message syntax checks while still deferring the heavy
 * diagram/math stack until after first load.
 */
export function useStreamdownPlugins(input?: {
  eager?: boolean
}): PluginConfig | undefined {
  const [plugins, setPlugins] = useState<PluginConfig | undefined>(
    cachedStreamdownPlugins,
  )
  const eager = input?.eager === true

  useEffect(() => {
    if (cachedStreamdownPlugins) {
      setPlugins(cachedStreamdownPlugins)
      return
    }

    let cancelled = false

    const loadPlugins = eager
      ? loadStreamdownPlugins()
      : waitForPageSettled().then(() => loadStreamdownPlugins())

    void loadPlugins
      .then((nextPlugins) => {
        if (cancelled) return

        startTransition(() => {
          setPlugins(nextPlugins)
        })
      })
      .catch((error) => {
        if (cancelled) return
        console.error('Failed to load Streamdown plugins:', error)
      })

    return () => {
      cancelled = true
    }
  }, [eager])

  return plugins
}
