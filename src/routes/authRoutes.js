import { consumeVerification, issueVerification, verificationPage } from '../services/emailVerification.js'
import { Router } from 'express'
import { forgotPassword, googleAuth, googleAuthConfig, login, me, register, resetPassword, updateProfile } from '../controllers/authController.js'
import { checkPhone, firebasePhoneAuth, sendOtp, verifyOtp } from '../controllers/otpController.js'
import { requireAuth } from '../middlewares/authMiddleware.js'

const router = Router()

router.post('/register', register)
router.post('/login', login)
router.post('/otp/send', sendOtp)
router.post('/otp/verify', verifyOtp)
router.post('/phone/check', checkPhone) 
router.post('/firebase/phone', firebasePhoneAuth)
router.get('/google/config', googleAuthConfig)
router.post('/google', googleAuth)
router.post('/forgot-password', forgotPassword)
router.post('/reset-password', resetPassword)
router.get('/me', requireAuth, me)
router.patch('/me', requireAuth, updateProfile)

router.post('/email/send', requireAuth, async (request, response) => {
  try {
    const status = await issueVerification(request.user.id, 'website')
    if (status === 'limited') return response.status(429).json({ success: false, error: { message: 'Please wait a minute between requests. You can send three emails per hour.' } })
    return response.json({ success: true, data: { sent: status === 'sent' } })
  } catch {
    return response.status(503).json({ success: false, error: { message: 'Email delivery failed. Please retry in a minute.' } })
  }
})

// Keep unsupported GETs out of the JSON 404 handler that echoes request URLs.
router.get('/email/verify', (_request, response) => {
  response.set({ 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' })
  try {
    return response.redirect(303, verificationPage().href)
  } catch {
    return response.status(503).type('text').send('LemonTrip email verification is temporarily unavailable.')
  }
})

router.post('/email/verify', async (request, response, next) => {
  try {
    const user = await consumeVerification(request.body?.token)
    if (!user) return response.status(400).json({ success: false, error: { message: 'This verification link is invalid, expired or already used.' } })
    return response.json({ success: true, data: { verified: true } })
  } catch (error) { return next(error) }
})

export default router