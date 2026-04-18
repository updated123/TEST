import { paraglideMiddleware } from './paraglide/server.js'
import handler from '@tanstack/react-start/server-entry'

/**
 * Middleware to normalize `www.` hosts back to the naked deployment domain.
 */
function wwwRedirectMiddleware(
  request: Request,
  next: () => Promise<Response>,
): Promise<Response> {
  const url = new URL(request.url)

  // Check if the host starts with 'www.'
  if (url.host.startsWith('www.')) {
    // Remove the 'www.' prefix
    const newHost = url.host.slice(4) // 'www.' is 4 characters
    url.host = newHost

    // Return a 301 permanent redirect to the new URL
    return Promise.resolve(Response.redirect(url.toString(), 301))
  }

  // Not a www request, continue to the next middleware/handler
  return next()
}

export default {
  fetch(request: Request): Promise<Response> {
    return wwwRedirectMiddleware(request, () =>
      paraglideMiddleware(request, () => handler.fetch(request)),
    )
  },
}
