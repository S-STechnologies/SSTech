import { createClient } from '@libsql/client'
import { mkdirSync } from 'node:fs'
import path from 'node:path'
import { STARTER_PRODUCTS, STARTER_SERVICES } from './catalogSeed.js'

const tursoUrl = process.env.TURSO_DATABASE_URL?.trim() || ''
const tursoAuthToken = process.env.TURSO_AUTH_TOKEN?.trim() || ''

let databaseUrl
if (tursoUrl) {
  databaseUrl = tursoUrl
} else if (process.env.VERCEL) {
  throw new Error(
    'TURSO_DATABASE_URL and TURSO_AUTH_TOKEN must be set in Vercel Environment Variables.',
  )
} else {
  const localPath = path.resolve(
    process.env.PORTAL_DB_PATH || './data/portal.sqlite',
  )
  mkdirSync(path.dirname(localPath), { recursive: true })
  databaseUrl = `file:${localPath.replace(/\\/g, '/')}`
}

export const client = createClient({
  url: databaseUrl,
  authToken: tursoUrl ? tursoAuthToken : undefined,
})

function normalizeArgs(args) {
  if (!args || args.length === 0) return []
  return args.map((value) => (value === undefined ? null : value))
}

function toPlainRow(row) {
  if (!row) return undefined
  return { ...row }
}

function makeExecutor(target) {
  return {
    async execute(sql, args = []) {
      return target.execute({ sql, args: normalizeArgs(args) })
    },
    async get(sql, args = []) {
      const result = await target.execute({ sql, args: normalizeArgs(args) })
      return result.rows.length > 0 ? toPlainRow(result.rows[0]) : undefined
    },
    async all(sql, args = []) {
      const result = await target.execute({ sql, args: normalizeArgs(args) })
      return result.rows.map((row) => toPlainRow(row))
    },
    async run(sql, args = []) {
      const result = await target.execute({ sql, args: normalizeArgs(args) })
      return {
        changes: Number(result.rowsAffected ?? 0),
        lastInsertRowid: result.lastInsertRowid,
      }
    },
  }
}

export const db = {
  ...makeExecutor(client),
  async executeMultiple(sql) {
    return client.executeMultiple(sql)
  },
  async transaction(callback) {
    const tx = await client.transaction('write')
    const txDb = makeExecutor(tx)
    try {
      const result = await callback(txDb)
      await tx.commit()
      return result
    } catch (error) {
      await tx.rollback().catch(() => {})
      throw error
    } finally {
      tx.close()
    }
  },
}

export const isRemoteDb = Boolean(tursoUrl)

const schemaStatements = [
  `CREATE TABLE IF NOT EXISTS customers (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    company_name TEXT,
    email TEXT NOT NULL COLLATE NOCASE UNIQUE,
    contact_number TEXT NOT NULL,
    address TEXT NOT NULL DEFAULT '',
    city TEXT NOT NULL DEFAULT '',
    pincode TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  )`,
  `CREATE TABLE IF NOT EXISTS employees (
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
  `CREATE TABLE IF NOT EXISTS employee_credentials (
    employee_email TEXT PRIMARY KEY COLLATE NOCASE
      REFERENCES employees(email) ON UPDATE CASCADE ON DELETE CASCADE,
    password_salt TEXT NOT NULL,
    password_hash TEXT NOT NULL,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  )`,
  `CREATE TABLE IF NOT EXISTS products (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    brand TEXT NOT NULL,
    model TEXT NOT NULL DEFAULT '',
    sku TEXT NOT NULL UNIQUE,
    description TEXT NOT NULL DEFAULT '',
    price REAL NOT NULL CHECK (price >= 0),
    quantity_on_hand INTEGER NOT NULL DEFAULT 0 CHECK (quantity_on_hand >= 0),
    default_discount REAL NOT NULL DEFAULT 0 CHECK (default_discount >= 0),
    tax_percentage REAL NOT NULL DEFAULT 0 CHECK (tax_percentage >= 0),
    warranty_period TEXT NOT NULL DEFAULT '',
    availability_status TEXT NOT NULL DEFAULT 'Available'
      CHECK (availability_status IN ('Available', 'Unavailable', 'Discontinued')),
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  )`,
  `CREATE TABLE IF NOT EXISTS services (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL UNIQUE,
    description TEXT NOT NULL DEFAULT '',
    category TEXT NOT NULL DEFAULT '',
    price REAL CHECK (price IS NULL OR price >= 0),
    status TEXT NOT NULL DEFAULT 'Active' CHECK (status IN ('Active', 'Inactive')),
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  )`,
  `CREATE TABLE IF NOT EXISTS orders (
    id TEXT PRIMARY KEY,
    customer_id TEXT NOT NULL REFERENCES customers(id),
    service_id TEXT REFERENCES services(id),
    status TEXT NOT NULL DEFAULT 'NEW',
    assigned_employee TEXT REFERENCES employees(email) ON UPDATE CASCADE ON DELETE SET NULL,
    payment_terms TEXT NOT NULL DEFAULT '',
    expected_delivery TEXT,
    delivery_address TEXT NOT NULL DEFAULT '',
    warranty_details TEXT NOT NULL DEFAULT '',
    tracking_id TEXT NOT NULL DEFAULT '',
    notes TEXT NOT NULL DEFAULT '',
    subtotal REAL NOT NULL DEFAULT 0,
    tax REAL NOT NULL DEFAULT 0,
    discount REAL NOT NULL DEFAULT 0,
    total_amount REAL NOT NULL DEFAULT 0,
    stock_deducted INTEGER NOT NULL DEFAULT 0 CHECK (stock_deducted IN (0, 1)),
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  )`,
  `CREATE TABLE IF NOT EXISTS order_items (
    id TEXT PRIMARY KEY,
    order_id TEXT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
    product_id TEXT NOT NULL REFERENCES products(id),
    quantity INTEGER NOT NULL CHECK (quantity > 0),
    price REAL NOT NULL CHECK (price >= 0),
    tax_percentage REAL NOT NULL DEFAULT 0,
    discount REAL NOT NULL DEFAULT 0
  )`,
  `CREATE TABLE IF NOT EXISTS enquiries (
    id TEXT PRIMARY KEY,
    customer_id TEXT NOT NULL REFERENCES customers(id),
    category TEXT NOT NULL,
    subject TEXT NOT NULL,
    description TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'New',
    employee_remarks TEXT NOT NULL DEFAULT '',
    submitted_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  )`,
  `CREATE TABLE IF NOT EXISTS tickets (
    id TEXT PRIMARY KEY,
    customer_id TEXT NOT NULL REFERENCES customers(id),
    category TEXT NOT NULL,
    subject TEXT NOT NULL,
    description TEXT NOT NULL,
    priority TEXT NOT NULL CHECK (priority IN ('Low', 'Medium', 'High', 'Critical')),
    assigned_employee TEXT REFERENCES employees(email) ON UPDATE CASCADE ON DELETE SET NULL,
    status TEXT NOT NULL DEFAULT 'Open'
      CHECK (status IN ('Open', 'In Progress', 'Pending', 'Resolved', 'Closed')),
    resolution_notes TEXT NOT NULL DEFAULT '',
    attachment_name TEXT,
    attachment_path TEXT,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  )`,
  `CREATE TABLE IF NOT EXISTS ticket_history (
    id TEXT PRIMARY KEY,
    ticket_id TEXT NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
    employee_email TEXT NOT NULL,
    status TEXT NOT NULL,
    response TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  )`,
  `CREATE TABLE IF NOT EXISTS sessions (
    sid TEXT PRIMARY KEY,
    session_data TEXT NOT NULL,
    expires_at INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS employee_password_setup_tokens (
    token_hash TEXT PRIMARY KEY,
    employee_email TEXT NOT NULL COLLATE NOCASE
      REFERENCES employees(email) ON UPDATE CASCADE ON DELETE CASCADE,
    purpose TEXT NOT NULL CHECK (purpose IN ('invite', 'reset')),
    expires_at INTEGER NOT NULL,
    created_by_admin_id TEXT REFERENCES employees(id) ON DELETE SET NULL,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  )`,
  `CREATE TABLE IF NOT EXISTS schema_migrations (
    name TEXT PRIMARY KEY,
    applied_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  )`,
  `CREATE TABLE IF NOT EXISTS sales_calculations (
    id TEXT PRIMARY KEY,
    product_ref TEXT NOT NULL,
    purchase_amount REAL NOT NULL CHECK (purchase_amount >= 0),
    selling_amount REAL NOT NULL CHECK (selling_amount >= 0),
    commission_type TEXT NOT NULL DEFAULT 'fixed' CHECK (commission_type IN ('percent', 'fixed')),
    commission_value REAL NOT NULL DEFAULT 0 CHECK (commission_value >= 0),
    courier_charges REAL NOT NULL DEFAULT 0 CHECK (courier_charges >= 0),
    total_profit REAL NOT NULL,
    profit_margin REAL NOT NULL,
    created_by_employee TEXT REFERENCES employees(email) ON UPDATE CASCADE ON DELETE SET NULL,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  )`,
  'CREATE INDEX IF NOT EXISTS idx_orders_customer ON orders(customer_id)',
  'CREATE INDEX IF NOT EXISTS idx_tickets_customer ON tickets(customer_id)',
  'CREATE INDEX IF NOT EXISTS idx_tickets_status ON tickets(status)',
  'CREATE INDEX IF NOT EXISTS idx_enquiries_status ON enquiries(status)',
  'CREATE INDEX IF NOT EXISTS idx_order_items_order ON order_items(order_id)',
  'CREATE INDEX IF NOT EXISTS idx_ticket_history_ticket ON ticket_history(ticket_id)',
  'CREATE INDEX IF NOT EXISTS idx_employee_setup_email ON employee_password_setup_tokens(employee_email)',
  'CREATE INDEX IF NOT EXISTS idx_sales_calculations_created ON sales_calculations(created_at)',
]

let initPromise = null

async function runSchemaAndSeed() {
  if (!isRemoteDb) {
    await db.execute('PRAGMA journal_mode = WAL')
    await db.execute('PRAGMA busy_timeout = 5000')
  }
  await db.execute('PRAGMA foreign_keys = ON')

  await client.batch(
    schemaStatements.map((sql) => ({ sql, args: [] })),
    'write',
  )

  const employeeColumns = await db.all('PRAGMA table_info(employees)')
  if (!employeeColumns.some((column) => column.name === 'is_active')) {
    await db.execute('ALTER TABLE employees ADD COLUMN is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1))')
  }
  if (!employeeColumns.some((column) => column.name === 'created_by_admin_id')) {
    await db.execute('ALTER TABLE employees ADD COLUMN created_by_admin_id TEXT REFERENCES employees(id) ON DELETE SET NULL')
  }
  if (
    employeeColumns.some((column) => column.name === 'oidc_subject') &&
    !employeeColumns.some((column) => column.name === 'auth_subject')
  ) {
    await db.execute('ALTER TABLE employees RENAME COLUMN oidc_subject TO auth_subject')
  }

  const orderColumns = await db.all('PRAGMA table_info(orders)')
  if (!orderColumns.some((column) => column.name === 'service_id')) {
    await db.execute('ALTER TABLE orders ADD COLUMN service_id TEXT REFERENCES services(id)')
  }
  if (!orderColumns.some((column) => column.name === 'stock_deducted')) {
    await db.execute('ALTER TABLE orders ADD COLUMN stock_deducted INTEGER NOT NULL DEFAULT 0 CHECK (stock_deducted IN (0, 1))')
  }

  const productColumns = await db.all('PRAGMA table_info(products)')
  if (!productColumns.some((column) => column.name === 'default_discount')) {
    await db.execute('ALTER TABLE products ADD COLUMN default_discount REAL NOT NULL DEFAULT 0')
    for (const product of STARTER_PRODUCTS) {
      await db.run(
        'UPDATE products SET default_discount = ? WHERE sku = ?',
        [product.defaultDiscount, product.code],
      )
    }
  }
  if (!productColumns.some((column) => column.name === 'quantity_on_hand')) {
    await db.execute('ALTER TABLE products ADD COLUMN quantity_on_hand INTEGER NOT NULL DEFAULT 0 CHECK (quantity_on_hand >= 0)')
  }

  const ticketColumns = await db.all('PRAGMA table_info(tickets)')
  if (!ticketColumns.some((column) => column.name === 'attachment_url')) {
    await db.execute('ALTER TABLE tickets ADD COLUMN attachment_url TEXT')
  }

  if (!(await db.get('SELECT 1 AS ok FROM products LIMIT 1'))) {
    for (const product of STARTER_PRODUCTS) {
      await db.run(
        `INSERT OR IGNORE INTO products
          (id, name, brand, model, sku, description, price, default_discount, tax_percentage, warranty_period)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          product.code,
          product.name,
          product.brand,
          product.name.replace(`${product.brand} `, ''),
          product.code,
          '',
          product.unitPrice,
          product.defaultDiscount,
          product.taxRate,
          `${product.warrantyYears} years`,
        ],
      )
    }
  }

  if (!(await db.get('SELECT 1 AS ok FROM services LIMIT 1'))) {
    for (const [index, service] of STARTER_SERVICES.entries()) {
      await db.run(
        'INSERT OR IGNORE INTO services (id, name, category) VALUES (?, ?, ?)',
        [`SST-SVC-${index + 1}`, service, service.split(' ')[0]],
      )
    }
  }
}

export function ensureDatabaseReady() {
  if (!initPromise) {
    initPromise = runSchemaAndSeed().catch((error) => {
      initPromise = null
      throw error
    })
  }
  return initPromise
}
