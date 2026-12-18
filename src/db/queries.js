import { pool } from '../config/db.js'

export async function findUserByEmail(email) {
  const result = await pool.query(
    'SELECT id, name, email, phone, email_verified AS "emailVerified", phone_verified AS "phoneVerified", account_status, password_hash, google_id, avatar, provider FROM users WHERE email = $1 LIMIT 1',
    [email.trim().toLowerCase()],
  )
  return result.rows[0] || null
}

export async function findUserById(id, sessionId) {
  const result = await pool.query(
    `SELECT id, name, email, phone, email_verified AS "emailVerified", phone_verified AS "phoneVerified",
            avatar, provider, account_status FROM users WHERE id = $1
     ${sessionId ? `AND EXISTS (
       SELECT 1 FROM user_sessions s WHERE s.id = $2 AND s.user_id = users.id
       AND s.revoked_at IS NULL AND s.expires_at > now()
     )` : ''}`,
    sessionId ? [id, sessionId] : [id],
  )
  return result.rows[0] || null
}

export async function updateUserProfile({ id, name, phone }) {
  const result = await pool.query(
    `UPDATE users SET name = $1, phone_verified = phone_verified AND phone IS NOT DISTINCT FROM $2, phone = $2 WHERE id = $3 AND account_status = 'active'
     RETURNING id, name, email, phone, email_verified AS "emailVerified", phone_verified AS "phoneVerified", account_status, avatar, provider`,
    [name, phone, id],
  )
  return result.rows[0] || null
}

export async function findUserByGoogleId(googleId) {
  const result = await pool.query(
    'SELECT id, name, email, phone, email_verified AS "emailVerified", phone_verified AS "phoneVerified", account_status, google_id, avatar, provider FROM users WHERE google_id = $1 LIMIT 1',
    [googleId],
  )
  return result.rows[0] || null
}

export async function createUser({ name, email, phone, passwordHash }) {
  const result = await pool.query(
    'INSERT INTO users (name, email, phone, password_hash, platform) VALUES ($1, $2, $3, $4, $5) RETURNING id, name, email, phone, email_verified AS "emailVerified", phone_verified AS "phoneVerified", account_status',
    [name, email.trim().toLowerCase(), phone, passwordHash, 'website'],
  )
  return result.rows[0]
}
export async function createGoogleUser({ name, email, googleId, avatar }) {
  const result = await pool.query(
    `INSERT INTO users (name, email, google_id, avatar, provider)
     VALUES ($1, $2, $3, $4, 'google')
     RETURNING id, name, email, phone, email_verified AS "emailVerified", phone_verified AS "phoneVerified", account_status, avatar, provider`,
    [name, email.toLowerCase(), googleId, avatar],
  )
  return result.rows[0]
}

export async function linkGoogleAccount({ userId, googleId, avatar }) {
  const result = await pool.query(
    `UPDATE users
     SET google_id = $2, avatar = COALESCE(avatar, $3)
     WHERE id = $1 AND google_id IS NULL AND account_status = 'active'
     RETURNING id, name, email, phone, email_verified AS "emailVerified", phone_verified AS "phoneVerified", account_status, avatar, provider`,
    [userId, googleId, avatar],
  )
  return result.rows[0]
}
