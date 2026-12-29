import { mkdirSync } from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { STARTER_PRODUCTS, STARTER_SERVICES } from './catalogSeed.js'

const databasePath = path.resolve(
  process.env.PORTAL_DB_PATH || './data/portal.sqlite',
)
mkdirSync(path.dirname(databasePath), { recursive: true })

export const db = new DatabaseSync(databasePath)

db.exec(`
  PRAGMA foreign_keys = ON;
  PRAGMA journal_mode = WAL;
  PRAGMA busy_timeout = 5000;

  CREATE TABLE IF NOT EXISTS customers (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    company_name TEXT,
    email TEXT NOT NULL COLLATE NOCASE UNIQUE,
    contact_number TEXT NOT NULL,
    address TEXT NOT NULL DEFAULT '',
    city TEXT NOT NULL DEFAULT '',
    pincode TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS employees (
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

  CREATE TABLE IF NOT EXISTS employee_credentials (
    employee_email TEXT PRIMARY KEY COLLATE NOCASE
      REFERENCES employees(email) ON UPDATE CASCADE ON DELETE CASCADE,
    password_salt TEXT NOT NULL,
    password_hash TEXT NOT NULL,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS products (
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
  );

  CREATE TABLE IF NOT EXISTS services (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL UNIQUE,
    description TEXT NOT NULL DEFAULT '',
    category TEXT NOT NULL DEFAULT '',
    price REAL CHECK (price IS NULL OR price >= 0),
    status TEXT NOT NULL DEFAULT 'Active' CHECK (status IN ('Active', 'Inactive')),
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS orders (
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
  );

  CREATE TABLE IF NOT EXISTS order_items (
    id TEXT PRIMARY KEY,
    order_id TEXT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
    product_id TEXT NOT NULL REFERENCES products(id),
    quantity INTEGER NOT NULL CHECK (quantity > 0),
    price REAL NOT NULL CHECK (price >= 0),
    tax_percentage REAL NOT NULL DEFAULT 0,
    discount REAL NOT NULL DEFAULT 0
  );

  CREATE TABLE IF NOT EXISTS enquiries (
    id TEXT PRIMARY KEY,
    customer_id TEXT NOT NULL REFERENCES customers(id),
    category TEXT NOT NULL,
    subject TEXT NOT NULL,
    description TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'New',
    employee_remarks TEXT NOT NULL DEFAULT '',
    submitted_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS tickets (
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
  );

  CREATE TABLE IF NOT EXISTS ticket_history (
    id TEXT PRIMARY KEY,
    ticket_id TEXT NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
    employee_email TEXT NOT NULL,
    status TEXT NOT NULL,
    response TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS sessions (
    sid TEXT PRIMARY KEY,
    session_data TEXT NOT NULL,
    expires_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS employee_password_setup_tokens (
    token_hash TEXT PRIMARY KEY,
    employee_email TEXT NOT NULL COLLATE NOCASE
      REFERENCES employees(email) ON UPDATE CASCADE ON DELETE CASCADE,
    purpose TEXT NOT NULL CHECK (purpose IN ('invite', 'reset')),
    expires_at INTEGER NOT NULL,
    created_by_admin_id TEXT REFERENCES employees(id) ON DELETE SET NULL,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS schema_migrations (
    name TEXT PRIMARY KEY,
    applied_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );

  CREATE INDEX IF NOT EXISTS idx_orders_customer ON orders(customer_id);
  CREATE INDEX IF NOT EXISTS idx_tickets_customer ON tickets(customer_id);
  CREATE INDEX IF NOT EXISTS idx_tickets_status ON tickets(status);
  CREATE INDEX IF NOT EXISTS idx_enquiries_status ON enquiries(status);
  CREATE INDEX IF NOT EXISTS idx_order_items_order ON order_items(order_id);
  CREATE INDEX IF NOT EXISTS idx_ticket_history_ticket ON ticket_history(ticket_id);
  CREATE INDEX IF NOT EXISTS idx_employee_setup_email
    ON employee_password_setup_tokens(employee_email);
`)

const employeeColumns = db.prepare('PRAGMA table_info(employees)').all()
if (!employeeColumns.some((column) => column.name === 'is_active')) {
  db.exec('ALTER TABLE employees ADD COLUMN is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1))')
}
if (!employeeColumns.some((column) => column.name === 'created_by_admin_id')) {
  db.exec('ALTER TABLE employees ADD COLUMN created_by_admin_id TEXT REFERENCES employees(id) ON DELETE SET NULL')
}
if (
  employeeColumns.some((column) => column.name === 'oidc_subject') &&
  !employeeColumns.some((column) => column.name === 'auth_subject')
) {
  db.exec('ALTER TABLE employees RENAME COLUMN oidc_subject TO auth_subject')
}

const orderColumns = db.prepare('PRAGMA table_info(orders)').all()
if (!orderColumns.some((column) => column.name === 'service_id')) {
  db.exec('ALTER TABLE orders ADD COLUMN service_id TEXT REFERENCES services(id)')
}
if (!orderColumns.some((column) => column.name === 'stock_deducted')) {
  db.exec('ALTER TABLE orders ADD COLUMN stock_deducted INTEGER NOT NULL DEFAULT 0 CHECK (stock_deducted IN (0, 1))')
}
const productColumns = db.prepare('PRAGMA table_info(products)').all()
if (!productColumns.some((column) => column.name === 'default_discount')) {
  db.exec('ALTER TABLE products ADD COLUMN default_discount REAL NOT NULL DEFAULT 0')
  const restoreStarterDiscount = db.prepare(
    'UPDATE products SET default_discount = ? WHERE sku = ?',
  )
  for (const product of STARTER_PRODUCTS) {
    restoreStarterDiscount.run(product.defaultDiscount, product.code)
  }
}
if (!productColumns.some((column) => column.name === 'quantity_on_hand')) {
  db.exec('ALTER TABLE products ADD COLUMN quantity_on_hand INTEGER NOT NULL DEFAULT 0 CHECK (quantity_on_hand >= 0)')
}

const insertProduct = db.prepare(`
  INSERT OR IGNORE INTO products
    (id, name, brand, model, sku, description, price, default_discount, tax_percentage, warranty_period)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
`)

if (!db.prepare('SELECT 1 FROM products LIMIT 1').get()) {
  for (const product of STARTER_PRODUCTS) {
    insertProduct.run(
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
    )
  }
}

const insertService = db.prepare(`
  INSERT OR IGNORE INTO services (id, name, category)
  VALUES (?, ?, ?)
`)

if (!db.prepare('SELECT 1 FROM services LIMIT 1').get()) {
  for (const [index, service] of STARTER_SERVICES.entries()) {
    insertService.run(`SST-SVC-${index + 1}`, service, service.split(' ')[0])
  }
}
