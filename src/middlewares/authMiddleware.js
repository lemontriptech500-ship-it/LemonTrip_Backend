import jwt from 'jsonwebtoken'
import { env } from '../config/env.js'
import { findUserById } from '../db/queries.js'

export function rejectInactive(response, status) {
  const pending = status === 'pending'
  return response.status(403).json({
    success: false,
    error: {
      code: pending ? 'ACCOUNT_PENDING' : 'ACCOUNT_DISABLED',
      message: pending ? 'Verify your email before signing in.' : 'This account is unavailable. Contact support.',
    },
  })
}

// Admin package requests traverse both mounted admin routers.
const validated = new WeakSet()

export function authenticate(optional) {
  return async (request, response, next) => {
    if (validated.has(request)) return next()
    const header = request.headers.authorization
    const token = header?.startsWith('Bearer ') && header.slice(7)
    const unauthorized = message => optional ? next() : response.status(401).json({ success: false, error: { message } })
    request.user = null
    if (!token) return unauthorized('Authentication required')
    let payload
    try {
      payload = jwt.verify(token, env.jwtSecret)
    } catch {
      return unauthorized('Invalid or expired token')
    }
    const id = payload?.id ?? payload?.sub
    if (!id || typeof id !== 'string' || (payload.sid !== undefined && (!payload.sid || typeof payload.sid !== 'string'))) {
      return unauthorized('Invalid token')
    }
    try {
      const account = await findUserById(id, payload.sid)
      if (!account) return unauthorized('Account or session unavailable')
      if (account.account_status !== 'active') return optional ? next() : rejectInactive(response, account.account_status)
      request.user = account
      validated.add(request)
      return next()
    } catch (error) {
      return next(error)
    }
  }
}

export const requireAuth = authenticate(false)

export function requireAdmin(request, response, next) {
  // requireAuth supplies the current database record, never JWT profile claims.
  const account = request.user
  const email = account?.email?.trim().toLowerCase()
  if (!validated.has(request) || !account?.id || account.account_status !== 'active' || account.emailVerified !== true ||
      !email || !env.adminPanelEmails.includes(email)) {
    return response.status(403).json({ success: false, error: { message: 'Administrator access required' } })
  }
  return next()
}