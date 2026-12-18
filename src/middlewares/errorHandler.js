export function notFoundHandler(request, response) {
  response.status(404).json({
    success: false,
    error: { message: `Route not found: ${request.method} ${request.originalUrl}` },
  })
}

export function errorHandler(error, request, response, next) {
  // Body parser exceptions can contain the original verification token.
  if (/^\/api\/v1\/auth\/email\/verify\/?$/i.test(request.path)) {
    const malformed = error instanceof SyntaxError
    return response.status(malformed ? 400 : 500).json({
      success: false, error: { message: malformed ? 'Invalid verification request.' : 'Verification temporarily unavailable.' },
    })
  }
  console.error(error)
  if (response.headersSent) return next(error)

  response.status(error.status || 500).json({
    success: false,
    error: {
      message: error.status ? error.message : 'Internal server error',
    },
  })
}
