import { pool } from '../src/config/db.js'
import { env } from '../src/config/env.js'

// Never consult a configured administrator or a live database during tests.
export function mockAdmin(t, operation = () => { throw new Error('Unexpected query') }) {
  const saved = env.adminPanelEmails
  env.adminPanelEmails = ['fixture@example.invalid']
  t.after(() => { env.adminPanelEmails = saved })
  t.mock.method(pool, 'query', async (sql, values) => {
    if (!sql.includes('account_status FROM users WHERE id')) return operation(sql, values)
    const id = values[0]
    const email = id === 'admin-1' ? env.adminPanelEmails[0] : 'ordinary@example.invalid'
    return { rows: [{ id, email, emailVerified: true, account_status: 'active' }] }
  })
}