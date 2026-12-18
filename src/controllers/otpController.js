import { rejectInactive } from '../middlewares/authMiddleware.js'
import crypto from 'node:crypto'
import jwt from 'jsonwebtoken'
import { pool } from '../config/db.js'
import { env } from '../config/env.js'
import { normalizePhone, phoneMatchDigits, sendSmsOtp } from '../services/smsService.js'
import { rateAllowed } from '../utils/rateLimit.js'
import { verifyFirebasePhoneToken } from '../services/firebaseAdmin.js'

const PURPOSES = { signup: 'phone_signup', login: 'phone_login' }
const DEFAULT_SIGNUP_NAME = 'LemonTrip Traveller'
const GENERIC_SENT = 'If this number can be used, a verification code will be sent.'

const fail = (response, status, message, code) =>
  response.status(status).json({ success: false, error: { message, ...(code ? { code } : {}) } })

function createToken(user) {
  return jwt.sign({ id: user.id, email: user.email }, env.jwtSecret, { expiresIn: '7d' })
}

function hashCode(phone, purpose, code) {
  return crypto.createHmac('sha256', env.jwtSecret).update(`${phone}:${purpose}:${code}`).digest('hex')
}

function splitName(fullName) {
  const name = String(fullName || '').trim().replace(/\s+/g, ' ')
  const [firstName, ...rest] = name.split(' ')
  return { name, firstName, lastName: rest.join(' ') || null }
}

const SAFE_USER_COLUMNS = 'id, name, email, phone, avatar, provider, account_status'

function publicUser(row) {
  return { id: row.id, name: row.name, email: row.email || '', phone: row.phone || '', avatar: row.avatar, provider: row.provider }
}

async function findUserByPhone(runner, normalized) {
  const result = await runner.query(
    `SELECT ${SAFE_USER_COLUMNS} FROM users
     WHERE regexp_replace(phone, '\\D', '', 'g') = ANY($1::text[])
     ORDER BY created_at ASC LIMIT 1`,
    [phoneMatchDigits(normalized)],
  )
  return result.rows[0]
}

/** POST /api/v1/auth/otp/send  { phone, purpose: 'signup'|'login', name?, email? } */
export async function sendOtp(request, response, next) {
  try {
    const { phone, purpose: purposeInput, name, email } = request.body || {}
    if (!Object.hasOwn(PURPOSES, purposeInput)) return fail(response, 400, 'Invalid phone verification request.')
    const purpose = PURPOSES[purposeInput]

    let signupData = null
    if (purpose === 'phone_signup') {
      // Phone-only signup: the website no longer asks for a name. If one is
      // sent (e.g. by the app) it is still validated and used; otherwise a
      // default display name is stored and the user can edit it in their profile.
      const providedName = String(name || '').trim()
      if (providedName && (providedName.length < 2 || providedName.length > 100)) return fail(response, 400, 'Enter a valid name.')
      const names = splitName(providedName || DEFAULT_SIGNUP_NAME)
      const normalizedEmail = typeof email === 'string' ? email.trim().toLowerCase() : ''
      if (normalizedEmail && !/^\S+@\S+\.\S+$/.test(normalizedEmail)) return fail(response, 400, 'Enter a valid email address.')
      if (normalizedEmail) {
        const existing = await pool.query('SELECT 1 FROM users WHERE lower(email) = $1 LIMIT 1', [normalizedEmail])
        if (existing.rowCount) return fail(response, 409, 'Email is already registered. Please sign in instead.')
      }
      signupData = { ...names, email: normalizedEmail || null }
    }

    let normalized
    try { normalized = normalizePhone(phone) } catch (error) { return fail(response, 400, error.message) }
    const phoneE164 = normalized.e164

    if (!rateAllowed(`otp-send:${request.ip}:${phoneE164}`, 5, 3_600_000)) {
      return fail(response, 429, 'Too many code requests. Try again later.')
    }

    // Same anti-enumeration behaviour as the app: respond identically whether or
    // not a code was actually sent.
    const found = await findUserByPhone(pool, normalized)
    if ((purpose === 'phone_signup' && found) || (purpose === 'phone_login' && (!found || found.account_status === 'disabled'))) {
      return response.status(202).json({ success: true, data: { message: GENERIC_SENT } })
    }

    const recent = await pool.query(
      `SELECT count(*)::int AS count, max(last_sent_at) AS last_sent_at
       FROM otp_verifications WHERE phone = $1 AND purpose = $2 AND last_sent_at > now() - interval '1 hour'`,
      [phoneE164, purpose],
    )
    if ((recent.rows[0]?.count ?? 0) >= 3) return fail(response, 429, 'Code resend limit reached. Try again later.')
    const lastSent = recent.rows[0]?.last_sent_at
    if (lastSent && Date.now() - new Date(lastSent).getTime() < 60_000) return fail(response, 429, 'Wait a minute before requesting another code.')

    await pool.query('UPDATE otp_verifications SET consumed_at = now() WHERE phone = $1 AND purpose = $2 AND consumed_at IS NULL', [phoneE164, purpose])
    const code = String(crypto.randomInt(100_000, 1_000_000))
    const codeHash = hashCode(phoneE164, purpose, code)
    await pool.query(
      `INSERT INTO otp_verifications (phone, purpose, platform, code_hash, signup_data, expires_at)
       VALUES ($1, $2, 'website', $3, $4, now() + interval '5 minutes')`,
      [phoneE164, purpose, codeHash, signupData],
    )

    try {
      await sendSmsOtp(phoneE164, code)
    } catch (error) {
      await pool.query('UPDATE otp_verifications SET consumed_at = now() WHERE phone = $1 AND purpose = $2 AND platform = $3 AND code_hash = $4', [phoneE164, purpose, 'website', codeHash])
      if (error.code === 'OTP_PROVIDER_NOT_CONFIGURED') return fail(response, 503, 'Phone verification is not configured. Contact support.')
      return fail(response, 502, 'The verification message could not be sent. Try again later.')
    }
    return response.status(202).json({ success: true, data: { message: GENERIC_SENT } })
  } catch (error) {
    return next(error)
  }
}

/** POST /api/v1/auth/otp/verify  { phone, code, purpose } -> { user, token } */
export async function verifyOtp(request, response, next) {
  const { phone, code, purpose: purposeInput } = request.body || {}
  if (!Object.hasOwn(PURPOSES, purposeInput) || !/^\d{6}$/.test(String(code || ''))) return fail(response, 400, 'Invalid verification code.')
  const purpose = PURPOSES[purposeInput]

  let normalized
  try { normalized = normalizePhone(phone) } catch { return fail(response, 400, 'Invalid verification request.') }
  const phoneE164 = normalized.e164
  if (!rateAllowed(`otp-verify:${request.ip}:${phoneE164}`, 10, 3_600_000)) {
    return fail(response, 429, 'Too many verification attempts. Try again later.')
  }

  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    const result = await client.query(
      `SELECT id, code_hash, signup_data, attempts, expires_at FROM otp_verifications
       WHERE phone = $1 AND purpose = $2 AND platform = 'website' AND consumed_at IS NULL
       ORDER BY created_at DESC LIMIT 1 FOR UPDATE`,
      [phoneE164, purpose],
    )
    const challenge = result.rows[0]
    if (!challenge) { await client.query('ROLLBACK'); return fail(response, 400, 'The code is invalid or expired. Request a new code.') }
    if (new Date(challenge.expires_at).getTime() <= Date.now()) {
      await client.query('UPDATE otp_verifications SET consumed_at = now() WHERE id = $1', [challenge.id])
      await client.query('COMMIT')
      return fail(response, 400, 'The code has expired. Request a new code.')
    }
    if (challenge.attempts >= 5) {
      await client.query('UPDATE otp_verifications SET consumed_at = now() WHERE id = $1', [challenge.id])
      await client.query('COMMIT')
      return fail(response, 429, 'Too many incorrect codes. Request a new code.')
    }
    await client.query('UPDATE otp_verifications SET attempts = attempts + 1 WHERE id = $1', [challenge.id])

    const supplied = Buffer.from(hashCode(phoneE164, purpose, code), 'hex')
    const expected = Buffer.from(challenge.code_hash, 'hex')
    if (supplied.length !== expected.length || !crypto.timingSafeEqual(supplied, expected)) {
      await client.query('COMMIT')
      return fail(response, 400, 'The code is incorrect.')
    }
    await client.query('UPDATE otp_verifications SET consumed_at = now() WHERE id = $1', [challenge.id])

    let user
    if (purpose === 'phone_signup') {
      const data = challenge.signup_data
      if (!data || typeof data.name !== 'string' || typeof data.firstName !== 'string') {
        await client.query('ROLLBACK')
        return fail(response, 400, 'This signup could not be completed. Start again.')
      }
      // Re-check inside the transaction: the number may have been registered meanwhile.
      if (await findUserByPhone(client, normalized)) {
        await client.query('ROLLBACK')
        return fail(response, 409, 'An account with those details already exists. Please sign in.')
      }
      const inserted = await client.query(
        `INSERT INTO users (name, first_name, last_name, email, phone, password_hash, email_verified, phone_verified, account_status, platform)
         VALUES ($1, $2, $3, $4, $5, NULL, false, true, 'active', 'website')
         RETURNING ${SAFE_USER_COLUMNS}`,
        [data.name, data.firstName, data.lastName ?? null, data.email ?? null, phoneE164],
      )
      user = inserted.rows[0]
    } else {
      user = await findUserByPhone(client, normalized)
      if (user && user.account_status !== 'active') {
        await client.query('ROLLBACK')
        return rejectInactive(response, user.account_status)
      }
      if (!user) {
        await client.query('ROLLBACK')
        return fail(response, 400, 'The code is invalid or expired. Request a new code.')
      }
      // Passing the OTP proves ownership of the number: mark it verified and
      // store it in the canonical E.164 form so the app matches it too.
      await client.query('UPDATE users SET phone = $1, phone_verified = true, platform = $2, updated_at = now() WHERE id = $3', [phoneE164, 'website', user.id])
      user.phone = phoneE164
    }

    await client.query('COMMIT')
    return response.json({ success: true, data: { user: publicUser(user), token: createToken(user) } })
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {})
    if (error?.code === '23505') return fail(response, 409, 'An account with those details already exists.')
    return next(error)
  } finally {
    client.release()
  }
}

/**
 * POST /api/v1/auth/phone/check  { phone, purpose }
 * Called BEFORE Firebase sends an SMS, so a login for an unknown number (or a
 * signup for an already-registered one) fails without spending an SMS.
 */
export async function checkPhone(request, response, next) {
  try {
    const { phone, purpose: purposeInput } = request.body || {}
    if (!Object.hasOwn(PURPOSES, purposeInput)) return fail(response, 400, 'Invalid phone number.')
    if (!rateAllowed(`phone-check:${request.ip}`, 30, 900_000)) return fail(response, 429, 'Too many attempts. Try again later.')
    let normalized
    try { normalized = normalizePhone(phone) } catch (error) { return fail(response, 400, error.message) }
    const user = await findUserByPhone(pool, normalized)
    if (purposeInput === 'login' && (!user || user.account_status !== 'active')) {
      return fail(response, 404, 'No account found for this number. Create an account first.', 'PHONE_ACCOUNT_NOT_FOUND')
    }
    if (purposeInput === 'signup' && user) {
      return fail(response, 409, 'An account with this number already exists. Sign in instead.', 'PHONE_ACCOUNT_EXISTS')
    }
    return response.json({ success: true, data: { allowed: true } })
  } catch (error) {
    return next(error)
  }
}

/**
 * POST /api/v1/auth/firebase/phone  { idToken, purpose, name?, email? } -> { user, token }
 * The browser verified the SMS code with Firebase; we trust only the ID token.
 */
export async function firebasePhoneAuth(request, response, next) {
  const { idToken, purpose: purposeInput, name, email } = request.body || {}
  if (typeof idToken !== 'string' || idToken.length < 20 || idToken.length > 10_000 || !Object.hasOwn(PURPOSES, purposeInput)) {
    return fail(response, 400, 'Invalid phone sign-in request.')
  }
  if (!rateAllowed(`firebase-phone:${request.ip}`, 20, 900_000)) return fail(response, 429, 'Too many attempts. Try again later.')

  try {
    const identity = await verifyFirebasePhoneToken(idToken)
    const normalized = normalizePhone(identity.phone)
    const phoneE164 = normalized.e164
    let user = await findUserByPhone(pool, normalized)

    if (purposeInput === 'login') {
      if (user && user.account_status !== 'active') return rejectInactive(response, user.account_status)
      if (!user) {
        return fail(response, 404, 'No account found for this number. Create an account first.', 'PHONE_ACCOUNT_NOT_FOUND')
      }
      await pool.query('UPDATE users SET phone = $1, phone_verified = true, platform = $2, updated_at = now() WHERE id = $3', [phoneE164, 'website', user.id])
      user.phone = phoneE164
    } else {
      if (user) return fail(response, 409, 'An account with this number already exists. Sign in instead.', 'PHONE_ACCOUNT_EXISTS')
      const providedName = String(name || '').trim()
      if (providedName && (providedName.length < 2 || providedName.length > 100)) return fail(response, 400, 'Enter a valid name.')
      const names = splitName(providedName || DEFAULT_SIGNUP_NAME)
      const normalizedEmail = typeof email === 'string' ? email.trim().toLowerCase() : ''
      if (normalizedEmail && !/^\S+@\S+\.\S+$/.test(normalizedEmail)) return fail(response, 400, 'Enter a valid email address.')
      const inserted = await pool.query(
        `INSERT INTO users (name, first_name, last_name, email, phone, password_hash, email_verified, phone_verified, account_status, platform)
         VALUES ($1, $2, $3, $4, $5, NULL, false, true, 'active', 'website')
         RETURNING ${SAFE_USER_COLUMNS}`,
        [names.name, names.firstName, names.lastName, normalizedEmail || null, phoneE164],
      )
      user = inserted.rows[0]
    }
    return response.json({ success: true, data: { user: publicUser(user), token: createToken(user) } })
  } catch (error) {
    if (error?.code === 'FIREBASE_PROVIDER_NOT_CONFIGURED') return fail(response, 503, 'Phone sign-in is not configured.')
    if (error?.code === '23505') return fail(response, 409, 'An account with those details already exists.')
    if (error?.status === 400) return fail(response, 400, error.message)
    if (error?.code?.startsWith?.('auth/') || error?.code === 'FIREBASE_NOT_PHONE_IDENTITY') {
      return fail(response, 400, 'Phone verification token is invalid or expired.')
    }
    return next(error)
  }
}