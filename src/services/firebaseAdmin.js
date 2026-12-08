import { cert, getApps, initializeApp } from 'firebase-admin/app'
import { getAuth } from 'firebase-admin/auth'

/**
 * Verifies a Firebase phone-auth ID token (same Firebase project as the
 * mobile app) and returns the phone number Firebase verified by SMS.
 */
export async function verifyFirebasePhoneToken(idToken) {
  const { FIREBASE_PROJECT_ID, FIREBASE_CLIENT_EMAIL, FIREBASE_PRIVATE_KEY } = process.env
  if (!FIREBASE_PROJECT_ID || !FIREBASE_CLIENT_EMAIL || !FIREBASE_PRIVATE_KEY) {
    const error = new Error('FIREBASE_PROVIDER_NOT_CONFIGURED')
    error.code = 'FIREBASE_PROVIDER_NOT_CONFIGURED'
    throw error
  }
  if (!getApps().length) {
    initializeApp({
      credential: cert({
        projectId: FIREBASE_PROJECT_ID,
        clientEmail: FIREBASE_CLIENT_EMAIL,
        privateKey: FIREBASE_PRIVATE_KEY.replace(/\\n/g, '\n'),
      }),
    })
  }
  const decoded = await getAuth().verifyIdToken(idToken)
  if (decoded.firebase?.sign_in_provider !== 'phone' || !decoded.phone_number) {
    const error = new Error('FIREBASE_NOT_PHONE_IDENTITY')
    error.code = 'FIREBASE_NOT_PHONE_IDENTITY'
    throw error
  }
  return { uid: decoded.uid, phone: decoded.phone_number }
}
