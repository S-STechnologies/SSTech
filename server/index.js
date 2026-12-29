import 'dotenv/config'
import { randomBytes, randomUUID, scryptSync, timingSafeEqual } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { mkdir, readFile, unlink, writeFile } from 'node:fs/promises'
import path from 'node:path'
import express from 'express'
import session from 'express-session'
import multer from 'multer'
import { db } from './db.js'
import {
  createPasswordSetupToken,
  hashEmployeePassword,
  hashPasswordSetupToken,
  seedEmployeeAccounts,
} from './employeeAccounts.js'

const app = express()
const port = Number(process.env.PORT || 3001)
const host =
  process.env.HOST ||
  (process.env.NODE_ENV === 'production' ? '0.0.0.0' : '127.0.0.1')
const appOriginUrl = new URL(
  process.env.APP_ORIGIN || 'http://127.0.0.1:5173',
)
if (appOriginUrl.pathname !== '/' || appOriginUrl.search || appOriginUrl.hash) {
  throw new Error('APP_ORIGIN must be an origin without a path or query string.')
}
const appOrigin = appOriginUrl.origin
const allowedAppOrigins = new Set([appOrigin])
if (process.env.NODE_ENV !== 'production') {
  const localHostAliases = {
    localhost: '127.0.0.1',
    '127.0.0.1': 'localhost',
  }
  const aliasHostname = localHostAliases[appOriginUrl.hostname]
  if (aliasHostname) {
    const aliasUrl = new URL(appOriginUrl)
    aliasUrl.hostname = aliasHostname
    allowedAppOrigins.add(aliasUrl.origin)
  }
}
const sessionSecret =
  process.env.SESSION_SECRET ||
  (process.env.NODE_ENV === 'production'
    ? ''
    : randomBytes(48).toString('hex'))
const uploadDirectory = path.resolve(
  process.env.PORTAL_ATTACHMENT_PATH || './data/attachments',
)
const buildDirectory = path.resolve('./dist')
const sessionDuration = 8 * 60 * 60 * 1000
const allowedPriorities = ['Low', 'Medium', 'High', 'Critical']
const allowedTicketStatuses = [
  'Open',
  'In Progress',
  'Pending',
  'Resolved',
  'Closed',
]
const allowedOrderStatuses = [
  'NEW',
  'PROCESSING',
  'SHIPPED',
  'COMPLETED',
  'CANCELLED',
]

function readLocalEmployeeAccounts() {
  const accountsPath = path.resolve('./.employee-accounts.json')
  if (!existsSync(accountsPath)) return []

  const rawAccounts = readFileSync(accountsPath, 'utf8')
  let parsedAccounts
  try {
    parsedAccounts = JSON.parse(rawAccounts)
  } catch {
    throw new Error('.employee-accounts.json must contain a valid JSON array.')
  }
  if (!Array.isArray(parsedAccounts)) {
    throw new Error('.employee-accounts.json must contain a valid JSON array.')
  }

  const emails = new Set()
  return parsedAccounts.map((account, index) => {
    const name = typeof account?.name === 'string' ? account.name.trim() : ''
    const email = typeof account?.email === 'string' ? account.email.trim().toLowerCase() : ''
    const password = typeof account?.password === 'string' ? account.password : ''
    const role = account?.role === 'Admin' ? 'Admin' : account?.role === 'Employee' ? 'Employee' : ''
    if (!name || name.length > 120 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      throw new Error(`Local employee account ${index + 1} needs a valid name and email.`)
    }
    if (password.length < 6 || password.length > 256) {
      throw new Error(`Local employee account ${email} needs a password between 6 and 256 characters.`)
    }
    if (!role) {
      throw new Error(`Local employee account ${email} needs role "Admin" or "Employee".`)
    }
    if (emails.has(email)) {
      throw new Error(`Local employee account email ${email} is listed more than once.`)
    }
    emails.add(email)
    return { name, email, password, role }
  })
}

const localEmployeeAccounts = readLocalEmployeeAccounts()

if (!sessionSecret || sessionSecret.length < 32) {
  throw new Error('Set SESSION_SECRET to at least 32 characters before starting the server.')
}
if (process.env.NODE_ENV === 'production') app.set('trust proxy', 1)

seedEmployeeAccounts(db, localEmployeeAccounts)

if (
  process.env.NODE_ENV === 'production' &&
  (!appOrigin.startsWith('https://') ||
    !db.prepare("SELECT 1 FROM employees WHERE role = 'Admin' AND is_active = 1 LIMIT 1").get())
) {
  throw new Error(
    'Production requires an HTTPS APP_ORIGIN and at least one active administrator account.',
  )
}

db.prepare('DELETE FROM sessions WHERE expires_at <= ?').run(Date.now())
const sessionCleanup = setInterval(() => {
  db.prepare('DELETE FROM sessions WHERE expires_at <= ?').run(Date.now())
}, 15 * 60 * 1000)
sessionCleanup.unref()

class SQLiteSessionStore extends session.Store {
  get(id, callback) {
    try {
      const row = db
        .prepare('SELECT session_data, expires_at FROM sessions WHERE sid = ?')
        .get(id)
      if (!row || row.expires_at <= Date.now()) {
        db.prepare('DELETE FROM sessions WHERE sid = ?').run(id)
        callback(null, null)
        return
      }
      callback(null, JSON.parse(row.session_data))
    } catch (error) {
      callback(error)
    }
  }

  set(id, value, callback = () => {}) {
    try {
      const expiresAt =
        value.cookie?.expires
          ? new Date(value.cookie.expires).getTime()
          : Date.now() + sessionDuration
      db.prepare(`
        INSERT INTO sessions (sid, session_data, expires_at)
        VALUES (?, ?, ?)
        ON CONFLICT(sid) DO UPDATE SET
          session_data = excluded.session_data,
          expires_at = excluded.expires_at
      `).run(id, JSON.stringify(value), expiresAt)
      callback(null)
    } catch (error) {
      callback(error)
    }
  }

  touch(id, value, callback = () => {}) {
    this.set(id, value, callback)
  }

  destroy(id, callback = () => {}) {
    try {
      db.prepare('DELETE FROM sessions WHERE sid = ?').run(id)
      callback(null)
    } catch (error) {
      callback(error)
    }
  }
}

app.disable('x-powered-by')
app.use(express.json({ limit: '1mb' }))
app.use(
  session({
    name: 'sst.sid',
    secret: sessionSecret,
    store: new SQLiteSessionStore(),
    resave: false,
    saveUninitialized: false,
    rolling: true,
    cookie: {
      httpOnly: true,
      secure: process.env.NODE_ENV === 'production',
      sameSite: 'lax',
      maxAge: sessionDuration,
    },
  }),
)
app.use((request, response, next) => {
  response.setHeader('X-Content-Type-Options', 'nosniff')
  response.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin')
  next()
})

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024, files: 1 },
  fileFilter: (_request, file, callback) => {
    const allowedTypes = new Set([
      'image/jpeg',
      'image/png',
      'image/webp',
      'application/pdf',
      'application/msword',
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    ])
    if (!allowedTypes.has(file.mimetype)) {
      callback(
        Object.assign(
          new Error('Attach a JPG, PNG, WebP, PDF, DOC, or DOCX file.'),
          { status: 400 },
        ),
      )
      return
    }
    callback(null, true)
  },
})

function employeeAssignment(value) {
  const email = typeof value === 'string' ? value.trim().toLowerCase() : ''
  if (!email) return null
  const employee = db.prepare(`
    SELECT e.email FROM employees e
    JOIN employee_credentials c ON c.employee_email = e.email
    WHERE e.email = ? AND e.is_active = 1
  `).get(email)
  if (!employee) {
    throw Object.assign(
      new Error('Assign the record to an authorized employee email address.'),
      { status: 400 },
    )
  }
  return employee.email
}

function activeEmployee(employee) {
  const email = typeof employee?.email === 'string'
    ? employee.email.trim().toLowerCase()
    : ''
  const id = typeof employee?.id === 'string' ? employee.id : ''
  if (!email || !id) return null
  return db.prepare(`
    SELECT e.id, e.name, e.email, e.role
    FROM employees e
    JOIN employee_credentials c ON c.employee_email = e.email
    WHERE e.email = ? AND e.id = ? AND e.is_active = 1
  `).get(email, id) || null
}

function requireEmployee(request, response, next) {
  const employee = activeEmployee(request.session.employee)
  if (!employee) {
    response.status(401).json({ error: 'Employee sign-in is required.' })
    return
  }
  request.session.employee = employee
  next()
}

function requireAdmin(request, response, next) {
  const employee = activeEmployee(request.session.employee)
  if (!employee) {
    response.status(401).json({ error: 'Employee sign-in is required.' })
    return
  }
  request.session.employee = employee
  if (employee.role !== 'Admin') {
    response.status(403).json({ error: 'Administrator access is required.' })
    return
  }
  next()
}

function requireSameOrigin(request, response, next) {
  if (!allowedAppOrigins.has(request.get('origin'))) {
    response.status(403).json({ error: 'Request origin is not allowed.' })
    return
  }
  next()
}

function text(value, field, maxLength = 4000) {
  if (typeof value !== 'string') {
    throw Object.assign(new Error(`${field} is required.`), { status: 400 })
  }
  const cleaned = value.trim()
  if (!cleaned || cleaned.length > maxLength) {
    throw Object.assign(
      new Error(`${field} is required and must be under ${maxLength} characters.`),
      { status: 400 },
    )
  }
  return cleaned
}

function emailAddress(value) {
  const email = text(value, 'Email address', 254).toLowerCase()
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw Object.assign(new Error('Enter a valid email address.'), { status: 400 })
  }
  return email
}

function phoneNumber(value) {
  const phone = text(value, 'Contact number', 30)
  if (!/^[+\d][\d\s().-]{6,28}$/.test(phone)) {
    throw Object.assign(new Error('Enter a valid contact number.'), { status: 400 })
  }
  return phone
}

function stockQuantity(value) {
  const quantity = Number(value)
  if (!Number.isSafeInteger(quantity) || quantity < 0) {
    throw Object.assign(
      new Error('Quantity on hand must be a non-negative whole number.'),
      { status: 400 },
    )
  }
  return quantity
}

function upsertCustomer({ customerName, companyName, email, phone }) {
  return db.prepare(`
    INSERT INTO customers (id, name, company_name, email, contact_number)
    VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(email) DO UPDATE SET
      name = excluded.name,
      company_name = CASE WHEN excluded.company_name = ''
        THEN customers.company_name ELSE excluded.company_name END,
      contact_number = excluded.contact_number
    RETURNING id
  `).get(randomUUID(), customerName, companyName || '', email, phone).id
}

function newRecordId(prefix) {
  return `${prefix}-${new Date().getFullYear()}-${randomBytes(5).toString('hex').toUpperCase()}`
}

function transaction(callback) {
  db.exec('BEGIN IMMEDIATE')
  try {
    const result = callback()
    db.exec('COMMIT')
    return result
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
}

function validateProductStock(items) {
  const requestedByProduct = new Map()
  for (const item of items) {
    const requested = (requestedByProduct.get(item.id) || 0) + item.quantity
    if (!Number.isSafeInteger(requested)) {
      throw Object.assign(new Error('Requested product quantity is too large.'), {
        status: 400,
      })
    }
    requestedByProduct.set(item.id, requested)
  }

  const getProduct = db.prepare(`
    SELECT name, sku, quantity_on_hand AS quantityOnHand,
      availability_status AS availabilityStatus
    FROM products WHERE id = ?
  `)
  for (const [productId, requested] of requestedByProduct) {
    const product = getProduct.get(productId)
    if (!product || product.availabilityStatus !== 'Available') {
      throw Object.assign(new Error('A selected product is no longer available.'), {
        status: 400,
      })
    }
    if (requested > product.quantityOnHand) {
      throw Object.assign(
        new Error(
          `Only ${product.quantityOnHand} units of ${product.name} are currently available.`,
        ),
        { status: 409 },
      )
    }
  }
}

function adjustOrderStock(orderId, direction) {
  const orderItems = db.prepare(`
    SELECT product_id AS productId, SUM(quantity) AS quantity
    FROM order_items
    WHERE order_id = ?
    GROUP BY product_id
  `).all(orderId)
  if (!orderItems.length) return false

  const getProduct = db.prepare(`
    SELECT name, sku, quantity_on_hand AS quantityOnHand
    FROM products WHERE id = ?
  `)
  for (const item of orderItems) {
    if (direction < 0) {
      const updated = db.prepare(`
        UPDATE products
        SET quantity_on_hand = quantity_on_hand - ?, updated_at = CURRENT_TIMESTAMP
        WHERE id = ? AND quantity_on_hand >= ?
      `).run(item.quantity, item.productId, item.quantity)
      if (!updated.changes) {
        const product = getProduct.get(item.productId)
        const available = product?.quantityOnHand ?? 0
        throw Object.assign(
          new Error(
            `Insufficient stock for ${product?.name || item.productId}: ${available} available, ${item.quantity} requested.`,
          ),
          { status: 409 },
        )
      }
    } else {
      db.prepare(`
        UPDATE products
        SET quantity_on_hand = quantity_on_hand + ?, updated_at = CURRENT_TIMESTAMP
        WHERE id = ?
      `).run(item.quantity, item.productId)
    }
  }
  return true
}

app.get('/api/health', (_request, response) => {
  response.json({
    status: 'ok',
    localAuthConfigured: Boolean(
      db.prepare(`
        SELECT 1 FROM employee_credentials c
        JOIN employees e ON e.email = c.employee_email
        WHERE e.is_active = 1 LIMIT 1
      `).get(),
    ),
  })
})

app.get('/api/auth/me', (request, response) => {
  response.setHeader('Cache-Control', 'no-store')
  const employee = activeEmployee(request.session.employee)
  if (employee) request.session.employee = employee
  else if (request.session.employee) delete request.session.employee
  response.json({ employee })
})

app.post('/api/auth/login', requireSameOrigin, (request, response, next) => {
  try {
    const email = typeof request.body?.email === 'string'
      ? request.body.email.trim().toLowerCase()
      : ''
    const password = typeof request.body?.password === 'string'
      ? request.body.password
      : ''
    if (!email || email.length > 320 || !password || password.length > 256) {
      response.status(401).json({ error: 'Email or password is incorrect.' })
      return
    }

    const account = db.prepare(`
      SELECT e.id, e.name, e.email, e.role, c.password_salt AS passwordSalt,
        c.password_hash AS passwordHash
      FROM employee_credentials c
      JOIN employees e ON e.email = c.employee_email
      WHERE c.employee_email = ? AND e.is_active = 1
    `).get(email)
    const salt = account ? Buffer.from(account.passwordSalt, 'hex') : Buffer.alloc(16)
    const suppliedHash = scryptSync(password, salt, 64)
    const storedHash = account ? Buffer.from(account.passwordHash, 'hex') : Buffer.alloc(64)
    const matches = storedHash.length === suppliedHash.length &&
      timingSafeEqual(suppliedHash, storedHash)

    if (!account || !matches) {
      response.status(401).json({ error: 'Email or password is incorrect.' })
      return
    }

    const employee = {
      id: account.id,
      name: account.name,
      email: account.email,
      role: account.role,
    }
    request.session.regenerate((error) => {
      if (error) {
        next(error)
        return
      }
      request.session.employee = employee
      request.session.save((saveError) => {
        if (saveError) {
          next(saveError)
          return
        }
        response.setHeader('Cache-Control', 'no-store')
        response.json({ employee })
      })
    })
  } catch (error) {
    next(error)
  }
})

app.post('/api/auth/logout', requireSameOrigin, (request, response, next) => {
  request.session.destroy((error) => {
    if (error) {
      next(error)
      return
    }
    response.clearCookie('sst.sid', {
      httpOnly: true,
      secure: process.env.NODE_ENV === 'production',
      sameSite: 'lax',
    })
    response.status(204).end()
  })
})

app.get('/api/auth/profile', requireEmployee, (request, response) => {
  response.setHeader('Cache-Control', 'no-store')
  response.json(
    db.prepare(`
      SELECT id, name, email, role, is_active AS isActive,
        created_at AS createdAt
      FROM employees WHERE id = ?
    `).get(request.session.employee.id),
  )
})

app.post('/api/auth/password-setup', requireSameOrigin, (request, response, next) => {
  try {
    const token = typeof request.body?.token === 'string' ? request.body.token : ''
    const password = typeof request.body?.password === 'string' ? request.body.password : ''
    if (token.length < 32 || token.length > 128) {
      response.status(410).json({ error: 'This setup link is invalid or expired. Ask an administrator for a new link.' })
      return
    }
    if (password.length < 12 || password.length > 256) {
      response.status(400).json({ error: 'Password must be between 12 and 256 characters.' })
      return
    }

    db.exec('BEGIN IMMEDIATE')
    let setup
    try {
      setup = db.prepare(`
        SELECT t.employee_email AS email, t.purpose,
          e.id, e.name, e.role
        FROM employee_password_setup_tokens t
        JOIN employees e ON e.email = t.employee_email
        WHERE t.token_hash = ? AND t.expires_at > ?
      `).get(hashPasswordSetupToken(token), Date.now())
      if (!setup) {
        db.exec('ROLLBACK')
        response.status(410).json({ error: 'This setup link is invalid or expired. Ask an administrator for a new link.' })
        return
      }

      const { salt, hash } = hashEmployeePassword(password)
      db.prepare(`
        INSERT INTO employee_credentials
          (employee_email, password_salt, password_hash)
        VALUES (?, ?, ?)
        ON CONFLICT(employee_email) DO UPDATE SET
          password_salt = excluded.password_salt,
          password_hash = excluded.password_hash,
          updated_at = CURRENT_TIMESTAMP
      `).run(setup.email, salt, hash)
      if (setup.purpose === 'invite') {
        db.prepare(`
          UPDATE employees SET is_active = 1, updated_at = CURRENT_TIMESTAMP
          WHERE id = ?
        `).run(setup.id)
      }
      db.prepare(
        'DELETE FROM employee_password_setup_tokens WHERE employee_email = ?',
      ).run(setup.email)
      db.exec('COMMIT')
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }

    const employee = activeEmployee(setup)
    if (!employee) {
      response.setHeader('Cache-Control', 'no-store')
      response.json({ employee: null, accountInactive: true })
      return
    }
    request.session.regenerate((error) => {
      if (error) {
        next(error)
        return
      }
      request.session.employee = employee
      request.session.save((saveError) => {
        if (saveError) {
          next(saveError)
          return
        }
        response.setHeader('Cache-Control', 'no-store')
        response.json({ employee })
      })
    })
  } catch (error) {
    next(error)
  }
})

app.get('/api/products', (_request, response) => {
  const products = db.prepare(`
    SELECT id, name, brand, model, sku, description, price,
      default_discount AS defaultDiscount, tax_percentage AS taxRate,
      warranty_period AS warrantyPeriod, availability_status AS availabilityStatus,
      quantity_on_hand AS quantityOnHand
    FROM products
    WHERE availability_status = 'Available' AND quantity_on_hand > 0
    ORDER BY name
  `).all()
  response.json(products)
})

app.get('/api/services', (_request, response) => {
  response.json(
    db.prepare(`
      SELECT id, name, description, category, price
      FROM services
      WHERE status = 'Active'
      ORDER BY name
    `).all(),
  )
})

app.post('/api/tickets', upload.single('attachment'), async (request, response, next) => {
  let savedAttachmentPath
  try {
    const customerName = text(request.body.customerName, 'Customer name', 120)
    const email = emailAddress(request.body.email)
    const phone = phoneNumber(request.body.phone)
    const companyName =
      typeof request.body.companyName === 'string'
        ? request.body.companyName.trim().slice(0, 160)
        : ''
    const category = text(request.body.category, 'Issue category', 100)
    const subject = text(request.body.subject, 'Subject', 200)
    const description = text(request.body.description, 'Issue description', 10000)
    const priority = text(request.body.priority, 'Priority', 20)
    if (!allowedPriorities.includes(priority)) {
      throw Object.assign(new Error('Choose a valid priority.'), { status: 400 })
    }

    const ticketId = newRecordId('SST-TKT')
    const attachmentName = request.file?.originalname.slice(0, 255) || null
    if (request.file) {
      await mkdir(uploadDirectory, { recursive: true })
      savedAttachmentPath = path.join(
        uploadDirectory,
        `${randomUUID()}${path.extname(request.file.originalname).toLowerCase()}`,
      )
      await writeFile(savedAttachmentPath, request.file.buffer, {
        flag: 'wx',
        mode: 0o600,
      })
    }

    transaction(() => {
      const customerId = upsertCustomer({
        customerName,
        companyName,
        email,
        phone,
      })
      db.prepare(`
        INSERT INTO tickets
          (id, customer_id, category, subject, description, priority, attachment_name, attachment_path)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        ticketId,
        customerId,
        category,
        subject,
        description,
        priority,
        attachmentName,
        savedAttachmentPath || null,
      )
      db.prepare(`
        INSERT INTO ticket_history (id, ticket_id, employee_email, status, response)
        VALUES (?, ?, ?, 'Open', 'Ticket submitted by customer.')
      `).run(randomUUID(), ticketId, 'Customer')
    })
    response.status(201).json({ ticketId, status: 'Open' })
  } catch (error) {
    if (savedAttachmentPath) {
      try {
        await unlink(savedAttachmentPath)
      } catch (cleanupError) {
        if (cleanupError.code !== 'ENOENT') {
          console.error('Could not remove an incomplete ticket attachment:', cleanupError)
        }
      }
    }
    next(error)
  }
})

app.post('/api/enquiries', (request, response, next) => {
  try {
    const customerName = text(request.body.customerName, 'Customer name', 120)
    const email = emailAddress(request.body.email)
    const phone = phoneNumber(request.body.phone)
    const companyName =
      typeof request.body.companyName === 'string'
        ? request.body.companyName.trim().slice(0, 160)
        : ''
    const category = text(request.body.category, 'Query category', 100)
    const subject = text(request.body.subject, 'Subject', 200)
    const description = text(request.body.description, 'Query description', 10000)
    const enquiryId = newRecordId('SST-QRY')
    transaction(() => {
      const customerId = upsertCustomer({
        customerName,
        companyName,
        email,
        phone,
      })
      db.prepare(`
        INSERT INTO enquiries (id, customer_id, category, subject, description)
        VALUES (?, ?, ?, ?, ?)
      `).run(enquiryId, customerId, category, subject, description)
    })
    response.status(201).json({ enquiryId })
  } catch (error) {
    next(error)
  }
})

app.post('/api/orders', (request, response, next) => {
  try {
    const customerName = text(request.body.customerName, 'Customer name', 120)
    const email = emailAddress(request.body.email)
    const phone = phoneNumber(request.body.phone)
    const companyName =
      typeof request.body.companyName === 'string'
        ? request.body.companyName.trim().slice(0, 160)
        : ''
    const serviceId = text(request.body.serviceId, 'Service', 120)
    const expectedDelivery =
      typeof request.body.expectedDelivery === 'string'
        ? request.body.expectedDelivery.trim()
        : ''
    const parsedDeliveryDate = expectedDelivery
      ? new Date(`${expectedDelivery}T00:00:00Z`)
      : null
    if (
      expectedDelivery &&
      (!/^\d{4}-\d{2}-\d{2}$/.test(expectedDelivery) ||
        Number.isNaN(parsedDeliveryDate.getTime()) ||
        parsedDeliveryDate.toISOString().slice(0, 10) !== expectedDelivery ||
        expectedDelivery < new Date().toISOString().slice(0, 10))
    ) {
      throw Object.assign(
        new Error('Expected delivery must be a valid current or future date.'),
        { status: 400 },
      )
    }
    const items = request.body.items
    if (!Array.isArray(items) || !items.length || items.length > 50) {
      throw Object.assign(new Error('Add at least one product to continue.'), {
        status: 400,
      })
    }
    const address = text(request.body.address, 'Billing address', 1000)
    const deliveryAddress = text(
      request.body.deliveryAddress,
      'Delivery address',
      1000,
    )
    const paymentTerms = text(request.body.paymentTerms, 'Payment terms', 100)
    const productRows = items.map((item) => {
      const productId = text(item.productId, 'Product', 120)
      const quantity = Number(item.quantity)
      if (!Number.isSafeInteger(quantity) || quantity < 1) {
        throw Object.assign(new Error('Product quantity must be a positive whole number.'), {
          status: 400,
        })
      }
      const product = db
        .prepare(`
          SELECT id, name, sku, price, default_discount, tax_percentage, warranty_period,
            quantity_on_hand AS quantityOnHand
          FROM products
          WHERE id = ? AND availability_status = 'Available'
        `)
        .get(productId)
      if (!product) {
        throw Object.assign(new Error('A selected product is no longer available.'), {
          status: 400,
        })
      }
      return { ...product, quantity }
    })
    if (!db.prepare("SELECT 1 FROM services WHERE id = ? AND status = 'Active'").get(serviceId)) {
      throw Object.assign(new Error('Choose an available service.'), { status: 400 })
    }

    const orderId = newRecordId('SST-ORD')
    const subtotal = productRows.reduce(
      (total, item) => total + item.price * item.quantity,
      0,
    )
    const discount = productRows.reduce(
      (total, item) => total + item.default_discount,
      0,
    )
    const tax = productRows.reduce(
      (total, item) =>
        total +
        Math.round(
          (Math.max(0, item.price * item.quantity - item.default_discount) *
            item.tax_percentage) /
            100,
        ),
      0,
    )
    const total = subtotal - discount + tax
    const customerId = transaction(() => {
      validateProductStock(productRows)
      const id = upsertCustomer({
        customerName,
        companyName,
        email,
        phone,
      })
      db.prepare(`
        UPDATE customers SET address = ? WHERE id = ?
      `).run(address, id)
      db.prepare(`
        INSERT INTO orders
          (id, customer_id, service_id, payment_terms, expected_delivery, delivery_address,
           warranty_details, notes, subtotal, tax, discount, total_amount)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        orderId,
        id,
        serviceId,
        paymentTerms,
        expectedDelivery || null,
        deliveryAddress,
        productRows.map((item) => `${item.name}: ${item.warranty_period}`).join('; '),
        typeof request.body.notes === 'string' ? request.body.notes.trim().slice(0, 4000) : '',
        subtotal,
        tax,
        discount,
        total,
      )
      const insertItem = db.prepare(`
        INSERT INTO order_items (id, order_id, product_id, quantity, price, tax_percentage, discount)
        VALUES (?, ?, ?, ?, ?, ?, ?)
      `)
      for (const item of productRows) {
        insertItem.run(
          randomUUID(),
          orderId,
          item.id,
          item.quantity,
          item.price,
          item.tax_percentage,
          item.default_discount,
        )
      }
      db.prepare(`
        INSERT INTO enquiries (id, customer_id, category, subject, description)
        VALUES (?, ?, ?, ?, ?)
      `).run(
        newRecordId('SST-QRY'),
        id,
        'Quote request',
        `Quote request for ${productRows.map((item) => item.name).join(', ')}`,
        `Service requested: ${serviceId}`,
      )
      return id
    })
    response.status(201).json({
      orderId,
      customerId,
      total,
      status: 'NEW',
    })
  } catch (error) {
    next(error)
  }
})

app.use('/api/management', requireEmployee, (request, response, next) => {
  response.setHeader('Cache-Control', 'no-store')
  if (!['GET', 'HEAD'].includes(request.method)) {
    requireSameOrigin(request, response, next)
    return
  }
  next()
})

app.get('/api/management/summary', requireEmployee, (_request, response) => {
  const count = (query) => db.prepare(query).get().count
  response.json({
    totalOrders: count('SELECT COUNT(*) AS count FROM orders'),
    pendingOrders: count("SELECT COUNT(*) AS count FROM orders WHERE status IN ('NEW', 'PROCESSING')"),
    openTickets: count("SELECT COUNT(*) AS count FROM tickets WHERE status IN ('Open', 'In Progress', 'Pending')"),
    resolvedTickets: count("SELECT COUNT(*) AS count FROM tickets WHERE status IN ('Resolved', 'Closed')"),
    newEnquiries: count("SELECT COUNT(*) AS count FROM enquiries WHERE status = 'New'"),
  })
})

app.post('/api/management/import-browser-data', requireAdmin, requireSameOrigin, (request, response, next) => {
  try {
    const legacy = request.body
    if (!legacy || typeof legacy !== 'object' || Array.isArray(legacy)) {
      throw Object.assign(new Error('The saved browser records are invalid.'), {
        status: 400,
      })
    }
    const legacyOrders = legacy.orders || []
    const legacyTickets = legacy.tickets || []
    const legacyQuotes = legacy.quotations || []
    if (
      !Array.isArray(legacyOrders) ||
      !Array.isArray(legacyTickets) ||
      !Array.isArray(legacyQuotes) ||
      [...legacyOrders, ...legacyTickets, ...legacyQuotes].some(
        (record) => !record || typeof record !== 'object' || Array.isArray(record),
      ) ||
      legacyOrders.length > 500 ||
      legacyTickets.length > 500 ||
      legacyQuotes.length > 500
    ) {
      throw Object.assign(new Error('The saved browser records are invalid or exceed the import limit.'), {
        status: 400,
      })
    }

    const safeString = (value, fallback = '', limit = 4000) =>
      typeof value === 'string' ? value.trim().slice(0, limit) : fallback
    const imported = transaction(() => {
      const result = { orders: 0, tickets: 0, enquiries: 0 }
      const findOrCreateCustomer = (record, recordId) => {
        const name = safeString(record.customerName || record.customer, 'Unknown customer', 120)
        const email = safeString(record.email, '', 254).toLowerCase() ||
          `legacy-${recordId.replace(/[^a-z0-9]/gi, '').toLowerCase().slice(0, 80)}@migrated.invalid`
        return upsertCustomer({
          customerName: name,
          companyName: safeString(record.company || record.companyName, '', 160),
          email,
          phone: safeString(record.phone, 'Not provided', 30),
        })
      }

      for (const order of legacyOrders) {
        const id = safeString(order.orderId || order.id, '', 120)
        if (!id) continue
        const customerId = findOrCreateCustomer(order, id)
        const legacyItems = Array.isArray(order.items) ? order.items.slice(0, 50) : []
        if (
          legacyItems.some(
            (item) => !item || typeof item !== 'object' || Array.isArray(item),
          )
        ) {
          throw Object.assign(new Error(`Saved order ${id} contains invalid items.`), {
            status: 400,
          })
        }
        let subtotal = 0
        let tax = 0
        let discount = 0
        const normalizedItems = legacyItems.map((item) => {
          const sku = safeString(item.code || item.sku, '', 120)
          const name = safeString(item.name, 'Migrated product', 180)
          const price = Number(item.unitPrice)
          const quantity = Number(item.qty || item.quantity)
          const taxRate = Number(item.taxRate) || 0
          const itemDiscount = Number(item.discount) || 0
          if (!sku || !Number.isFinite(price) || price < 0 ||
              !Number.isInteger(quantity) || quantity < 1 || quantity > 999 ||
              !Number.isFinite(taxRate) || taxRate < 0) {
            throw Object.assign(
              new Error(`Saved order ${id} contains an invalid product line item.`),
              { status: 400 },
            )
          }
          let product = db.prepare('SELECT id FROM products WHERE sku = ?').get(sku)
          if (!product) {
            const productId = randomUUID()
            db.prepare(`
              INSERT INTO products
                (id, name, brand, sku, price, tax_percentage, warranty_period)
              VALUES (?, ?, ?, ?, ?, ?, ?)
            `).run(
              productId,
              name,
              safeString(item.brand, 'Unspecified', 100),
              sku,
              price,
              taxRate,
              item.warrantyYears ? `${item.warrantyYears} years` : '',
            )
            product = { id: productId }
          }
          const base = price * quantity
          const taxable = Math.max(0, base - itemDiscount)
          subtotal += base
          tax += Math.round((taxable * taxRate) / 100)
          discount += itemDiscount
          return {
            productId: product.id,
            price,
            quantity,
            taxRate,
            discount: itemDiscount,
            warranty: item.warrantyYears ? `${item.warrantyYears} years` : '',
          }
        }).filter(Boolean)
        const orderStatus = allowedOrderStatuses.includes(order.status)
          ? order.status
          : 'NEW'
        const serviceName = safeString(order.service, '', 180)
        const service = serviceName
          ? db.prepare('SELECT id FROM services WHERE name = ? COLLATE NOCASE').get(serviceName)
          : null
        const total = Number.isFinite(Number(order.total))
          ? Number(order.total)
          : Math.max(0, subtotal - discount + tax)
        const assigned = safeString(order.assignedTo, '', 254).toLowerCase()
        const assignedEmployee = db
          .prepare('SELECT email FROM employees WHERE email = ?')
          .get(assigned)?.email || null
        const legacyNotes = [
          safeString(order.notes, '', 3500),
          assigned && !assignedEmployee ? `Legacy assignee: ${assigned}` : '',
        ].filter(Boolean).join('\n')
        const inserted = db.prepare(`
          INSERT OR IGNORE INTO orders
            (id, customer_id, service_id, status, assigned_employee, payment_terms,
             expected_delivery, delivery_address, warranty_details, tracking_id,
             notes, subtotal, tax, discount, total_amount)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(
          id,
          customerId,
          service?.id || null,
          orderStatus,
          assignedEmployee,
          safeString(order.paymentTerm, '', 100),
          safeString(order.expectedDelivery, '', 30) || null,
          safeString(order.deliveryAddress, '', 1000),
          normalizedItems.map((item) => item.warranty).filter(Boolean).join('; '),
          safeString(order.trackingId || order.courierNo, '', 160),
          legacyNotes,
          subtotal,
          tax,
          discount,
          Math.max(0, total),
        )
        if (inserted.changes) {
          result.orders += 1
          db.prepare('UPDATE customers SET address = ? WHERE id = ?').run(
            safeString(order.address, '', 1000),
            customerId,
          )
          const insertItem = db.prepare(`
            INSERT INTO order_items (id, order_id, product_id, quantity, price, tax_percentage, discount)
            VALUES (?, ?, ?, ?, ?, ?, ?)
          `)
          for (const item of normalizedItems) {
            insertItem.run(
              randomUUID(),
              id,
              item.productId,
              item.quantity,
              item.price,
              item.taxRate,
              item.discount,
            )
          }
        }
      }

      for (const quote of legacyQuotes) {
        const id = safeString(quote.id, '', 120)
        if (!id) continue
        const customerId = findOrCreateCustomer(quote, id)
        const legacyStatus = safeString(quote.status).toUpperCase()
        const status = ['SENT', 'APPROVED', 'REJECTED'].includes(legacyStatus)
          ? 'Responded'
          : legacyStatus === 'IN_REVIEW'
            ? 'In Progress'
            : legacyStatus === 'COMPLETED'
              ? 'Closed'
              : 'New'
        const inserted = db.prepare(`
          INSERT OR IGNORE INTO enquiries (id, customer_id, category, subject, description, status)
          VALUES (?, ?, ?, ?, ?, ?)
        `).run(
          id,
          customerId,
          safeString(quote.service, 'Quote request', 100),
          `Quotation ${id}`,
          safeString(quote.notes, 'Imported quotation from the previous browser portal.'),
          status,
        )
        result.enquiries += inserted.changes
      }

      const legacyTicketStatuses = {
        ASSIGNED: 'Open',
        NEW: 'Open',
        IN_PROGRESS: 'In Progress',
        WAITING_FOR_CUSTOMER: 'Pending',
        RESOLVED: 'Resolved',
        CLOSED: 'Closed',
      }
      for (const ticket of legacyTickets) {
        const id = safeString(ticket.ticketNo || ticket.id, '', 120)
        if (!id) continue
        const customerId = findOrCreateCustomer(ticket, id)
        const rawPriority = safeString(ticket.priority, 'Medium', 20).toLowerCase()
        const priority = allowedPriorities.find(
          (value) => value.toLowerCase() === rawPriority,
        ) || 'Medium'
        const status =
          legacyTicketStatuses[safeString(ticket.status).toUpperCase()] || 'Open'
        const assigned = safeString(ticket.assignedTo, '', 254).toLowerCase()
        const assignedEmployee = db
          .prepare('SELECT email FROM employees WHERE email = ?')
          .get(assigned)?.email || null
        const inserted = db.prepare(`
          INSERT OR IGNORE INTO tickets
            (id, customer_id, category, subject, description, priority, assigned_employee, status)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        `).run(
          id,
          customerId,
          safeString(ticket.serviceType, 'Other', 100),
          safeString(ticket.issue, 'Imported support ticket', 200),
          safeString(ticket.description, 'Imported from the previous browser portal.'),
          priority,
          assignedEmployee,
          status,
        )
        if (inserted.changes) {
          db.prepare(`
            INSERT INTO ticket_history (id, ticket_id, employee_email, status, response)
            VALUES (?, ?, ?, ?, ?)
          `).run(
            randomUUID(),
            id,
            'Legacy import',
            status,
            safeString(ticket.response, 'Imported from the previous browser portal.'),
          )
          result.tickets += 1
        }
      }
      return result
    })
    response.json(imported)
  } catch (error) {
    next(error)
  }
})

const collectionQueries = {
  tickets: `
    SELECT t.id, t.category, t.subject, t.description, t.priority, t.assigned_employee AS assignedEmployee,
      t.status, t.resolution_notes AS resolutionNotes, t.attachment_name AS attachmentName,
      t.created_at AS createdAt, t.updated_at AS updatedAt,
      c.name AS customerName, c.company_name AS companyName, c.email, c.contact_number AS phone
    FROM tickets t JOIN customers c ON c.id = t.customer_id
    ORDER BY t.created_at DESC LIMIT 250
  `,
  orders: `
    SELECT o.id, o.status, o.assigned_employee AS assignedEmployee, o.payment_terms AS paymentTerms,
      o.expected_delivery AS expectedDelivery, o.delivery_address AS deliveryAddress,
      o.warranty_details AS warrantyDetails, o.tracking_id AS trackingId, o.notes,
      o.subtotal, o.tax, o.discount, o.total_amount AS totalAmount,
      o.created_at AS createdAt, o.updated_at AS updatedAt,
      c.name AS customerName, c.company_name AS companyName, c.email,
      c.contact_number AS phone, s.name AS serviceName,
      (SELECT group_concat(oi.quantity || 'x ' || p.name, ', ')
        FROM order_items oi JOIN products p ON p.id = oi.product_id
        WHERE oi.order_id = o.id) AS itemsSummary
    FROM orders o JOIN customers c ON c.id = o.customer_id
      LEFT JOIN services s ON s.id = o.service_id
    ORDER BY o.created_at DESC LIMIT 250
  `,
  enquiries: `
    SELECT e.id, e.category, e.subject, e.description, e.status,
      e.employee_remarks AS employeeRemarks, e.submitted_at AS submittedAt,
      e.updated_at AS updatedAt, c.name AS customerName, c.company_name AS companyName,
      c.email, c.contact_number AS phone
    FROM enquiries e JOIN customers c ON c.id = e.customer_id
    ORDER BY e.submitted_at DESC LIMIT 250
  `,
  products: `
    SELECT id, name, brand, model, sku, description, price,
      default_discount AS defaultDiscount,
      tax_percentage AS taxRate, warranty_period AS warrantyPeriod,
      availability_status AS availabilityStatus,
      quantity_on_hand AS quantityOnHand, created_at AS createdAt
    FROM products ORDER BY name LIMIT 250
  `,
  services: `
    SELECT id, name, description, category, price, status
    FROM services ORDER BY name LIMIT 250
  `,
  customers: `
    SELECT id, name, company_name AS companyName, email,
      contact_number AS phone, address, city, pincode, created_at AS createdAt
    FROM customers ORDER BY created_at DESC LIMIT 250
  `,
}

app.get('/api/management/employees', requireEmployee, requireAdmin, (_request, response) => {
  response.json(
    db.prepare(`
      SELECT e.id, e.name, e.email, e.role, e.is_active = 1 AS isActive,
        EXISTS (
          SELECT 1 FROM employee_credentials c
          WHERE c.employee_email = e.email
        ) AS hasPassword,
        e.created_at AS createdAt, e.created_by_admin_id AS createdByAdminId,
        creator.name AS createdByName
      FROM employees e
      LEFT JOIN employees creator ON creator.id = e.created_by_admin_id
      ORDER BY e.created_at, e.rowid
    `).all(),
  )
})

app.post(
  '/api/management/employees',
  requireEmployee,
  requireAdmin,
  requireSameOrigin,
  (request, response, next) => {
    try {
      const name = text(request.body?.name, 'Name', 120)
      const email = emailAddress(request.body?.email)
      const role = request.body?.role
      if (role !== 'Admin' && role !== 'Employee') {
        throw Object.assign(new Error('Choose Admin or Employee as the role.'), { status: 400 })
      }
      if (db.prepare('SELECT 1 FROM employees WHERE email = ?').get(email)) {
        response.status(409).json({ error: 'An account already exists for that email address.' })
        return
      }

      const id = randomUUID()
      const authSubject = `local:${id}`
      const adminId = request.session.employee.id
      db.exec('BEGIN IMMEDIATE')
      try {
        db.prepare(`
          INSERT INTO employees
            (id, auth_subject, name, email, role, is_active, created_by_admin_id)
          VALUES (?, ?, ?, ?, ?, 0, ?)
        `).run(id, authSubject, name, email, role, adminId)
        const token = createPasswordSetupToken(db, email, adminId, 'invite')
        db.exec('COMMIT')
        response.status(201).json({
          employee: db.prepare(`
            SELECT id, name, email, role, is_active = 1 AS isActive,
              0 AS hasPassword, created_at AS createdAt,
              created_by_admin_id AS createdByAdminId
            FROM employees WHERE id = ?
          `).get(id),
          setupUrl: `${appOrigin}/?setup=${encodeURIComponent(token)}`,
        })
      } catch (error) {
        db.exec('ROLLBACK')
        throw error
      }
    } catch (error) {
      if (error.code?.includes('CONSTRAINT')) {
        response.status(409).json({ error: 'An account already exists for that email address.' })
        return
      }
      next(error)
    }
  },
)

app.patch(
  '/api/management/employees/:id',
  requireEmployee,
  requireAdmin,
  requireSameOrigin,
  (request, response, next) => {
    try {
      const id = text(request.params.id, 'User ID', 80)
      const name = text(request.body?.name, 'Name', 120)
      const email = emailAddress(request.body?.email)
      const role = request.body?.role
      const isActive = request.body?.isActive
      if (role !== 'Admin' && role !== 'Employee') {
        throw Object.assign(new Error('Choose Admin or Employee as the role.'), { status: 400 })
      }
      if (typeof isActive !== 'boolean') {
        throw Object.assign(new Error('Choose whether the account is active.'), { status: 400 })
      }
      db.exec('BEGIN IMMEDIATE')
      try {
        const existing = db.prepare(`
          SELECT id, email, role, is_active AS isActive FROM employees WHERE id = ?
        `).get(id)
        if (!existing) {
          db.exec('ROLLBACK')
          response.status(404).json({ error: 'Employee account was not found.' })
          return
        }
        const retainsAdmin = role === 'Admin' && isActive
        if (!retainsAdmin && existing.role === 'Admin' && existing.isActive === 1) {
          const otherActiveAdmin = db.prepare(`
            SELECT 1 FROM employees
            WHERE role = 'Admin' AND is_active = 1 AND id <> ? LIMIT 1
          `).get(id)
          if (!otherActiveAdmin) {
            db.exec('ROLLBACK')
            response.status(409).json({ error: 'Keep at least one active administrator account.' })
            return
          }
        }
        db.prepare(`
          UPDATE employees
          SET name = ?, email = ?, role = ?, is_active = ?,
            auth_subject = CASE WHEN auth_subject LIKE 'local:%'
              THEN 'local:' || ? ELSE auth_subject END,
            updated_at = CURRENT_TIMESTAMP
          WHERE id = ?
        `).run(name, email, role, isActive ? 1 : 0, email, id)
        if (!isActive) {
          db.prepare(
            'DELETE FROM employee_password_setup_tokens WHERE employee_email = ?',
          ).run(email)
        }
        db.exec('COMMIT')
      } catch (error) {
        db.exec('ROLLBACK')
        throw error
      }
      response.json(
        db.prepare(`
          SELECT id, name, email, role, is_active = 1 AS isActive,
            EXISTS (
              SELECT 1 FROM employee_credentials c
              WHERE c.employee_email = employees.email
            ) AS hasPassword,
            created_at AS createdAt, created_by_admin_id AS createdByAdminId
          FROM employees WHERE id = ?
        `).get(id),
      )
    } catch (error) {
      if (error.code?.includes('CONSTRAINT')) {
        response.status(409).json({ error: 'An account already exists for that email address.' })
        return
      }
      next(error)
    }
  },
)

app.post(
  '/api/management/employees/:id/password-reset',
  requireEmployee,
  requireAdmin,
  requireSameOrigin,
  (request, response, next) => {
    try {
      const id = text(request.params.id, 'User ID', 80)
      const employee = db.prepare(`
        SELECT e.email,
          EXISTS (
            SELECT 1 FROM employee_credentials c
            WHERE c.employee_email = e.email
          ) AS hasPassword
        FROM employees e WHERE e.id = ?
      `).get(id)
      if (!employee) {
        response.status(404).json({ error: 'Employee account was not found.' })
        return
      }
      const purpose = employee.hasPassword ? 'reset' : 'invite'
      db.exec('BEGIN IMMEDIATE')
      let token
      try {
        token = createPasswordSetupToken(
          db,
          employee.email,
          request.session.employee.id,
          purpose,
        )
        db.exec('COMMIT')
      } catch (error) {
        db.exec('ROLLBACK')
        throw error
      }
      response.json({
        setupUrl: `${appOrigin}/?setup=${encodeURIComponent(token)}`,
      })
    } catch (error) {
      next(error)
    }
  },
)

app.get('/api/management/:collection', requireEmployee, (request, response, next) => {
  const query = collectionQueries[request.params.collection]
  if (!query) {
    response.status(404).json({ error: 'Management collection was not found.' })
    return
  }
  try {
    const rows = db.prepare(query).all()
    const search = String(request.query.q || '').trim().toLowerCase()
    response.json(
      search
        ? rows.filter((row) =>
            Object.values(row).some((value) =>
              String(value ?? '').toLowerCase().includes(search),
            ),
          )
        : rows,
    )
  } catch (error) {
    next(error)
  }
})

app.get('/api/management/tickets/:id/history', requireEmployee, (request, response) => {
  response.json(
    db.prepare(`
      SELECT employee_email AS employeeEmail, status, response, created_at AS createdAt
      FROM ticket_history WHERE ticket_id = ? ORDER BY created_at
    `).all(request.params.id),
  )
})

app.get('/api/management/tickets/:id/attachment', requireEmployee, async (request, response, next) => {
  try {
    const row = db
      .prepare('SELECT attachment_name, attachment_path FROM tickets WHERE id = ?')
      .get(request.params.id)
    if (!row?.attachment_path || !row.attachment_name) {
      response.status(404).json({ error: 'No attachment is available for this ticket.' })
      return
    }
    const resolvedPath = path.resolve(row.attachment_path)
    if (!resolvedPath.startsWith(`${uploadDirectory}${path.sep}`)) {
      throw new Error('Ticket attachment path is outside the attachment storage directory.')
    }
    await readFile(resolvedPath)
    response.download(resolvedPath, row.attachment_name, (error) => {
      if (error) next(error)
    })
  } catch (error) {
    next(error)
  }
})

app.put('/api/management/tickets/:id', requireEmployee, requireSameOrigin, (request, response, next) => {
  try {
    const status = text(request.body.status, 'Ticket status', 30)
    if (!allowedTicketStatuses.includes(status)) {
      throw Object.assign(new Error('Choose a valid ticket status.'), { status: 400 })
    }
    const assignedEmployee = employeeAssignment(request.body.assignedEmployee)
    const responseText =
      typeof request.body.response === 'string'
        ? request.body.response.trim().slice(0, 4000)
        : ''
    const resolutionNotes =
      typeof request.body.resolutionNotes === 'string'
        ? request.body.resolutionNotes.trim().slice(0, 4000)
        : ''
    const result = transaction(() => {
      const update = db.prepare(`
        UPDATE tickets SET status = ?, assigned_employee = ?, resolution_notes = ?,
          updated_at = CURRENT_TIMESTAMP
        WHERE id = ?
      `).run(status, assignedEmployee || null, resolutionNotes, request.params.id)
      if (!update.changes) return false
      db.prepare(`
        INSERT INTO ticket_history (id, ticket_id, employee_email, status, response)
        VALUES (?, ?, ?, ?, ?)
      `).run(
        randomUUID(),
        request.params.id,
        request.session.employee.email,
        status,
        responseText,
      )
      return true
    })
    if (!result) {
      response.status(404).json({ error: 'Ticket was not found.' })
      return
    }
    response.json({ status })
  } catch (error) {
    next(error)
  }
})

app.put('/api/management/orders/:id', requireEmployee, requireSameOrigin, (request, response, next) => {
  try {
    const status = text(request.body.status, 'Order status', 30)
    if (!allowedOrderStatuses.includes(status)) {
      throw Object.assign(new Error('Choose a valid order status.'), { status: 400 })
    }
    const assignedEmployee = employeeAssignment(request.body.assignedEmployee)
    const trackingId =
      typeof request.body.trackingId === 'string'
        ? request.body.trackingId.trim().slice(0, 160)
        : ''
    const updated = transaction(() => {
      const order = db.prepare(`
        SELECT status, stock_deducted AS stockDeducted
        FROM orders WHERE id = ?
      `).get(request.params.id)
      if (!order) return false

      let stockDeducted = order.stockDeducted === 1
      const statusChanged = status !== order.status
      const returnsToPending =
        order.status === 'PROCESSING' && ['NEW', 'CANCELLED'].includes(status)

      if (statusChanged && status === 'PROCESSING' && !stockDeducted) {
        stockDeducted = adjustOrderStock(request.params.id, -1)
      } else if (
        statusChanged &&
        ['SHIPPED', 'COMPLETED'].includes(status) &&
        !stockDeducted
      ) {
        throw Object.assign(
          new Error('Move the order to PROCESSING to reserve stock before shipping or completing it.'),
          { status: 409 },
        )
      } else if (statusChanged && stockDeducted && returnsToPending) {
        adjustOrderStock(request.params.id, 1)
        stockDeducted = false
      }

      db.prepare(`
        UPDATE orders SET status = ?, assigned_employee = ?, tracking_id = ?,
          stock_deducted = ?, updated_at = CURRENT_TIMESTAMP
        WHERE id = ?
      `).run(
        status,
        assignedEmployee || null,
        trackingId,
        stockDeducted ? 1 : 0,
        request.params.id,
      )
      return true
    })
    if (!updated) {
      response.status(404).json({ error: 'Order was not found.' })
      return
    }
    response.json({ status })
  } catch (error) {
    next(error)
  }
})

app.put('/api/management/enquiries/:id', requireEmployee, requireSameOrigin, (request, response, next) => {
  try {
    const status = text(request.body.status, 'Enquiry status', 40)
    const employeeRemarks =
      typeof request.body.employeeRemarks === 'string'
        ? request.body.employeeRemarks.trim().slice(0, 4000)
        : ''
    const result = db.prepare(`
      UPDATE enquiries SET status = ?, employee_remarks = ?, updated_at = CURRENT_TIMESTAMP
      WHERE id = ?
    `).run(status, employeeRemarks, request.params.id)
    if (!result.changes) {
      response.status(404).json({ error: 'Enquiry was not found.' })
      return
    }
    response.json({ status })
  } catch (error) {
    next(error)
  }
})

app.post('/api/management/products', requireAdmin, (request, response, next) => {
  try {
    const product = {
      id: randomUUID(),
      name: text(request.body.name, 'Product name', 180),
      brand: text(request.body.brand, 'Brand', 100),
      model: String(request.body.model || '').trim().slice(0, 120),
      sku: text(request.body.sku, 'Item code / SKU', 120),
      description: String(request.body.description || '').trim().slice(0, 4000),
      price: Number(request.body.price),
      defaultDiscount: Number(request.body.defaultDiscount || 0),
      taxRate: Number(request.body.taxRate),
      warrantyPeriod: String(request.body.warrantyPeriod || '').trim().slice(0, 120),
      availabilityStatus: request.body.availabilityStatus || 'Available',
      quantityOnHand: stockQuantity(request.body.quantityOnHand),
    }
    if (
      !Number.isFinite(product.price) ||
      product.price < 0 ||
      !Number.isFinite(product.defaultDiscount) ||
      product.defaultDiscount < 0 ||
      product.defaultDiscount > product.price ||
      !Number.isFinite(product.taxRate) ||
      product.taxRate < 0 ||
      !['Available', 'Unavailable', 'Discontinued'].includes(product.availabilityStatus)
    ) {
      throw Object.assign(new Error('Enter valid product pricing and availability.'), {
        status: 400,
      })
    }
    db.prepare(`
      INSERT INTO products
        (id, name, brand, model, sku, description, price, default_discount,
         tax_percentage, warranty_period, availability_status, quantity_on_hand)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      product.id,
      product.name,
      product.brand,
      product.model,
      product.sku,
      product.description,
      product.price,
      product.defaultDiscount,
      product.taxRate,
      product.warrantyPeriod,
      product.availabilityStatus,
      product.quantityOnHand,
    )
    response.status(201).json(product)
  } catch (error) {
    next(error)
  }
})

app.put('/api/management/products/:id', requireAdmin, (request, response, next) => {
  try {
    const price = Number(request.body.price)
    const defaultDiscount = Number(request.body.defaultDiscount || 0)
    const taxRate = Number(request.body.taxRate)
    const availabilityStatus = request.body.availabilityStatus || 'Available'
    const quantityOnHand = stockQuantity(request.body.quantityOnHand)
    if (
      !Number.isFinite(price) ||
      price < 0 ||
      !Number.isFinite(defaultDiscount) ||
      defaultDiscount < 0 ||
      defaultDiscount > price ||
      !Number.isFinite(taxRate) ||
      taxRate < 0 ||
      !['Available', 'Unavailable', 'Discontinued'].includes(availabilityStatus)
    ) {
      throw Object.assign(new Error('Enter valid product pricing and availability.'), {
        status: 400,
      })
    }
    const result = db.prepare(`
      UPDATE products SET name = ?, brand = ?, model = ?, description = ?, price = ?,
        default_discount = ?, tax_percentage = ?, warranty_period = ?, availability_status = ?,
        quantity_on_hand = ?,
        updated_at = CURRENT_TIMESTAMP
      WHERE id = ?
    `).run(
      text(request.body.name, 'Product name', 180),
      text(request.body.brand, 'Brand', 100),
      String(request.body.model || '').trim().slice(0, 120),
      String(request.body.description || '').trim().slice(0, 4000),
      price,
      defaultDiscount,
      taxRate,
      String(request.body.warrantyPeriod || '').trim().slice(0, 120),
      availabilityStatus,
      quantityOnHand,
      request.params.id,
    )
    if (!result.changes) {
      response.status(404).json({ error: 'Product was not found.' })
      return
    }
    response.json({ id: request.params.id })
  } catch (error) {
    next(error)
  }
})

app.delete('/api/management/products/:id', requireAdmin, (request, response, next) => {
  try {
    const deleted = transaction(() => {
      const product = db.prepare('SELECT id FROM products WHERE id = ?').get(request.params.id)
      if (!product) return false

      const orderCount = db.prepare(`
        SELECT COUNT(*) AS count
        FROM order_items WHERE product_id = ?
      `).get(request.params.id).count
      if (orderCount > 0) {
        throw Object.assign(
          new Error('This product is used by existing orders. Mark it Discontinued to keep order history.'),
          { status: 409 },
        )
      }

      db.prepare('DELETE FROM products WHERE id = ?').run(request.params.id)
      return true
    })
    if (!deleted) {
      response.status(404).json({ error: 'Product was not found.' })
      return
    }
    response.status(204).end()
  } catch (error) {
    next(error)
  }
})

app.post('/api/management/services', requireAdmin, (request, response, next) => {
  try {
    const service = {
      id: randomUUID(),
      name: text(request.body.name, 'Service name', 180),
      description: String(request.body.description || '').trim().slice(0, 4000),
      category: text(request.body.category, 'Service category', 100),
      price:
        request.body.price === '' || request.body.price == null
          ? null
          : Number(request.body.price),
      status: request.body.status || 'Active',
    }
    if (
      (service.price !== null &&
        (!Number.isFinite(service.price) || service.price < 0)) ||
      !['Active', 'Inactive'].includes(service.status)
    ) {
      throw Object.assign(new Error('Enter valid service pricing and status.'), {
        status: 400,
      })
    }
    db.prepare(`
      INSERT INTO services (id, name, description, category, price, status)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(
      service.id,
      service.name,
      service.description,
      service.category,
      service.price,
      service.status,
    )
    response.status(201).json(service)
  } catch (error) {
    next(error)
  }
})

app.put('/api/management/services/:id', requireAdmin, (request, response, next) => {
  try {
    const price =
      request.body.price === '' || request.body.price == null
        ? null
        : Number(request.body.price)
    const status = request.body.status || 'Active'
    if (
      (price !== null && (!Number.isFinite(price) || price < 0)) ||
      !['Active', 'Inactive'].includes(status)
    ) {
      throw Object.assign(new Error('Enter valid service pricing and status.'), {
        status: 400,
      })
    }
    const result = db.prepare(`
      UPDATE services SET name = ?, description = ?, category = ?, price = ?,
        status = ?, updated_at = CURRENT_TIMESTAMP
      WHERE id = ?
    `).run(
      text(request.body.name, 'Service name', 180),
      String(request.body.description || '').trim().slice(0, 4000),
      text(request.body.category, 'Service category', 100),
      price,
      status,
      request.params.id,
    )
    if (!result.changes) {
      response.status(404).json({ error: 'Service was not found.' })
      return
    }
    response.json({ id: request.params.id })
  } catch (error) {
    next(error)
  }
})

app.use('/api', (_request, response) => {
  response.status(404).json({ error: 'API endpoint was not found.' })
})

if (existsSync(buildDirectory)) {
  app.use(express.static(buildDirectory))
  app.use((request, response, next) => {
    if (request.method !== 'GET' || request.path.startsWith('/api/')) {
      next()
      return
    }
    response.sendFile(path.join(buildDirectory, 'index.html'))
  })
}

app.use((error, _request, response, next) => {
  if (response.headersSent) {
    next(error)
    return
  }
  if (error instanceof multer.MulterError) {
    response
      .status(error.code === 'LIMIT_FILE_SIZE' ? 413 : 400)
      .json({ error: error.code === 'LIMIT_FILE_SIZE' ? 'Attachment must be 10 MB or smaller.' : error.message })
    return
  }
  const status = Number(error.status) || 500
  if (status >= 500) console.error('Portal API error:', error)
  response.status(status).json({
    error:
      status >= 500 && process.env.NODE_ENV === 'production'
        ? 'The request could not be completed.'
        : error.message,
  })
})

app.listen(port, host, () => {
  console.log(`S.S. Technologies API listening on ${host}:${port}`)
  if (!db.prepare(`
    SELECT 1 FROM employees e
    JOIN employee_credentials c ON c.employee_email = e.email
    WHERE e.is_active = 1 LIMIT 1
  `).get()) {
    console.warn('Employee sign-in is disabled until an active employee password is set.')
  }
})
