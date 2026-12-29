import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import {
  INITIAL_EMPLOYEES,
  hashEmployeePassword,
  seedEmployeeAccounts,
} from './employeeAccounts.js'

function createDatabase() {
  const db = new DatabaseSync(':memory:')
  db.exec(`
    PRAGMA foreign_keys = ON;
    CREATE TABLE employees (
      id TEXT PRIMARY KEY,
      auth_subject TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      email TEXT NOT NULL COLLATE NOCASE UNIQUE,
      role TEXT NOT NULL CHECK (role IN ('Admin', 'Employee')),
      is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
      created_by_admin_id TEXT REFERENCES employees(id) ON DELETE SET NULL,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE employee_credentials (
      employee_email TEXT PRIMARY KEY COLLATE NOCASE
        REFERENCES employees(email) ON UPDATE CASCADE ON DELETE CASCADE,
      password_salt TEXT NOT NULL,
      password_hash TEXT NOT NULL,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE schema_migrations (
      name TEXT PRIMARY KEY,
      applied_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
  `)
  return db
}

test('initial account migration preserves stored hashes and is idempotent', () => {
  const db = createDatabase()
  try {
    const insertEmployee = db.prepare(`
      INSERT INTO employees (id, auth_subject, name, email, role)
      VALUES (?, ?, ?, ?, ?)
    `)
    const insertCredential = db.prepare(`
      INSERT INTO employee_credentials (employee_email, password_salt, password_hash)
      VALUES (?, ?, ?)
    `)
    insertEmployee.run(
      'existing-nilesh',
      'existing-nilesh-subject',
      'Old Nilesh name',
      'nileshs@s-stechnologies.com',
      'Admin',
    )
    insertCredential.run('nileshs@s-stechnologies.com', 'kept-salt', 'kept-hash')
    insertEmployee.run(
      'existing-sachin',
      'existing-sachin-subject',
      'Sachin',
      'sachin@s-stechnologies.com',
      'Employee',
    )
    insertCredential.run('sachin@s-stechnologies.com', 'sachin-salt', 'sachin-hash')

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
    seedEmployeeAccounts(db, configuredAccounts)

    assert.equal(INITIAL_EMPLOYEES.filter((user) => user.role === 'Admin').length, 8)
    assert.equal(INITIAL_EMPLOYEES.filter((user) => user.role === 'Employee').length, 4)
    assert.equal(
      db.prepare(`
        SELECT COUNT(*) AS count FROM employees
        WHERE email IN (${INITIAL_EMPLOYEES.map(() => '?').join(',')})
      `).get(...INITIAL_EMPLOYEES.map((user) => user.email)).count,
      12,
    )
    const originalNileshHash = db.prepare(`
      SELECT password_salt AS salt, password_hash AS hash
      FROM employee_credentials WHERE employee_email = ?
    `).get('nileshs@s-stechnologies.com')
    assert.equal(originalNileshHash.salt, 'kept-salt')
    assert.equal(originalNileshHash.hash, 'kept-hash')
    assert.equal(
      db.prepare('SELECT role FROM employees WHERE email = ?')
        .get('sachin@s-stechnologies.com').role,
      'Admin',
    )
    assert.equal(
      db.prepare('SELECT is_active AS active FROM employees WHERE email = ?')
        .get('accounts@s-stechnologies.com').active,
      0,
    )
    assert.equal(
      db.prepare('SELECT 1 FROM employee_credentials WHERE employee_email = ?')
        .get('accounts@s-stechnologies.com'),
      undefined,
    )
    const importedHash = db.prepare(`
      SELECT password_salt AS salt, password_hash AS hash
      FROM employee_credentials WHERE employee_email = ?
    `).get('legacy@example.com')
    assert.equal(importedHash.salt.length, 32)
    assert.equal(importedHash.hash.length, 128)

    seedEmployeeAccounts(db, [{
      ...configuredAccounts[2],
      password: 'changed-on-a-later-startup',
    }])
    assert.equal(
      db.prepare('SELECT COUNT(*) AS count FROM employees').get().count,
      13,
    )
    const preservedNileshHash = db.prepare(`
      SELECT password_salt AS salt, password_hash AS hash
      FROM employee_credentials WHERE employee_email = ?
    `).get('nileshs@s-stechnologies.com')
    assert.equal(preservedNileshHash.salt, originalNileshHash.salt)
    assert.equal(preservedNileshHash.hash, originalNileshHash.hash)
    const preservedLegacyHash = db.prepare(`
      SELECT password_salt AS salt, password_hash AS hash
      FROM employee_credentials WHERE employee_email = ?
    `).get('legacy@example.com')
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
