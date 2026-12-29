import assert from 'node:assert/strict'
import test from 'node:test'
import { createClient } from '@libsql/client'
import {
  INITIAL_EMPLOYEES,
  hashEmployeePassword,
  seedEmployeeAccounts,
} from './employeeAccounts.js'

function wrapClient(client) {
  const makeExecutor = (target) => ({
    async execute(sql, args = []) {
      return target.execute({ sql, args })
    },
    async get(sql, args = []) {
      const result = await target.execute({ sql, args })
      return result.rows.length > 0 ? { ...result.rows[0] } : undefined
    },
    async all(sql, args = []) {
      const result = await target.execute({ sql, args })
      return result.rows.map((row) => ({ ...row }))
    },
    async run(sql, args = []) {
      const result = await target.execute({ sql, args })
      return { changes: Number(result.rowsAffected ?? 0) }
    },
  })
  return {
    ...makeExecutor(client),
    async transaction(callback) {
      const tx = await client.transaction('write')
      try {
        const result = await callback(makeExecutor(tx))
        await tx.commit()
        return result
      } catch (error) {
        await tx.rollback().catch(() => {})
        throw error
      } finally {
        tx.close()
      }
    },
    close() {
      client.close()
    },
  }
}

async function createDatabase() {
  const client = createClient({ url: ':memory:' })
  await client.batch(
    [
      `CREATE TABLE employees (
        id TEXT PRIMARY KEY,
        auth_subject TEXT NOT NULL UNIQUE,
        name TEXT NOT NULL,
        email TEXT NOT NULL COLLATE NOCASE UNIQUE,
        role TEXT NOT NULL CHECK (role IN ('Admin', 'Employee')),
        is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
        created_by_admin_id TEXT REFERENCES employees(id) ON DELETE SET NULL,
        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
      )`,
      `CREATE TABLE employee_credentials (
        employee_email TEXT PRIMARY KEY COLLATE NOCASE
          REFERENCES employees(email) ON UPDATE CASCADE ON DELETE CASCADE,
        password_salt TEXT NOT NULL,
        password_hash TEXT NOT NULL,
        updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
      )`,
      `CREATE TABLE schema_migrations (
        name TEXT PRIMARY KEY,
        applied_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
      )`,
    ].map((sql) => ({ sql, args: [] })),
    'write',
  )
  return wrapClient(client)
}

test('initial account migration preserves stored hashes and is idempotent', async () => {
  const db = await createDatabase()
  try {
    await db.run(
      `INSERT INTO employees (id, auth_subject, name, email, role)
      VALUES (?, ?, ?, ?, ?)`,
      [
        'existing-nilesh',
        'existing-nilesh-subject',
        'Old Nilesh name',
        'nileshs@s-stechnologies.com',
        'Admin',
      ],
    )
    await db.run(
      'INSERT INTO employee_credentials (employee_email, password_salt, password_hash) VALUES (?, ?, ?)',
      ['nileshs@s-stechnologies.com', 'kept-salt', 'kept-hash'],
    )
    await db.run(
      `INSERT INTO employees (id, auth_subject, name, email, role)
      VALUES (?, ?, ?, ?, ?)`,
      [
        'existing-sachin',
        'existing-sachin-subject',
        'Sachin',
        'sachin@s-stechnologies.com',
        'Employee',
      ],
    )
    await db.run(
      'INSERT INTO employee_credentials (employee_email, password_salt, password_hash) VALUES (?, ?, ?)',
      ['sachin@s-stechnologies.com', 'sachin-salt', 'sachin-hash'],
    )

    const configuredAccounts = [
      {
        name: 'Nilesh',
        email: 'nileshs@s-stechnologies.com',
        password: 'not-used-for-existing-hash',
        role: 'Admin',
      },
      {
        name: 'Sachin',
        email: 'sachin@s-stechnologies.com',
        password: 'not-used-for-existing-hash',
        role: 'Employee',
      },
      {
        name: 'Legacy employee',
        email: 'legacy@example.com',
        password: 'migrate-this-legacy-password',
        role: 'Employee',
      },
    ]
    await seedEmployeeAccounts(db, configuredAccounts)

    assert.equal(INITIAL_EMPLOYEES.filter((user) => user.role === 'Admin').length, 8)
    assert.equal(INITIAL_EMPLOYEES.filter((user) => user.role === 'Employee').length, 4)
    const countRow = await db.get(
      `SELECT COUNT(*) AS count FROM employees
      WHERE email IN (${INITIAL_EMPLOYEES.map(() => '?').join(',')})`,
      INITIAL_EMPLOYEES.map((user) => user.email),
    )
    assert.equal(Number(countRow.count), 12)

    const originalNileshHash = await db.get(
      `SELECT password_salt AS salt, password_hash AS hash
      FROM employee_credentials WHERE employee_email = ?`,
      ['nileshs@s-stechnologies.com'],
    )
    assert.equal(originalNileshHash.salt, 'kept-salt')
    assert.equal(originalNileshHash.hash, 'kept-hash')

    const sachinRow = await db.get(
      'SELECT role FROM employees WHERE email = ?',
      ['sachin@s-stechnologies.com'],
    )
    assert.equal(sachinRow.role, 'Admin')

    const accountsRow = await db.get(
      'SELECT is_active AS active FROM employees WHERE email = ?',
      ['accounts@s-stechnologies.com'],
    )
    assert.equal(Number(accountsRow.active), 0)

    assert.equal(
      await db.get(
        'SELECT 1 AS ok FROM employee_credentials WHERE employee_email = ?',
        ['accounts@s-stechnologies.com'],
      ),
      undefined,
    )

    const importedHash = await db.get(
      `SELECT password_salt AS salt, password_hash AS hash
      FROM employee_credentials WHERE employee_email = ?`,
      ['legacy@example.com'],
    )
    assert.equal(importedHash.salt.length, 32)
    assert.equal(importedHash.hash.length, 128)

    await seedEmployeeAccounts(db, [
      { ...configuredAccounts[2], password: 'changed-on-a-later-startup' },
    ])
    assert.equal(Number((await db.get('SELECT COUNT(*) AS count FROM employees')).count), 13)

    const preservedNileshHash = await db.get(
      `SELECT password_salt AS salt, password_hash AS hash
      FROM employee_credentials WHERE employee_email = ?`,
      ['nileshs@s-stechnologies.com'],
    )
    assert.equal(preservedNileshHash.salt, originalNileshHash.salt)
    assert.equal(preservedNileshHash.hash, originalNileshHash.hash)

    const preservedLegacyHash = await db.get(
      `SELECT password_salt AS salt, password_hash AS hash
      FROM employee_credentials WHERE employee_email = ?`,
      ['legacy@example.com'],
    )
    assert.equal(preservedLegacyHash.salt, importedHash.salt)
    assert.equal(preservedLegacyHash.hash, importedHash.hash)
  } finally {
    db.close()
  }
})

test('new passwords use salted scrypt hashes', () => {
  const first = hashEmployeePassword('a-strong-password')
  const second = hashEmployeePassword('a-strong-password')
  assert.equal(first.salt.length, 32)
  assert.equal(first.hash.length, 128)
  assert.notEqual(first.salt, second.salt)
  assert.notEqual(first.hash, second.hash)
})
