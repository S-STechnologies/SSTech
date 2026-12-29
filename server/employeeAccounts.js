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

export async function seedEmployeeAccounts(db, localAccounts = []) {
  await db.transaction(async (tx) => {
    const hasMigration = async (name) =>
      Boolean(await tx.get('SELECT 1 AS ok FROM schema_migrations WHERE name = ?', [name]))
    const markMigration = (name) =>
      tx.run('INSERT INTO schema_migrations (name) VALUES (?)', [name])

    if (!(await hasMigration(legacyImportMigration))) {
      for (const account of localAccounts) {
        await tx.run(
          `INSERT OR IGNORE INTO employees
            (id, auth_subject, name, email, role, is_active)
          VALUES (?, ?, ?, ?, ?, 1)`,
          [
            `local:${account.email}`,
            `local:${account.email}`,
            account.name,
            account.email,
            account.role,
          ],
        )
        const existingCred = await tx.get(
          'SELECT 1 AS ok FROM employee_credentials WHERE employee_email = ?',
          [account.email],
        )
        if (!existingCred) {
          const { salt, hash } = hashEmployeePassword(account.password)
          await tx.run(
            `INSERT OR IGNORE INTO employee_credentials
              (employee_email, password_salt, password_hash)
            VALUES (?, ?, ?)`,
            [account.email, salt, hash],
          )
        }
      }
      await markMigration(legacyImportMigration)
    }

    if (!(await hasMigration(initialEmployeesMigration))) {
      for (const account of INITIAL_EMPLOYEES) {
        const existing = await tx.get(
          `SELECT e.id, EXISTS (
            SELECT 1 FROM employee_credentials c
            WHERE c.employee_email = e.email
          ) AS hasCredential
          FROM employees e WHERE e.email = ?`,
          [account.email],
        )
        if (existing) {
          await tx.run(
            `UPDATE employees SET name = ?, role = ?,
              is_active = CASE WHEN ? = 1 THEN is_active ELSE 0 END,
              updated_at = CURRENT_TIMESTAMP
            WHERE email = ?`,
            [
              account.name,
              account.role,
              Number(existing.hasCredential) === 1 ? 1 : 0,
              account.email,
            ],
          )
        } else {
          await tx.run(
            `INSERT INTO employees
              (id, auth_subject, name, email, role, is_active)
            VALUES (?, ?, ?, ?, ?, 0)`,
            [
              randomUUID(),
              `local:${account.email}`,
              account.name,
              account.email,
              account.role,
            ],
          )
        }
      }
      await markMigration(initialEmployeesMigration)
    }
  })
}

export async function createPasswordSetupToken(tx, email, createdByAdminId, purpose) {
  const token = randomBytes(32).toString('base64url')
  const tokenHash = hashPasswordSetupToken(token)
  await tx.run(
    'DELETE FROM employee_password_setup_tokens WHERE employee_email = ?',
    [email],
  )
  await tx.run(
    `INSERT INTO employee_password_setup_tokens
      (token_hash, employee_email, purpose, expires_at, created_by_admin_id)
    VALUES (?, ?, ?, ?, ?)`,
    [
      tokenHash,
      email,
      purpose,
      Date.now() + 24 * 60 * 60 * 1000,
      createdByAdminId,
    ],
  )
  return token
}

export function hashPasswordSetupToken(token) {
  return createHash('sha256').update(token).digest('hex')
}
