import { createHash, randomBytes, randomUUID, scryptSync } from 'node:crypto'

export const INITIAL_EMPLOYEES = [
  { name: 'Nilesh', email: 'nileshs@s-stechnologies.com', role: 'Admin' },
  { name: 'Accounts', email: 'accounts@s-stechnologies.com', role: 'Admin' },
  { name: 'Sachin', email: 'sachin@s-stechnologies.com', role: 'Admin' },
  { name: 'Prachi', email: 'prachi.nigavale@s-stechnologies.com', role: 'Admin' },
  { name: 'Vinod', email: 'vinodg@s-stechnologies.com', role: 'Admin' },
  { name: 'Support', email: 'support@s-stechnologies.com', role: 'Admin' },
  { name: 'Rashmi', email: 'rashmi@s-stechnologies.com', role: 'Admin' },
  { name: 'Rutuja', email: 'rutuja.utekar@s-stechnologies.com', role: 'Admin' },
  { name: 'Vikas', email: 'vikasy@s-stechnologies.com', role: 'Employee' },
  { name: 'Daksh', email: 'dakshn@s-stechnologies.com', role: 'Employee' },
  { name: 'Gopal', email: 'bgopal33@gmail.com', role: 'Employee' },
  { name: 'Akshay', email: 'abaragude@gmail.com', role: 'Employee' },
]

const legacyImportMigration = 'local-employee-credentials-v1'
const initialEmployeesMigration = 'initial-employee-accounts-v1'

export function hashEmployeePassword(password) {
  const salt = randomBytes(16)
  const passwordHash = scryptSync(password, salt, 64)
  return { salt: salt.toString('hex'), hash: passwordHash.toString('hex') }
}

export function seedEmployeeAccounts(db, localAccounts) {
  db.exec('BEGIN IMMEDIATE')
  try {
    const migrationApplied = db.prepare(
      'SELECT 1 FROM schema_migrations WHERE name = ?',
    )
    const markMigration = db.prepare(
      'INSERT INTO schema_migrations (name) VALUES (?)',
    )

    if (!migrationApplied.get(legacyImportMigration)) {
      const insertLegacyEmployee = db.prepare(`
        INSERT OR IGNORE INTO employees
          (id, auth_subject, name, email, role, is_active)
        VALUES (?, ?, ?, ?, ?, 1)
      `)
      const findCredential = db.prepare(
        'SELECT 1 FROM employee_credentials WHERE employee_email = ?',
      )
      const insertCredential = db.prepare(`
        INSERT OR IGNORE INTO employee_credentials
          (employee_email, password_salt, password_hash)
        VALUES (?, ?, ?)
      `)

      for (const account of localAccounts) {
        insertLegacyEmployee.run(
          `local:${account.email}`,
          `local:${account.email}`,
          account.name,
          account.email,
          account.role,
        )
        if (!findCredential.get(account.email)) {
          const { salt, hash } = hashEmployeePassword(account.password)
          insertCredential.run(account.email, salt, hash)
        }
      }
      markMigration.run(legacyImportMigration)
    }

    if (!migrationApplied.get(initialEmployeesMigration)) {
      const existingEmployee = db.prepare(`
        SELECT e.id, EXISTS (
          SELECT 1 FROM employee_credentials c
          WHERE c.employee_email = e.email
        ) AS hasCredential
        FROM employees e WHERE e.email = ?
      `)
      const updateInitialEmployee = db.prepare(`
        UPDATE employees SET name = ?, role = ?,
          is_active = CASE WHEN ? = 1 THEN is_active ELSE 0 END,
          updated_at = CURRENT_TIMESTAMP
        WHERE email = ?
      `)
      const insertInitialEmployee = db.prepare(`
        INSERT INTO employees
          (id, auth_subject, name, email, role, is_active)
        VALUES (?, ?, ?, ?, ?, ?)
      `)

      for (const account of INITIAL_EMPLOYEES) {
        const existing = existingEmployee.get(account.email)
        if (existing) {
          updateInitialEmployee.run(
            account.name,
            account.role,
            existing.hasCredential,
            account.email,
          )
        } else {
          insertInitialEmployee.run(
            randomUUID(),
            `local:${account.email}`,
            account.name,
            account.email,
            account.role,
            0,
          )
        }
      }
      markMigration.run(initialEmployeesMigration)
    }

    db.exec('COMMIT')
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
}

export function createPasswordSetupToken(db, email, createdByAdminId, purpose) {
  const token = randomBytes(32).toString('base64url')
  const tokenHash = hashPasswordSetupToken(token)
  db.prepare('DELETE FROM employee_password_setup_tokens WHERE employee_email = ?')
    .run(email)
  db.prepare(`
    INSERT INTO employee_password_setup_tokens
      (token_hash, employee_email, purpose, expires_at, created_by_admin_id)
    VALUES (?, ?, ?, ?, ?)
  `).run(
    tokenHash,
    email,
    purpose,
    Date.now() + 24 * 60 * 60 * 1000,
    createdByAdminId,
  )
  return token
}

export function hashPasswordSetupToken(token) {
  return createHash('sha256').update(token).digest('hex')
}
