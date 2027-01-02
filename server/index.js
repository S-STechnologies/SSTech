import 'dotenv/config'
import { randomBytes, randomUUID, scryptSync, timingSafeEqual } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { mkdir, readFile, unlink, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { Readable } from 'node:stream'
import { del, get as getBlob, put as putBlob } from '@vercel/blob'
import express from 'express'
import session from 'express-session'
import multer from 'multer'
import { db, ensureDatabaseReady } from './db.js'
import {
  createPasswordSetupToken,
  hashEmployeePassword,
  hashPasswordSetupToken,
  seedEmployeeAccounts,
} from './employeeAccounts.js'
import { sendAdminNotificationEmail, sendAssignmentEmail } from './mailer.js'

const app = express()
const port = Number(process.env.PORT || 3001)
const host =
  process.env.HOST ||
  (process.env.NODE_ENV === 'production' ? '0.0.0.0' : '127.0.0.1')
const isVercel = Boolean(process.env.VERCEL)
const blobToken = process.env.BLOB_READ_WRITE_TOKEN?.trim() || ''
const blobAccess = process.env.BLOB_ACCESS === 'public' ? 'public' : 'private'

const rawAppOrigins = (process.env.APP_ORIGIN || 'http://127.0.0.1:5173')
  .split(',')
  .map((value) => value.trim())
  .filter(Boolean)
if (rawAppOrigins.length === 0) {
  throw new Error('APP_ORIGIN must contain at least one valid origin.')
}
const allowedAppOrigins = new Set()
const parsedAppOrigins = rawAppOrigins.map((value) => {
  const url = new URL(value)
  if (url.pathname !== '/' || url.search || url.hash) {
    throw new Error('APP_ORIGIN must be an origin without a path or query string.')
  }
  allowedAppOrigins.add(url.origin)
  return url
})
if (process.env.NODE_ENV !== 'production') {
  const localHostAliases = {
    localhost: '127.0.0.1',
    '127.0.0.1': 'localhost',
  }
  for (const originUrl of parsedAppOrigins) {
    const aliasHostname = localHostAliases[originUrl.hostname]
    if (aliasHostname) {
      const aliasUrl = new URL(originUrl)
      aliasUrl.hostname = aliasHostname
      allowedAppOrigins.add(aliasUrl.origin)
    }
  }
  const localApiHost = host === '0.0.0.0' ? '127.0.0.1' : host
  allowedAppOrigins.add(`http://${localApiHost}:${port}`)
  if (localHostAliases[localApiHost]) {
    allowedAppOrigins.add(`http://${localHostAliases[localApiHost]}:${port}`)
  }
}

const appPublicUrl = (
  process.env.APP_PUBLIC_URL ||
  parsedAppOrigins[0].origin
).trim().replace(/\/$/, '')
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
const allowedAttachmentExtensions = new Set([
  '.jpg',
  '.jpeg',
  '.png',
  '.webp',
  '.pdf',
  '.doc',
  '.docx',
])
const allowedAttachmentMimeTypes = new Set([
  'image/jpeg',
  'image/png',
  'image/webp',
  'application/pdf',
  'application/msword',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
])

function readLocalEmployeeAccounts() {
  const envAccounts = process.env.EMPLOYEE_ACCOUNTS_JSON?.trim()
  let rawAccounts
  let sourceLabel
  if (envAccounts) {
    rawAccounts = envAccounts
    sourceLabel = 'EMPLOYEE_ACCOUNTS_JSON'
  } else {
    const accountsPath = path.resolve('./.employee-accounts.json')
    if (!existsSync(accountsPath)) return []
    rawAccounts = readFileSync(accountsPath, 'utf8')
    sourceLabel = '.employee-accounts.json'
  }

  let parsedAccounts
  try {
    parsedAccounts = JSON.parse(rawAccounts)
  } catch {
    throw new Error(`${sourceLabel} must contain a valid JSON array.`)
  }
  if (!Array.isArray(parsedAccounts)) {
    throw new Error(`${sourceLabel} must contain a valid JSON array.`)
  }

  const emails = new Set()
  return parsedAccounts.map((account, index) => {
    const name = typeof account?.name === 'string' ? account.name.trim() : ''
    const email =
      typeof account?.email === 'string' ? account.email.trim().toLowerCase() : ''
    const password = typeof account?.password === 'string' ? account.password : ''
    const role =
      account?.role === 'Admin'
        ? 'Admin'
        : account?.role === 'Employee'
          ? 'Employee'
          : ''
    if (!name || name.length > 120 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      throw new Error(`Local employee account ${index + 1} needs a valid name and email.`)
    }
    if (password.length < 6 || password.length > 256) {
      throw new Error(
        `Local employee account ${email} needs a password between 6 and 256 characters.`,
      )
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
if (
  process.env.NODE_ENV === 'production' &&
  !parsedAppOrigins.every((url) => url.origin.startsWith('https://'))
) {
  throw new Error('Production requires an HTTPS APP_ORIGIN.')
}
if (process.env.NODE_ENV === 'production' || isVercel) {
  app.set('trust proxy', 1)
}

let serverInitPromise = null

function ensureInitialized() {
  if (!serverInitPromise) {
    serverInitPromise = (async () => {
      await ensureDatabaseReady()
      await seedEmployeeAccounts(db, localEmployeeAccounts)
      await db.run('DELETE FROM sessions WHERE expires_at <= ?', [Date.now()])
      if (process.env.NODE_ENV === 'production') {
        const adminRow = await db.get(`
          SELECT COUNT(*) AS count
          FROM employees e
          JOIN employee_credentials c ON c.employee_email = e.email
          WHERE e.role = 'Admin' AND e.is_active = 1
        `)
        if (Number(adminRow?.count || 0) === 0) {
          throw new Error(
            'Production requires at least one active administrator account with credentials configured.',
          )
        }
      }
    })().catch((error) => {
      serverInitPromise = null
      throw error
    })
  }
  return serverInitPromise
}

if (!isVercel) {
  const sessionCleanup = setInterval(() => {
    ensureInitialized()
      .then(() => db.run('DELETE FROM sessions WHERE expires_at <= ?', [Date.now()]))
      .catch(() => {})
  }, 15 * 60 * 1000)
  sessionCleanup.unref()
}

class LibSQLSessionStore extends session.Store {
  get(id, callback) {
    ensureInitialized()
      .then(async () => {
        const row = await db.get(
          'SELECT session_data, expires_at FROM sessions WHERE sid = ?',
          [id],
        )
        if (!row || Number(row.expires_at) <= Date.now()) {
          await db.run('DELETE FROM sessions WHERE sid = ?', [id])
          callback(null, null)
          return
        }
        callback(null, JSON.parse(row.session_data))
      })
      .catch((error) => callback(error))
  }

  set(id, value, callback = () => {}) {
    ensureInitialized()
      .then(async () => {
        const expiresAt = value.cookie?.expires
          ? new Date(value.cookie.expires).getTime()
          : Date.now() + sessionDuration
        await db.run(
          `INSERT INTO sessions (sid, session_data, expires_at)
          VALUES (?, ?, ?)
          ON CONFLICT(sid) DO UPDATE SET
            session_data = excluded.session_data,
            expires_at = excluded.expires_at`,
          [id, JSON.stringify(value), expiresAt],
        )
        callback(null)
      })
      .catch((error) => callback(error))
  }

  touch(id, value, callback = () => {}) {
    this.set(id, value, callback)
  }

  destroy(id, callback = () => {}) {
    ensureInitialized()
      .then(async () => {
        await db.run('DELETE FROM sessions WHERE sid = ?', [id])
        callback(null)
      })
      .catch((error) => callback(error))
  }
}

app.disable('x-powered-by')
app.use(async (request, _response, next) => {
  if (request.path.startsWith('/api/')) {
    try {
      await ensureInitialized()
    } catch (error) {
      next(error)
      return
    }
  }
  next()
})
app.use(express.json({ limit: '1mb' }))
app.use(
  session({
    name: 'sst.sid',
    secret: sessionSecret,
    store: new LibSQLSessionStore(),
    resave: false,
    saveUninitialized: false,
    rolling: true,
    cookie: {
      httpOnly: true,
      secure: process.env.NODE_ENV === 'production' || isVercel,
      sameSite: 'lax',
      maxAge: sessionDuration,
    },
  }),
)
const rateLimitBuckets = new Map()

function createRateLimiter({ max, windowMs, message }) {
  return (request, response, next) => {
    const key = `${request.path}:${request.ip || request.socket?.remoteAddress || 'unknown'}`
    const now = Date.now()
    const recent = (rateLimitBuckets.get(key) || []).filter((ts) => now - ts < windowMs)
    if (recent.length >= max) {
      response.status(429).json({ error: message })
      return
    }
    recent.push(now)
    rateLimitBuckets.set(key, recent)
    if (rateLimitBuckets.size > 5000) {
      for (const [k, timestamps] of rateLimitBuckets) {
        if (!timestamps.some((ts) => now - ts < windowMs)) rateLimitBuckets.delete(k)
      }
    }
    next()
  }
}

const loginRateLimit = createRateLimiter({
  max: 10,
  windowMs: 15 * 60 * 1000,
  message: 'Too many sign-in attempts. Please wait 15 minutes and try again.',
})

const submissionRateLimit = createRateLimiter({
  max: 12,
  windowMs: 15 * 60 * 1000,
  message: 'Too many submissions from your network. Please wait a few minutes and try again.',
})

app.use((_request, response, next) => {
  response.setHeader('X-Content-Type-Options', 'nosniff')
  response.setHeader('X-Frame-Options', 'DENY')
  response.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin')
  response.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()')
  if (process.env.NODE_ENV === 'production' || isVercel) {
    response.setHeader('Strict-Transport-Security', 'max-age=63072000; includeSubDomains; preload')
  }
  next()
})

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: isVercel ? 4 * 1024 * 1024 : 10 * 1024 * 1024, files: 1 },
  fileFilter: (_request, file, callback) => {
    const ext = path.extname(file.originalname || '').toLowerCase()
    if (
      !allowedAttachmentMimeTypes.has(file.mimetype) ||
      !allowedAttachmentExtensions.has(ext)
    ) {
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

async function employeeAssignment(value) {
  const email = typeof value === 'string' ? value.trim().toLowerCase() : ''
  if (!email) return null
  const employee = await db.get(
    'SELECT email FROM employees WHERE email = ? AND is_active = 1',
    [email],
  )
  if (!employee) {
    throw Object.assign(
      new Error('Assign the record to an active employee email address.'),
      { status: 400 },
    )
  }
  return employee.email
}

async function activeEmployee(employee) {
  const email =
    typeof employee?.email === 'string' ? employee.email.trim().toLowerCase() : ''
  const id = typeof employee?.id === 'string' ? employee.id : ''
  if (!email || !id) return null
  return (
    (await db.get(
      `SELECT e.id, e.name, e.email, e.role
      FROM employees e
      JOIN employee_credentials c ON c.employee_email = e.email
      WHERE e.email = ? AND e.id = ? AND e.is_active = 1`,
      [email, id],
    )) || null
  )
}

async function requireEmployee(request, response, next) {
  try {
    const employee = await activeEmployee(request.session.employee)
    if (!employee) {
      response.status(401).json({ error: 'Employee sign-in is required.' })
      return
    }
    request.session.employee = employee
    next()
  } catch (error) {
    next(error)
  }
}

function requireAdmin(request, response, next) {
  if (request.session.employee?.role !== 'Admin') {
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

async function upsertCustomer(tx, { customerName, companyName, email, phone }) {
  const row = await tx.get(
    `INSERT INTO customers (id, name, company_name, email, contact_number)
    VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(email) DO UPDATE SET
      name = excluded.name,
      company_name = CASE WHEN excluded.company_name = ''
        THEN customers.company_name ELSE excluded.company_name END,
      contact_number = excluded.contact_number
    RETURNING id`,
    [randomUUID(), customerName, companyName || '', email, phone],
  )
  return row.id
}

function newRecordId(prefix) {
  return `${prefix}-${new Date().getFullYear()}-${randomBytes(5).toString('hex').toUpperCase()}`
}

async function validateProductStock(tx, items) {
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

  for (const [productId, requested] of requestedByProduct) {
    const product = await tx.get(
      `SELECT name, sku, quantity_on_hand AS quantityOnHand,
        availability_status AS availabilityStatus
      FROM products WHERE id = ?`,
      [productId],
    )
    if (!product || product.availabilityStatus !== 'Available') {
      throw Object.assign(new Error('A selected product is no longer available.'), {
        status: 400,
      })
    }
    if (requested > Number(product.quantityOnHand)) {
      throw Object.assign(
        new Error(
          `Only ${product.quantityOnHand} units of ${product.name} are currently available.`,
        ),
        { status: 409 },
      )
    }
  }
}

async function adjustOrderStock(tx, orderId, direction) {
  const orderItems = await tx.all(
    `SELECT product_id AS productId, SUM(quantity) AS quantity
    FROM order_items
    WHERE order_id = ?
    GROUP BY product_id`,
    [orderId],
  )
  if (!orderItems.length) return false

  for (const item of orderItems) {
    const qty = Number(item.quantity)
    if (direction < 0) {
      const updated = await tx.run(
        `UPDATE products
        SET quantity_on_hand = quantity_on_hand - ?, updated_at = CURRENT_TIMESTAMP
        WHERE id = ? AND quantity_on_hand >= ?`,
        [qty, item.productId, qty],
      )
      if (!updated.changes) {
        const product = await tx.get(
          'SELECT name, sku, quantity_on_hand AS quantityOnHand FROM products WHERE id = ?',
          [item.productId],
        )
        const available = product?.quantityOnHand ?? 0
        throw Object.assign(
          new Error(
            `Insufficient stock for ${product?.name || item.productId}: ${available} available, ${qty} requested.`,
          ),
          { status: 409 },
        )
      }
    } else {
      await tx.run(
        `UPDATE products
        SET quantity_on_hand = quantity_on_hand + ?, updated_at = CURRENT_TIMESTAMP
        WHERE id = ?`,
        [qty, item.productId],
      )
    }
  }
  return true
}

function todayBusinessDate() {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date())
}

async function hasActiveAuthCredentials() {
  const row = await db.get(`
    SELECT COUNT(*) AS count
    FROM employee_credentials c
    JOIN employees e ON e.email = c.employee_email
    WHERE e.is_active = 1
  `)
  return Number(row?.count || 0) > 0
}

app.get('/api/health', async (_request, response, next) => {
  try {
    const authConfigured = await hasActiveAuthCredentials()
    response.json({
      status: 'ok',
      authConfigured,
      localAuthConfigured: authConfigured,
      blobStorageConfigured: Boolean(blobToken),
    })
  } catch (error) {
    next(error)
  }
})

app.get('/api/auth/me', async (request, response, next) => {
  try {
    response.setHeader('Cache-Control', 'no-store')
    const employee = await activeEmployee(request.session.employee)
    if (employee) request.session.employee = employee
    else if (request.session.employee) delete request.session.employee
    response.json({ employee })
  } catch (error) {
    next(error)
  }
})

app.post('/api/auth/login', requireSameOrigin, loginRateLimit, async (request, response, next) => {
  try {
    const credentialCount = Number(
      (await db.get('SELECT COUNT(*) AS count FROM employee_credentials'))?.count || 0,
    )
    if (credentialCount === 0) {
      response.status(503).json({
        error:
          'Employee sign-in accounts are not configured yet. Add credentials in Turso, EMPLOYEE_ACCOUNTS_JSON, or .employee-accounts.json.',
      })
      return
    }
    const email =
      typeof request.body?.email === 'string'
        ? request.body.email.trim().toLowerCase()
        : ''
    const password =
      typeof request.body?.password === 'string' ? request.body.password : ''
    if (!email || email.length > 320 || !password || password.length > 256) {
      response.status(401).json({ error: 'Email or password is incorrect.' })
      return
    }

    const account = await db.get(
      `SELECT e.id, e.name, e.email, e.role, c.password_salt AS passwordSalt,
        c.password_hash AS passwordHash
      FROM employee_credentials c
      JOIN employees e ON e.email = c.employee_email
      WHERE c.employee_email = ? AND e.is_active = 1`,
      [email],
    )
    const salt = account ? Buffer.from(account.passwordSalt, 'hex') : Buffer.alloc(16)
    const suppliedHash = scryptSync(password, salt, 64)
    const storedHash = account
      ? Buffer.from(account.passwordHash, 'hex')
      : Buffer.alloc(64)
    const matches =
      storedHash.length === suppliedHash.length &&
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
  const clearSessionCookie = () => {
    response.clearCookie('sst.sid', {
      path: '/',
      httpOnly: true,
      secure: process.env.NODE_ENV === 'production' || isVercel,
      sameSite: 'lax',
    })
  }
  if (!request.session) {
    clearSessionCookie()
    response.status(204).end()
    return
  }
  request.session.destroy((error) => {
    if (error) {
      next(error)
      return
    }
    clearSessionCookie()
    response.status(204).end()
  })
})

app.get('/api/auth/profile', requireEmployee, async (request, response, next) => {
  try {
    response.setHeader('Cache-Control', 'no-store')
    response.json(
      await db.get(
        `SELECT id, name, email, role, is_active AS isActive,
          created_at AS createdAt
        FROM employees WHERE id = ?`,
        [request.session.employee.id],
      ),
    )
  } catch (error) {
    next(error)
  }
})

app.post('/api/auth/password-setup', requireSameOrigin, async (request, response, next) => {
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

    const setup = await db.transaction(async (tx) => {
      const found = await tx.get(
        `SELECT t.employee_email AS email, t.purpose,
          e.id, e.name, e.role
        FROM employee_password_setup_tokens t
        JOIN employees e ON e.email = t.employee_email
        WHERE t.token_hash = ? AND t.expires_at > ?`,
        [hashPasswordSetupToken(token), Date.now()],
      )
      if (!found) return null

      const { salt, hash } = hashEmployeePassword(password)
      await tx.run(
        `INSERT INTO employee_credentials
          (employee_email, password_salt, password_hash)
        VALUES (?, ?, ?)
        ON CONFLICT(employee_email) DO UPDATE SET
          password_salt = excluded.password_salt,
          password_hash = excluded.password_hash,
          updated_at = CURRENT_TIMESTAMP`,
        [found.email, salt, hash],
      )
      if (found.purpose === 'invite') {
        await tx.run(
          'UPDATE employees SET is_active = 1, updated_at = CURRENT_TIMESTAMP WHERE id = ?',
          [found.id],
        )
      }
      await tx.run(
        'DELETE FROM employee_password_setup_tokens WHERE employee_email = ?',
        [found.email],
      )
      return found
    })

    if (!setup) {
      response.status(410).json({ error: 'This setup link is invalid or expired. Ask an administrator for a new link.' })
      return
    }

    const employee = await activeEmployee(setup)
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

app.get('/api/products', async (_request, response, next) => {
  try {
    const products = await db.all(`
      SELECT id, name, brand, model, sku, description, price,
        default_discount AS defaultDiscount, tax_percentage AS taxRate,
        warranty_period AS warrantyPeriod, availability_status AS availabilityStatus,
        quantity_on_hand AS quantityOnHand
      FROM products
      WHERE availability_status = 'Available' AND quantity_on_hand > 0
      ORDER BY name
    `)
    response.json(products)
  } catch (error) {
    next(error)
  }
})

app.get('/api/services', async (_request, response, next) => {
  try {
    response.json(
      await db.all(`
        SELECT id, name, description, category, price
        FROM services
        WHERE status = 'Active'
        ORDER BY name
      `),
    )
  } catch (error) {
    next(error)
  }
})

app.post('/api/tickets', submissionRateLimit, upload.single('attachment'), async (request, response, next) => {
  let savedAttachmentPath = null
  let savedBlobUrl = null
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
      const ext = path.extname(request.file.originalname).toLowerCase()
      if (blobToken) {
        const blob = await putBlob(`tickets/${ticketId}/${randomUUID()}${ext}`, request.file.buffer, {
          access: blobAccess,
          contentType: request.file.mimetype,
          addRandomSuffix: false,
          token: blobToken,
        })
        savedBlobUrl = blob.url
      } else if (!isVercel) {
        await mkdir(uploadDirectory, { recursive: true })
        savedAttachmentPath = path.join(uploadDirectory, `${randomUUID()}${ext}`)
        await writeFile(savedAttachmentPath, request.file.buffer, {
          flag: 'wx',
          mode: 0o600,
        })
      } else {
        throw Object.assign(
          new Error('File upload storage is not configured (set BLOB_READ_WRITE_TOKEN).'),
          { status: 503 },
        )
      }
    }

    await db.transaction(async (tx) => {
      const customerId = await upsertCustomer(tx, {
        customerName,
        companyName,
        email,
        phone,
      })
      await tx.run(
        `INSERT INTO tickets
          (id, customer_id, category, subject, description, priority, attachment_name, attachment_path, attachment_url)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          ticketId,
          customerId,
          category,
          subject,
          description,
          priority,
          attachmentName,
          savedAttachmentPath,
          savedBlobUrl,
        ],
      )
      await tx.run(
        `INSERT INTO ticket_history (id, ticket_id, employee_email, status, response)
        VALUES (?, ?, ?, 'Open', 'Ticket submitted by customer.')`,
        [randomUUID(), ticketId, 'Customer'],
      )
    })

    void sendAdminNotificationEmail({
      type: 'ticket',
      record: {
        id: ticketId,
        priority,
        category,
        customerName,
        email,
        phone,
        subject,
        description,
      },
    })
    response.status(201).json({ ticketId, status: 'Open' })
  } catch (error) {
    if (savedBlobUrl && blobToken) {
      await del(savedBlobUrl, { token: blobToken }).catch(() => {})
    }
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

app.post('/api/orders', submissionRateLimit, async (request, response, next) => {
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
        expectedDelivery < todayBusinessDate())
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

    const productRows = []
    for (const item of items) {
      const productId = text(item.productId, 'Product', 120)
      const quantity = Number(item.quantity)
      if (!Number.isSafeInteger(quantity) || quantity < 1) {
        throw Object.assign(
          new Error('Product quantity must be a positive whole number.'),
          { status: 400 },
        )
      }
      const product = await db.get(
        `SELECT id, name, sku, price, default_discount, tax_percentage, warranty_period,
          quantity_on_hand AS quantityOnHand
        FROM products
        WHERE id = ? AND availability_status = 'Available'`,
        [productId],
      )
      if (!product) {
        throw Object.assign(new Error('A selected product is no longer available.'), {
          status: 400,
        })
      }
      productRows.push({
        ...product,
        price: Number(product.price),
        default_discount: Number(product.default_discount),
        tax_percentage: Number(product.tax_percentage),
        quantity,
      })
    }
    if (
      !(await db.get(
        "SELECT 1 AS ok FROM services WHERE id = ? AND status = 'Active'",
        [serviceId],
      ))
    ) {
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

    const customerId = await db.transaction(async (tx) => {
      await validateProductStock(tx, productRows)
      const id = await upsertCustomer(tx, {
        customerName,
        companyName,
        email,
        phone,
      })
      await tx.run('UPDATE customers SET address = ? WHERE id = ?', [address, id])
      await tx.run(
        `INSERT INTO orders
          (id, customer_id, service_id, payment_terms, expected_delivery, delivery_address,
           warranty_details, notes, subtotal, tax, discount, total_amount)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          orderId,
          id,
          serviceId,
          paymentTerms,
          expectedDelivery || null,
          deliveryAddress,
          productRows.map((item) => `${item.name}: ${item.warranty_period}`).join('; '),
          typeof request.body.notes === 'string'
            ? request.body.notes.trim().slice(0, 4000)
            : '',
          subtotal,
          tax,
          discount,
          total,
        ],
      )
      for (const item of productRows) {
        await tx.run(
          `INSERT INTO order_items (id, order_id, product_id, quantity, price, tax_percentage, discount)
          VALUES (?, ?, ?, ?, ?, ?, ?)`,
          [
            randomUUID(),
            orderId,
            item.id,
            item.quantity,
            item.price,
            item.tax_percentage,
            item.default_discount,
          ],
        )
      }
      return id
    })

    void sendAdminNotificationEmail({
      type: 'order',
      record: {
        id: orderId,
        customerName,
        companyName,
        email,
        phone,
        itemsSummary: productRows
          .map((item) => `${item.quantity}x ${item.name}`)
          .join(', '),
        total,
        deliveryAddress,
      },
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

app.get('/api/management/summary', async (_request, response, next) => {
  try {
    const count = async (query) => Number((await db.get(query)).count)
    const [
      totalOrders,
      pendingOrders,
      openTickets,
      resolvedTickets,
      totalCustomers,
      totalProducts,
      totalServices,
    ] = await Promise.all([
      count('SELECT COUNT(*) AS count FROM orders'),
      count("SELECT COUNT(*) AS count FROM orders WHERE status IN ('NEW', 'PROCESSING')"),
      count("SELECT COUNT(*) AS count FROM tickets WHERE status IN ('Open', 'In Progress', 'Pending')"),
      count("SELECT COUNT(*) AS count FROM tickets WHERE status IN ('Resolved', 'Closed')"),
      count('SELECT COUNT(*) AS count FROM customers'),
      count('SELECT COUNT(*) AS count FROM products'),
      count('SELECT COUNT(*) AS count FROM services'),
    ])
    response.json({
      totalOrders,
      pendingOrders,
      openTickets,
      resolvedTickets,
      totalCustomers,
      totalProducts,
      totalServices,
    })
  } catch (error) {
    next(error)
  }
})

app.post(
  '/api/management/import-browser-data',
  requireAdmin,
  async (request, response, next) => {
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
        throw Object.assign(
          new Error('The saved browser records are invalid or exceed the import limit.'),
          { status: 400 },
        )
      }

      const safeString = (value, fallback = '', limit = 4000) =>
        typeof value === 'string' ? value.trim().slice(0, limit) : fallback
      const imported = await db.transaction(async (tx) => {
        const result = { orders: 0, tickets: 0, enquiries: 0 }
        const findOrCreateCustomer = (record, recordId) => {
          const name = safeString(
            record.customerName || record.customer,
            'Unknown customer',
            120,
          )
          const email =
            safeString(record.email, '', 254).toLowerCase() ||
            `legacy-${recordId.replace(/[^a-z0-9]/gi, '').toLowerCase().slice(0, 80)}@migrated.invalid`
          return upsertCustomer(tx, {
            customerName: name,
            companyName: safeString(record.company || record.companyName, '', 160),
            email,
            phone: safeString(record.phone, 'Not provided', 30),
          })
        }

        for (const order of legacyOrders) {
          const id = safeString(order.orderId || order.id, '', 120)
          if (!id) continue
          const customerId = await findOrCreateCustomer(order, id)
          const legacyItems = Array.isArray(order.items)
            ? order.items.slice(0, 50)
            : []
          if (
            legacyItems.some(
              (item) => !item || typeof item !== 'object' || Array.isArray(item),
            )
          ) {
            throw Object.assign(
              new Error(`Saved order ${id} contains invalid items.`),
              { status: 400 },
            )
          }
          let subtotal = 0
          let tax = 0
          let discount = 0
          const normalizedItems = []
          for (const item of legacyItems) {
            const sku = safeString(item.code || item.sku, '', 120)
            const name = safeString(item.name, 'Migrated product', 180)
            const price = Number(item.unitPrice)
            const quantity = Number(item.qty || item.quantity)
            const taxRate = Number(item.taxRate) || 0
            const itemDiscount = Number(item.discount) || 0
            if (
              !sku ||
              !Number.isFinite(price) ||
              price < 0 ||
              !Number.isInteger(quantity) ||
              quantity < 1 ||
              quantity > 999 ||
              !Number.isFinite(taxRate) ||
              taxRate < 0
            ) {
              throw Object.assign(
                new Error(`Saved order ${id} contains an invalid product line item.`),
                { status: 400 },
              )
            }
            let product = await tx.get('SELECT id FROM products WHERE sku = ?', [sku])
            if (!product) {
              const productId = randomUUID()
              await tx.run(
                `INSERT INTO products
                  (id, name, brand, sku, price, tax_percentage, warranty_period)
                VALUES (?, ?, ?, ?, ?, ?, ?)`,
                [
                  productId,
                  name,
                  safeString(item.brand, 'Unspecified', 100),
                  sku,
                  price,
                  taxRate,
                  item.warrantyYears ? `${item.warrantyYears} years` : '',
                ],
              )
              product = { id: productId }
            }
            const base = price * quantity
            const taxable = Math.max(0, base - itemDiscount)
            subtotal += base
            tax += Math.round((taxable * taxRate) / 100)
            discount += itemDiscount
            normalizedItems.push({
              productId: product.id,
              price,
              quantity,
              taxRate,
              discount: itemDiscount,
              warranty: item.warrantyYears ? `${item.warrantyYears} years` : '',
            })
          }
          const orderStatus = allowedOrderStatuses.includes(order.status)
            ? order.status
            : 'NEW'
          const serviceName = safeString(order.service, '', 180)
          const service = serviceName
            ? await tx.get(
                'SELECT id FROM services WHERE name = ? COLLATE NOCASE',
                [serviceName],
              )
            : null
          const total = Number.isFinite(Number(order.total))
            ? Number(order.total)
            : Math.max(0, subtotal - discount + tax)
          const assigned = safeString(order.assignedTo, '', 254).toLowerCase()
          const assignedEmployee =
            (await tx.get('SELECT email FROM employees WHERE email = ?', [assigned]))
              ?.email || null
          const legacyNotes = [
            safeString(order.notes, '', 3500),
            assigned && !assignedEmployee ? `Legacy assignee: ${assigned}` : '',
          ]
            .filter(Boolean)
            .join('\n')
          const inserted = await tx.run(
            `INSERT OR IGNORE INTO orders
              (id, customer_id, service_id, status, assigned_employee, payment_terms,
               expected_delivery, delivery_address, warranty_details, tracking_id,
               notes, subtotal, tax, discount, total_amount)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [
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
            ],
          )
          if (inserted.changes) {
            result.orders += 1
            await tx.run('UPDATE customers SET address = ? WHERE id = ?', [
              safeString(order.address, '', 1000),
              customerId,
            ])
            for (const item of normalizedItems) {
              await tx.run(
                `INSERT INTO order_items (id, order_id, product_id, quantity, price, tax_percentage, discount)
                VALUES (?, ?, ?, ?, ?, ?, ?)`,
                [
                  randomUUID(),
                  id,
                  item.productId,
                  item.quantity,
                  item.price,
                  item.taxRate,
                  item.discount,
                ],
              )
            }
          }
        }

        for (const quote of legacyQuotes) {
          const id = safeString(quote.id, '', 120)
          if (!id) continue
          const customerId = await findOrCreateCustomer(quote, id)
          const legacyStatus = safeString(quote.status).toUpperCase()
          const status = ['SENT', 'APPROVED', 'REJECTED'].includes(legacyStatus)
            ? 'Responded'
            : legacyStatus === 'IN_REVIEW'
              ? 'In Progress'
              : legacyStatus === 'COMPLETED'
                ? 'Closed'
                : 'New'
          const inserted = await tx.run(
            `INSERT OR IGNORE INTO enquiries (id, customer_id, category, subject, description, status)
            VALUES (?, ?, ?, ?, ?, ?)`,
            [
              id,
              customerId,
              safeString(quote.service, 'Quote request', 100),
              `Quotation ${id}`,
              safeString(quote.notes, 'Imported quotation from the previous browser portal.'),
              status,
            ],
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
          const customerId = await findOrCreateCustomer(ticket, id)
          const rawPriority = safeString(ticket.priority, 'Medium', 20).toLowerCase()
          const priority =
            allowedPriorities.find((value) => value.toLowerCase() === rawPriority) ||
            'Medium'
          const status =
            legacyTicketStatuses[safeString(ticket.status).toUpperCase()] || 'Open'
          const assigned = safeString(ticket.assignedTo, '', 254).toLowerCase()
          const assignedEmployee =
            (await tx.get('SELECT email FROM employees WHERE email = ?', [assigned]))
              ?.email || null
          const inserted = await tx.run(
            `INSERT OR IGNORE INTO tickets
              (id, customer_id, category, subject, description, priority, assigned_employee, status)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
            [
              id,
              customerId,
              safeString(ticket.serviceType, 'Other', 100),
              safeString(ticket.issue, 'Imported support ticket', 200),
              safeString(ticket.description, 'Imported from the previous browser portal.'),
              priority,
              assignedEmployee,
              status,
            ],
          )
          if (inserted.changes) {
            await tx.run(
              `INSERT INTO ticket_history (id, ticket_id, employee_email, status, response)
              VALUES (?, ?, ?, ?, ?)`,
              [
                randomUUID(),
                id,
                'Legacy import',
                status,
                safeString(ticket.response, 'Imported from the previous browser portal.'),
              ],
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
  },
)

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
  products: `
    SELECT p.id, p.name, p.brand, p.model, p.sku, p.description, p.price,
      p.default_discount AS defaultDiscount,
      p.tax_percentage AS taxRate, p.warranty_period AS warrantyPeriod,
      p.availability_status AS availabilityStatus,
      p.quantity_on_hand AS quantityOnHand, p.created_at AS createdAt,
      COUNT(DISTINCT CASE WHEN o.id IS NOT NULL AND o.status NOT IN ('CANCELLED', 'COMPLETED') THEN o.id END) AS activeOrderCount,
      COUNT(DISTINCT CASE WHEN o.id IS NOT NULL AND o.status IN ('CANCELLED', 'COMPLETED') THEN o.id END) AS closedOrderCount
    FROM products p
    LEFT JOIN order_items oi ON oi.product_id = p.id
    LEFT JOIN orders o ON o.id = oi.order_id
    GROUP BY p.id
    ORDER BY p.name LIMIT 250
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

app.get('/api/management/employees', requireAdmin, async (_request, response, next) => {
  try {
    response.json(
      await db.all(`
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
      `),
    )
  } catch (error) {
    next(error)
  }
})

app.post(
  '/api/management/employees',
  requireAdmin,
  async (request, response, next) => {
    try {
      const name = text(request.body?.name, 'Name', 120)
      const email = emailAddress(request.body?.email)
      const role = request.body?.role
      if (role !== 'Admin' && role !== 'Employee') {
        throw Object.assign(new Error('Choose Admin or Employee as the role.'), { status: 400 })
      }
      if (await db.get('SELECT 1 AS ok FROM employees WHERE email = ?', [email])) {
        response.status(409).json({ error: 'An account already exists for that email address.' })
        return
      }

      const id = randomUUID()
      const authSubject = `local:${id}`
      const adminId = request.session.employee.id
      const { employee, token } = await db.transaction(async (tx) => {
        await tx.run(
          `INSERT INTO employees
            (id, auth_subject, name, email, role, is_active, created_by_admin_id)
          VALUES (?, ?, ?, ?, ?, 0, ?)`,
          [id, authSubject, name, email, role, adminId],
        )
        const setupToken = await createPasswordSetupToken(tx, email, adminId, 'invite')
        const created = await tx.get(
          `SELECT id, name, email, role, is_active = 1 AS isActive,
            0 AS hasPassword, created_at AS createdAt,
            created_by_admin_id AS createdByAdminId
          FROM employees WHERE id = ?`,
          [id],
        )
        return { employee: created, token: setupToken }
      })
      response.status(201).json({
        employee,
        setupUrl: `${appPublicUrl}/?setup=${encodeURIComponent(token)}`,
      })
    } catch (error) {
      if (error.code?.includes('CONSTRAINT') || String(error.message).includes('UNIQUE')) {
        response.status(409).json({ error: 'An account already exists for that email address.' })
        return
      }
      next(error)
    }
  },
)

app.patch(
  '/api/management/employees/:id',
  requireAdmin,
  async (request, response, next) => {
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
      const outcome = await db.transaction(async (tx) => {
        const existing = await tx.get(
          'SELECT id, email, role, is_active AS isActive FROM employees WHERE id = ?',
          [id],
        )
        if (!existing) return { status: 404, error: 'Employee account was not found.' }
        const retainsAdmin = role === 'Admin' && isActive
        if (!retainsAdmin && existing.role === 'Admin' && Number(existing.isActive) === 1) {
          const otherActiveAdmin = await tx.get(
            `SELECT 1 AS ok FROM employees
            WHERE role = 'Admin' AND is_active = 1 AND id <> ? LIMIT 1`,
            [id],
          )
          if (!otherActiveAdmin) {
            return { status: 409, error: 'Keep at least one active administrator account.' }
          }
        }
        await tx.run(
          `UPDATE employees
          SET name = ?, email = ?, role = ?, is_active = ?,
            auth_subject = CASE WHEN auth_subject LIKE 'local:%'
              THEN 'local:' || ? ELSE auth_subject END,
            updated_at = CURRENT_TIMESTAMP
          WHERE id = ?`,
          [name, email, role, isActive ? 1 : 0, email, id],
        )
        if (!isActive) {
          await tx.run(
            'DELETE FROM employee_password_setup_tokens WHERE employee_email = ?',
            [email],
          )
        }
        const updated = await tx.get(
          `SELECT id, name, email, role, is_active = 1 AS isActive,
            EXISTS (
              SELECT 1 FROM employee_credentials c
              WHERE c.employee_email = employees.email
            ) AS hasPassword,
            created_at AS createdAt, created_by_admin_id AS createdByAdminId
          FROM employees WHERE id = ?`,
          [id],
        )
        return { status: 200, employee: updated }
      })
      if (outcome.status !== 200) {
        response.status(outcome.status).json({ error: outcome.error })
        return
      }
      response.json(outcome.employee)
    } catch (error) {
      if (error.code?.includes('CONSTRAINT') || String(error.message).includes('UNIQUE')) {
        response.status(409).json({ error: 'An account already exists for that email address.' })
        return
      }
      next(error)
    }
  },
)

app.post(
  '/api/management/employees/:id/password-reset',
  requireAdmin,
  async (request, response, next) => {
    try {
      const id = text(request.params.id, 'User ID', 80)
      const employee = await db.get(
        `SELECT e.email,
          EXISTS (
            SELECT 1 FROM employee_credentials c
            WHERE c.employee_email = e.email
          ) AS hasPassword
        FROM employees e WHERE e.id = ?`,
        [id],
      )
      if (!employee) {
        response.status(404).json({ error: 'Employee account was not found.' })
        return
      }
      const newPassword =
        typeof request.body?.newPassword === 'string'
          ? request.body.newPassword
          : ''
      if (newPassword) {
        if (!newPassword.trim() || newPassword.length < 6 || newPassword.length > 256) {
          response.status(400).json({ error: 'Password must be between 6 and 256 non-whitespace characters.' })
          return
        }
        const { salt, hash } = hashEmployeePassword(newPassword)
        await db.transaction(async (tx) => {
          await tx.run(
            `INSERT INTO employee_credentials
              (employee_email, password_salt, password_hash)
            VALUES (?, ?, ?)
            ON CONFLICT(employee_email) DO UPDATE SET
              password_salt = excluded.password_salt,
              password_hash = excluded.password_hash,
              updated_at = CURRENT_TIMESTAMP`,
            [employee.email, salt, hash],
          )
          await tx.run(
            'UPDATE employees SET is_active = 1, updated_at = CURRENT_TIMESTAMP WHERE id = ?',
            [id],
          )
          await tx.run(
            'DELETE FROM employee_password_setup_tokens WHERE employee_email = ?',
            [employee.email],
          )
        })
        response.json({ passwordSet: true })
        return
      }
      const purpose = Number(employee.hasPassword) === 1 ? 'reset' : 'invite'
      const token = await db.transaction(async (tx) =>
        createPasswordSetupToken(tx, employee.email, request.session.employee.id, purpose),
      )
      response.json({
        setupUrl: `${appPublicUrl}/?setup=${encodeURIComponent(token)}`,
      })
    } catch (error) {
      next(error)
    }
  },
)

app.get('/api/management/orders/:id', requireEmployee, async (request, response, next) => {
  try {
    const order = await db.get(
      `SELECT o.id AS orderId, o.status, o.assigned_employee AS assignedEmployee,
        o.payment_terms AS paymentTerms, o.expected_delivery AS expectedDelivery,
        o.delivery_address AS deliveryAddress, o.warranty_details AS warrantyDetails,
        o.tracking_id AS trackingId, o.notes, o.subtotal, o.tax, o.discount,
        o.total_amount AS total, o.created_at AS createdAt,
        c.name AS customerName, c.company_name AS companyName, c.email,
        c.contact_number AS phone, c.address AS address,
        s.name AS serviceName
      FROM orders o
      JOIN customers c ON c.id = o.customer_id
      LEFT JOIN services s ON s.id = o.service_id
      WHERE o.id = ?`,
      [request.params.id],
    )
    if (!order) {
      response.status(404).json({ error: 'Order was not found.' })
      return
    }
    const items = await db.all(
      `SELECT oi.product_id AS id, p.name, p.brand, p.sku, p.warranty_period AS warrantyPeriod,
        oi.quantity AS qty, oi.price, oi.tax_percentage AS taxRate, oi.discount
      FROM order_items oi
      JOIN products p ON p.id = oi.product_id
      WHERE oi.order_id = ?
      ORDER BY p.name`,
      [request.params.id],
    )
    response.json({ ...order, items })
  } catch (error) {
    next(error)
  }
})

function parseSalesCalculationInput(body) {
  const productRef = text(body?.productRef, 'Product Name / ID / Model', 200)
  const purchaseAmount = Number(body?.purchaseAmount)
  const sellingAmount = Number(body?.sellingAmount)
  const commissionType = body?.commissionType === 'percent' ? 'percent' : 'fixed'
  const rawCommission =
    body?.commissionValue === '' || body?.commissionValue == null
      ? 0
      : Number(body.commissionValue)
  const rawCourier =
    body?.courierCharges === '' || body?.courierCharges == null
      ? 0
      : Number(body.courierCharges)

  if (!Number.isFinite(purchaseAmount) || purchaseAmount < 0) {
    throw Object.assign(new Error('Purchase amount must be a valid non-negative number.'), {
      status: 400,
    })
  }
  if (!Number.isFinite(sellingAmount) || sellingAmount < 0) {
    throw Object.assign(new Error('Selling amount must be a valid non-negative number.'), {
      status: 400,
    })
  }
  if (!Number.isFinite(rawCommission) || rawCommission < 0) {
    throw Object.assign(new Error('Commission must be a valid non-negative number.'), {
      status: 400,
    })
  }
  if (commissionType === 'percent' && rawCommission > 100) {
    throw Object.assign(new Error('Commission percentage must be between 0 and 100.'), {
      status: 400,
    })
  }
  if (!Number.isFinite(rawCourier) || rawCourier < 0) {
    throw Object.assign(new Error('Courier charges must be a valid non-negative number.'), {
      status: 400,
    })
  }

  // Exact required formula: Commission is stored separately and excluded from profit.
  const totalProfit = Number((sellingAmount - purchaseAmount - rawCourier).toFixed(2))
  const profitMargin =
    sellingAmount > 0
      ? Number(((totalProfit / sellingAmount) * 100).toFixed(2))
      : 0

  return {
    productRef,
    purchaseAmount,
    sellingAmount,
    commissionType,
    commissionValue: rawCommission,
    courierCharges: rawCourier,
    totalProfit,
    profitMargin,
  }
}

app.get('/api/management/sales-calculations', async (request, response, next) => {
  try {
    const rows = await db.all(`
      SELECT id, product_ref AS productRef,
        purchase_amount AS purchaseAmount,
        selling_amount AS sellingAmount,
        commission_type AS commissionType,
        commission_value AS commissionValue,
        courier_charges AS courierCharges,
        total_profit AS totalProfit,
        profit_margin AS profitMargin,
        created_by_employee AS createdByEmployee,
        created_at AS createdAt,
        updated_at AS updatedAt
      FROM sales_calculations
      ORDER BY created_at DESC, rowid DESC
      LIMIT 500
    `)
    const search = String(request.query.q || '').trim().toLowerCase()
    response.json(
      search
        ? rows.filter((row) =>
            [row.id, row.productRef, row.createdByEmployee].some((value) =>
              String(value ?? '').toLowerCase().includes(search),
            ),
          )
        : rows,
    )
  } catch (error) {
    next(error)
  }
})

app.post('/api/management/sales-calculations', async (request, response, next) => {
  try {
    const entry = parseSalesCalculationInput(request.body)
    const id = newRecordId('SST-SAL')
    await db.run(
      `INSERT INTO sales_calculations
        (id, product_ref, purchase_amount, selling_amount,
         commission_type, commission_value, courier_charges,
         total_profit, profit_margin, created_by_employee)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        id,
        entry.productRef,
        entry.purchaseAmount,
        entry.sellingAmount,
        entry.commissionType,
        entry.commissionValue,
        entry.courierCharges,
        entry.totalProfit,
        entry.profitMargin,
        request.session.employee.email,
      ],
    )
    const saved = await db.get(
      `SELECT id, product_ref AS productRef,
        purchase_amount AS purchaseAmount,
        selling_amount AS sellingAmount,
        commission_type AS commissionType,
        commission_value AS commissionValue,
        courier_charges AS courierCharges,
        total_profit AS totalProfit,
        profit_margin AS profitMargin,
        created_by_employee AS createdByEmployee,
        created_at AS createdAt,
        updated_at AS updatedAt
      FROM sales_calculations WHERE id = ?`,
      [id],
    )
    response.status(201).json(saved)
  } catch (error) {
    next(error)
  }
})

app.put('/api/management/sales-calculations/:id', async (request, response, next) => {
  try {
    const entry = parseSalesCalculationInput(request.body)
    const result = await db.run(
      `UPDATE sales_calculations
      SET product_ref = ?, purchase_amount = ?, selling_amount = ?,
        commission_type = ?, commission_value = ?, courier_charges = ?,
        total_profit = ?, profit_margin = ?, updated_at = CURRENT_TIMESTAMP
      WHERE id = ?`,
      [
        entry.productRef,
        entry.purchaseAmount,
        entry.sellingAmount,
        entry.commissionType,
        entry.commissionValue,
        entry.courierCharges,
        entry.totalProfit,
        entry.profitMargin,
        request.params.id,
      ],
    )
    if (!result.changes) {
      response.status(404).json({ error: 'Sales calculation record was not found.' })
      return
    }
    const updated = await db.get(
      `SELECT id, product_ref AS productRef,
        purchase_amount AS purchaseAmount,
        selling_amount AS sellingAmount,
        commission_type AS commissionType,
        commission_value AS commissionValue,
        courier_charges AS courierCharges,
        total_profit AS totalProfit,
        profit_margin AS profitMargin,
        created_by_employee AS createdByEmployee,
        created_at AS createdAt,
        updated_at AS updatedAt
      FROM sales_calculations WHERE id = ?`,
      [request.params.id],
    )
    response.json(updated)
  } catch (error) {
    next(error)
  }
})

app.delete('/api/management/sales-calculations/:id', async (request, response, next) => {
  try {
    const result = await db.run(
      'DELETE FROM sales_calculations WHERE id = ?',
      [request.params.id],
    )
    if (!result.changes) {
      response.status(404).json({ error: 'Sales calculation record was not found.' })
      return
    }
    response.status(204).end()
  } catch (error) {
    next(error)
  }
})

app.get('/api/management/:collection', async (request, response, next) => {
  const query = collectionQueries[request.params.collection]
  if (!query) {
    response.status(404).json({ error: 'Management collection was not found.' })
    return
  }
  try {
    const rows = await db.all(query)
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

app.get('/api/management/tickets/:id/history', async (request, response, next) => {
  try {
    response.json(
      await db.all(
        `SELECT employee_email AS employeeEmail, status, response, created_at AS createdAt
        FROM ticket_history WHERE ticket_id = ? ORDER BY created_at`,
        [request.params.id],
      ),
    )
  } catch (error) {
    next(error)
  }
})

app.get('/api/management/tickets/:id/attachment', async (request, response, next) => {
  try {
    const row = await db.get(
      'SELECT attachment_name, attachment_path, attachment_url FROM tickets WHERE id = ?',
      [request.params.id],
    )
    if (!row?.attachment_name || (!row.attachment_url && !row.attachment_path)) {
      response.status(404).json({ error: 'No attachment is available for this ticket.' })
      return
    }

    if (row.attachment_url) {
      const safeName = row.attachment_name.replace(/["\r\n]/g, '')
      if (blobToken) {
        const blobResult = await getBlob(row.attachment_url, {
          access: blobAccess,
          token: blobToken,
        })
        if (!blobResult || blobResult.statusCode === 404 || !blobResult.stream) {
          response.status(404).json({ error: 'Attachment file was not found.' })
          return
        }
        response.setHeader(
          'Content-Type',
          blobResult.blob.contentType || 'application/octet-stream',
        )
        response.setHeader(
          'Content-Disposition',
          `attachment; filename="${safeName}"`,
        )
        Readable.fromWeb(blobResult.stream).pipe(response)
        return
      }
      const fetched = await fetch(row.attachment_url)
      if (!fetched.ok || !fetched.body) {
        response.status(404).json({ error: 'Attachment file was not found.' })
        return
      }
      response.setHeader(
        'Content-Type',
        fetched.headers.get('content-type') || 'application/octet-stream',
      )
      response.setHeader('Content-Disposition', `attachment; filename="${safeName}"`)
      Readable.fromWeb(fetched.body).pipe(response)
      return
    }

    const resolvedPath = path.resolve(row.attachment_path)
    if (!resolvedPath.startsWith(`${uploadDirectory}${path.sep}`)) {
      throw new Error('Ticket attachment path is outside the attachment storage directory.')
    }
    try {
      await readFile(resolvedPath)
    } catch (readError) {
      if (readError.code === 'ENOENT') {
        response.status(404).json({ error: 'Attachment file was not found.' })
        return
      }
      throw readError
    }
    response.download(resolvedPath, row.attachment_name, (error) => {
      if (error) next(error)
    })
  } catch (error) {
    next(error)
  }
})

app.put('/api/management/tickets/:id', async (request, response, next) => {
  try {
    const status = text(request.body.status, 'Ticket status', 30)
    if (!allowedTicketStatuses.includes(status)) {
      throw Object.assign(new Error('Choose a valid ticket status.'), { status: 400 })
    }
    const assignedEmployee = await employeeAssignment(request.body.assignedEmployee)
    const responseText =
      typeof request.body.response === 'string'
        ? request.body.response.trim().slice(0, 4000)
        : ''
    const resolutionNotes =
      typeof request.body.resolutionNotes === 'string'
        ? request.body.resolutionNotes.trim().slice(0, 4000)
        : ''
    const result = await db.transaction(async (tx) => {
      const existing = await tx.get(
        `SELECT t.assigned_employee AS assignedEmployee, t.category, t.subject, t.priority,
          c.name AS customerName, c.email
        FROM tickets t
        JOIN customers c ON c.id = t.customer_id
        WHERE t.id = ?`,
        [request.params.id],
      )
      if (!existing) return null
      const update = await tx.run(
        `UPDATE tickets SET status = ?, assigned_employee = ?, resolution_notes = ?,
          updated_at = CURRENT_TIMESTAMP
        WHERE id = ?`,
        [status, assignedEmployee || null, resolutionNotes, request.params.id],
      )
      if (!update.changes) return null
      await tx.run(
        `INSERT INTO ticket_history (id, ticket_id, employee_email, status, response)
        VALUES (?, ?, ?, ?, ?)`,
        [
          randomUUID(),
          request.params.id,
          request.session.employee.email,
          status,
          responseText,
        ],
      )
      return {
        previousAssignee: existing.assignedEmployee?.toLowerCase() || null,
        record: {
          id: request.params.id,
          status,
          priority: existing.priority,
          category: existing.category,
          subject: existing.subject,
          customerName: existing.customerName,
          email: existing.email,
        },
      }
    })
    if (!result) {
      response.status(404).json({ error: 'Ticket was not found.' })
      return
    }
    let emailSent = null
    if (assignedEmployee && assignedEmployee !== result.previousAssignee) {
      const assignee = await db.get(
        'SELECT name FROM employees WHERE email = ?',
        [assignedEmployee],
      )
      emailSent = await sendAssignmentEmail({
        to: assignedEmployee,
        employeeName: assignee?.name || '',
        type: 'ticket',
        record: result.record,
      })
    }
    response.json({ status, emailSent })
  } catch (error) {
    next(error)
  }
})

app.put('/api/management/orders/:id', async (request, response, next) => {
  try {
    const status = text(request.body.status, 'Order status', 30)
    if (!allowedOrderStatuses.includes(status)) {
      throw Object.assign(new Error('Choose a valid order status.'), { status: 400 })
    }
    const assignedEmployee = await employeeAssignment(request.body.assignedEmployee)
    const trackingId =
      typeof request.body.trackingId === 'string'
        ? request.body.trackingId.trim().slice(0, 160)
        : ''
    const updated = await db.transaction(async (tx) => {
      const order = await tx.get(
        `SELECT o.status, o.stock_deducted AS stockDeducted,
          o.assigned_employee AS assignedEmployee, o.delivery_address AS deliveryAddress,
          c.name AS customerName, c.email
        FROM orders o
        JOIN customers c ON c.id = o.customer_id
        WHERE o.id = ?`,
        [request.params.id],
      )
      if (!order) return null

      let stockDeducted = Number(order.stockDeducted) === 1
      const statusChanged = status !== order.status
      const returnsToPending =
        order.status === 'PROCESSING' && ['NEW', 'CANCELLED'].includes(status)

      if (statusChanged && status === 'PROCESSING' && !stockDeducted) {
        stockDeducted = await adjustOrderStock(tx, request.params.id, -1)
      } else if (
        statusChanged &&
        ['SHIPPED', 'COMPLETED'].includes(status) &&
        !stockDeducted
      ) {
        throw Object.assign(
          new Error(
            'Move the order to PROCESSING to reserve stock before shipping or completing it.',
          ),
          { status: 409 },
        )
      } else if (statusChanged && stockDeducted && returnsToPending) {
        await adjustOrderStock(tx, request.params.id, 1)
        stockDeducted = false
      }

      await tx.run(
        `UPDATE orders SET status = ?, assigned_employee = ?, tracking_id = ?,
          stock_deducted = ?, updated_at = CURRENT_TIMESTAMP
        WHERE id = ?`,
        [
          status,
          assignedEmployee || null,
          trackingId,
          stockDeducted ? 1 : 0,
          request.params.id,
        ],
      )
      return {
        previousAssignee: order.assignedEmployee?.toLowerCase() || null,
        record: {
          id: request.params.id,
          status,
          customerName: order.customerName,
          email: order.email,
          deliveryAddress: order.deliveryAddress,
          trackingId,
        },
      }
    })
    if (!updated) {
      response.status(404).json({ error: 'Order was not found.' })
      return
    }
    let emailSent = null
    if (assignedEmployee && assignedEmployee !== updated.previousAssignee) {
      const assignee = await db.get(
        'SELECT name FROM employees WHERE email = ?',
        [assignedEmployee],
      )
      emailSent = await sendAssignmentEmail({
        to: assignedEmployee,
        employeeName: assignee?.name || '',
        type: 'order',
        record: updated.record,
      })
    }
    response.json({ status, emailSent })
  } catch (error) {
    next(error)
  }
})

app.post('/api/management/products', requireAdmin, async (request, response, next) => {
  try {
    const product = {
      id: randomUUID(),
      name: text(request.body.name, 'Product name', 180),
      brand: text(request.body.brand, 'Brand', 100),
      model: String(request.body.model || '').trim().slice(0, 120),
      sku:
        String(request.body.sku || '').trim().slice(0, 120) ||
        `SKU-${randomBytes(4).toString('hex').toUpperCase()}`,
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
    await db.run(
      `INSERT INTO products
        (id, name, brand, model, sku, description, price, default_discount,
         tax_percentage, warranty_period, availability_status, quantity_on_hand)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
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
      ],
    )
    response.status(201).json(product)
  } catch (error) {
    if (error.code?.includes('CONSTRAINT') || String(error.message).includes('UNIQUE')) {
      response.status(409).json({ error: 'A product with this Item code / SKU already exists.' })
      return
    }
    next(error)
  }
})

app.put('/api/management/products/:id', requireAdmin, async (request, response, next) => {
  try {
    const price = Number(request.body.price)
    const defaultDiscount = Number(request.body.defaultDiscount || 0)
    const taxRate = Number(request.body.taxRate)
    const availabilityStatus = request.body.availabilityStatus || 'Available'
    const quantityOnHand = stockQuantity(request.body.quantityOnHand)
    const rawSku = String(request.body.sku || '').trim().slice(0, 120)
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
    const existingProduct = await db.get(
      'SELECT id, sku FROM products WHERE id = ?',
      [request.params.id],
    )
    if (!existingProduct) {
      response.status(404).json({ error: 'Product was not found.' })
      return
    }
    const nextSku = rawSku || existingProduct.sku
    await db.run(
      `UPDATE products SET name = ?, brand = ?, model = ?, sku = ?, description = ?, price = ?,
        default_discount = ?, tax_percentage = ?, warranty_period = ?, availability_status = ?,
        quantity_on_hand = ?,
        updated_at = CURRENT_TIMESTAMP
      WHERE id = ?`,
      [
        text(request.body.name, 'Product name', 180),
        text(request.body.brand, 'Brand', 100),
        String(request.body.model || '').trim().slice(0, 120),
        nextSku,
        String(request.body.description || '').trim().slice(0, 4000),
        price,
        defaultDiscount,
        taxRate,
        String(request.body.warrantyPeriod || '').trim().slice(0, 120),
        availabilityStatus,
        quantityOnHand,
        request.params.id,
      ],
    )
    response.json({ id: request.params.id })
  } catch (error) {
    if (error.code?.includes('CONSTRAINT') || String(error.message).includes('UNIQUE')) {
      response.status(409).json({ error: 'A product with this Item code / SKU already exists.' })
      return
    }
    next(error)
  }
})

app.delete('/api/management/products/:id', requireAdmin, async (request, response, next) => {
  const force = request.query.force === 'true'
  try {
    const deleted = await db.transaction(async (tx) => {
      const product = await tx.get(
        'SELECT id FROM products WHERE id = ?',
        [request.params.id],
      )
      if (!product) return false

      const counts = await tx.get(
        `SELECT
          COUNT(DISTINCT CASE WHEN o.status NOT IN ('CANCELLED', 'COMPLETED') THEN o.id END) AS activeOrderCount,
          COUNT(DISTINCT CASE WHEN o.status IN ('CANCELLED', 'COMPLETED') THEN o.id END) AS closedOrderCount
        FROM order_items oi
        JOIN orders o ON o.id = oi.order_id
        WHERE oi.product_id = ?`,
        [request.params.id],
      )
      const activeOrderCount = Number(counts?.activeOrderCount || 0)
      const closedOrderCount = Number(counts?.closedOrderCount || 0)

      if (activeOrderCount > 0) {
        throw Object.assign(
          new Error(
            `Cannot delete this product because it is linked to ${activeOrderCount} active order(s). Cancel or complete those orders first, or mark it Discontinued.`,
          ),
          { status: 409 },
        )
      }

      if (closedOrderCount > 0) {
        if (!force) {
          throw Object.assign(
            new Error(
              `This product is linked to ${closedOrderCount} completed/cancelled order(s). Use Force Delete to remove it.`,
            ),
            { status: 409 },
          )
        }
        await tx.run('DELETE FROM order_items WHERE product_id = ?', [request.params.id])
      }

      await tx.run('DELETE FROM products WHERE id = ?', [request.params.id])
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

app.post('/api/management/services', requireAdmin, async (request, response, next) => {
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
    await db.run(
      `INSERT INTO services (id, name, description, category, price, status)
      VALUES (?, ?, ?, ?, ?, ?)`,
      [
        service.id,
        service.name,
        service.description,
        service.category,
        service.price,
        service.status,
      ],
    )
    response.status(201).json(service)
  } catch (error) {
    if (error.code?.includes('CONSTRAINT') || String(error.message).includes('UNIQUE')) {
      response.status(409).json({ error: 'A service with this name already exists.' })
      return
    }
    next(error)
  }
})

app.put('/api/management/services/:id', requireAdmin, async (request, response, next) => {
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
    const result = await db.run(
      `UPDATE services SET name = ?, description = ?, category = ?, price = ?,
        status = ?, updated_at = CURRENT_TIMESTAMP
      WHERE id = ?`,
      [
        text(request.body.name, 'Service name', 180),
        String(request.body.description || '').trim().slice(0, 4000),
        text(request.body.category, 'Service category', 100),
        price,
        status,
        request.params.id,
      ],
    )
    if (!result.changes) {
      response.status(404).json({ error: 'Service was not found.' })
      return
    }
    response.json({ id: request.params.id })
  } catch (error) {
    if (error.code?.includes('CONSTRAINT') || String(error.message).includes('UNIQUE')) {
      response.status(409).json({ error: 'A service with this name already exists.' })
      return
    }
    next(error)
  }
})

app.use('/api', (_request, response) => {
  response.status(404).json({ error: 'API endpoint was not found.' })
})

if (!isVercel && existsSync(buildDirectory)) {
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
      .json({
        error:
          error.code === 'LIMIT_FILE_SIZE'
            ? `Attachment must be ${isVercel ? '4' : '10'} MB or smaller.`
            : error.message,
      })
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

if (!isVercel) {
  ensureInitialized()
    .then(async () => {
      const authConfigured = await hasActiveAuthCredentials()
      app.listen(port, host, () => {
        console.log(`S.S. Technologies API listening on ${host}:${port}`)
        if (!authConfigured) {
          console.warn(
            'Employee sign-in is disabled until active credentials exist in Turso, EMPLOYEE_ACCOUNTS_JSON, or .employee-accounts.json.',
          )
        }
      })
    })
    .catch((error) => {
      console.error('Failed to initialize portal database:', error)
      process.exit(1)
    })
}

export default app
