import { Streamdown } from 'streamdown'
import {
  streamdownStaticComponents,
  streamdownStreamingComponents,
} from './streamdown-components'
import type {
  AssistantPartRenderContext,
  AssistantPartRenderer,
} from '../types'
import {
  containsMermaidFence,
  normalizeLooseMermaidBlocks,
  useStreamdownPlugins,
} from './use-streamdown-plugins'
import { chatStreamdownRemarkPlugins } from './streamdown-remark-plugins'

function AssistantTextPart({
  isMessageStreaming,
  text,
}: {
  isMessageStreaming: boolean
  text: string
}) {
  const normalizedText = normalizeLooseMermaidBlocks(text)
  const streamdownPlugins = useStreamdownPlugins({
    eager: containsMermaidFence(normalizedText),
  })

  return (
    <Streamdown
      plugins={streamdownPlugins}
      controls={false}
      isAnimating={isMessageStreaming}
      mode={isMessageStreaming ? 'streaming' : 'static'}
      remarkPlugins={chatStreamdownRemarkPlugins}
      components={
        isMessageStreaming
          ? streamdownStreamingComponents
          : streamdownStaticComponents
      }
      className="chat-streamdown min-w-0 max-w-full break-words [&>*:first-child]:mt-0 [&>*:last-child]:mb-0"
    >
      {normalizedText || '\u00a0'}
    </Streamdown>
  )
}

function renderTextPart({
  part,
  isMessageStreaming,
}: AssistantPartRenderContext) {
  if (part.type !== 'text') return null

  return (
    <AssistantTextPart
      isMessageStreaming={isMessageStreaming}
      text={part.text}
    />
  )
}

function renderStepBoundary({ part, index }: AssistantPartRenderContext) {
  if (part.type !== 'step-start') return null
  if (index === 0) return null

  return (
    <div className="my-2">
      <hr className="border-border-faint/70 border-t" />
    </div>
  )
}

/**
 * Ordered assistant part registry.
 * First matching renderer wins, so specific renderers should come before generic
 * fallbacks as this registry grows.
 */
export const assistantPartRenderers: readonly AssistantPartRenderer[] = [
  {
    id: 'step-boundary',
    match: (part) => part.type === 'step-start',
    render: renderStepBoundary,
  },
  {
    id: 'text',
    match: (part) => part.type === 'text',
    render: renderTextPart,
  },
]
