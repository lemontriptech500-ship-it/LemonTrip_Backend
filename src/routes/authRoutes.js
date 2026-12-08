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

export default router