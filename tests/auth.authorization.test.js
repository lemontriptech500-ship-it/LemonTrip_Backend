import { test } from 'node:test'
import assert from 'node:assert/strict'
import express from 'express'
import jwt from 'jsonwebtoken'
import { createHmac } from 'node:crypto'
import bcrypt from 'bcryptjs'
import request from 'supertest'
import app from '../src/app.js'
import { pool } from '../src/config/db.js'
import { env } from '../src/config/env.js'
import { googleAuthService } from '../src/services/googleAuthService.js'
import { requireAuth, requireAdmin } from '../src/middlewares/authMiddleware.js'
import { optionalAuth } from '../src/middlewares/optionalAuthMiddleware.js'

const routes = express()
routes.get('/admin', requireAuth, requireAdmin, requireAuth, requireAdmin, (_, res) => res.sendStatus(204))
routes.get('/optional', optionalAuth, (req, res) => res.json({ authenticated: !!req.user }))
routes.use((_err, _req, res, _next) => res.sendStatus(503))
const id = 'fixture-id'
const listed = 'listed@example.invalid'
const ordinary = 'ordinary@example.invalid'
const bearer = (email = listed) => 'Bearer ' + jwt.sign({ id, email }, env.jwtSecret, { expiresIn: '1h' })

for (const [label, status, verified, email, claim, expected] of [
  ['verified administrator with old claim', 'active', true, listed, ordinary, 204],
  ['unverified administrator', 'active', false, listed, listed, 403],
  ['verified non-administrator', 'active', true, ordinary, ordinary, 403],
  ['stale administrator JWT email', 'active', true, ordinary, listed, 403],
  ['disabled administrator', 'disabled', true, listed, listed, 403],
  ['pending administrator', 'pending', true, listed, listed, 403],
]) {
  test('admin authorization checks current record for ' + label, async t => {
    const original = env.adminPanelEmails
    env.adminPanelEmails = [listed]
    t.after(() => { env.adminPanelEmails = original })
    const lookup = t.mock.method(pool, 'query', async () => ({
      rows: [{ id, email, emailVerified: verified, account_status: status }],
    }))
    await request(routes).get('/admin').set('Authorization', bearer(claim)).expect(expected)
    assert.equal(lookup.mock.callCount(), 1)
  })
}

for (const status of ['pending', 'disabled']) {
  test(status + ' cannot authenticate with password, Google or an existing web JWT', async t => {
    const password = 'test-password'
    const row = { id, email: ordinary, account_status: status, password_hash: await bcrypt.hash(password, 4) }
    t.mock.method(pool, 'query', async sql => {
      assert.match(sql, /^SELECT/)
      return { rows: [row] }
    })
    t.mock.method(googleAuthService, 'verifyIdToken', async () => ({ email: ordinary, googleId: 'fixture' }))
    for (const call of [
      request(app).post('/api/v1/auth/login').send({ email: ordinary, password }),
      request(app).post('/api/v1/auth/google').send({ idToken: 'valid-google-id-token', mode: 'signin' }),
      request(app).get('/api/v1/auth/me').set('Authorization', bearer()),
    ]) {
      const result = await call
      assert.equal(result.status, 403)
      assert.equal(result.body.error.code, 'ACCOUNT_' + status.toUpperCase())
      assert.equal(result.body.data, undefined)
    }
    await request(routes).get('/optional').set('Authorization', bearer()).expect(200, { authenticated: false })
  })
}

test('lookup failure does not authorize protected or optional identities', async t => {
  t.mock.method(pool, 'query', async () => { throw new Error('Unavailable') })
  for (const path of ['/admin', '/optional']) {
    await request(routes).get(path).set('Authorization', bearer()).expect(503)
  }
})

test('verified Google identity cannot link a pending password account before activation', async t => {
  t.mock.method(googleAuthService, 'verifyIdToken', async () => ({ email: ordinary, googleId: 'fixture' }))
  t.mock.method(pool, 'query', async sql => {
    assert.match(sql, /^SELECT/)
    return { rows: sql.includes('WHERE email') ? [{ id, email: ordinary, account_status: 'pending' }] : [] }
  })
  const result = await request(app).post('/api/v1/auth/google').send({ idToken: 'valid-google-id-token', mode: 'signin' })
  assert.equal(result.status, 403)
  assert.equal(result.body.error.code, 'ACCOUNT_PENDING')
})

test('a valid phone challenge cannot sign in a disabled account', async t => {
  const phone = '+14155552671'
  const code = '123456'
  const code_hash = createHmac('sha256', env.jwtSecret).update(`${phone}:phone_login:${code}`).digest('hex')
  t.mock.method(pool, 'connect', async () => ({
    release() {},
    async query(sql) {
      if (sql.includes('FROM otp_verifications')) return { rows: [{ id, code_hash, attempts: 0, expires_at: new Date(Date.now() + 60000) }] }
      if (sql.includes('FROM users')) return { rows: [{ id, account_status: 'disabled' }] }
      assert.doesNotMatch(sql, /UPDATE users/)
      return { rows: [] }
    },
  }))
  const result = await request(app).post('/api/v1/auth/otp/verify').send({ phone, code, purpose: 'login' })
  assert.equal(result.status, 403)
  assert.equal(result.body.error.code, 'ACCOUNT_DISABLED')
})
