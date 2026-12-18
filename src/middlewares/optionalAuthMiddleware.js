import { authenticate } from './authMiddleware.js'

export const optionalAuth = authenticate(true)