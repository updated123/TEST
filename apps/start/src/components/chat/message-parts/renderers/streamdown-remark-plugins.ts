import { defaultRemarkPlugins } from 'streamdown'
import { inlineCitationRemarkPlugin } from './inline-citation-remark-plugin'

/**
 * Streamdown's default remark stack includes GitHub Flavored Markdown support.
 * Keep those defaults when adding chat-specific transforms so pipe tables,
 * task lists, and strikethrough continue to parse normally.
 *
 * The package exposes the defaults as a named record in this version, while
 * React Markdown expects a plugin list.
 */
export const chatStreamdownRemarkPlugins = [
  ...Object.values(defaultRemarkPlugins),
  inlineCitationRemarkPlugin,
]
