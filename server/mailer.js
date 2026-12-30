import nodemailer from 'nodemailer'

const escapeHtml = (value) =>
  String(value ?? '').replace(/[&<>"']/g, (character) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  })[character])

let cachedTransporter = null
let cachedTransporterKey = ''

function getMailConfig() {
  const gmailUser = process.env.GMAIL_USER?.trim() || ''
  const gmailAppPassword = (process.env.GMAIL_APP_PASSWORD || '').replace(/\s+/g, '')
  const apiKey = process.env.RESEND_API_KEY?.trim() || ''
  const from = process.env.MAIL_FROM?.trim() || ''
  const appUrl = (
    process.env.APP_PUBLIC_URL ||
    process.env.APP_ORIGIN?.split(',')[0] ||
    ''
  ).trim().replace(/\/$/, '')
  const adminEmails = (process.env.ADMIN_NOTIFICATION_EMAIL || '')
    .split(',')
    .map((email) => email.trim().toLowerCase())
    .filter((email) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))

  const useGmail = Boolean(gmailUser && gmailAppPassword)
  const useResend = Boolean(apiKey && from)

  return {
    useGmail,
    useResend,
    configured: useGmail || useResend,
    gmailUser,
    gmailAppPassword,
    apiKey,
    from: from || (gmailUser ? `S.S. Technologies <${gmailUser}>` : ''),
    appUrl,
    adminEmails,
  }
}

function getGmailTransporter(gmailUser, gmailAppPassword) {
  const key = `${gmailUser}:${gmailAppPassword}`
  if (cachedTransporter && cachedTransporterKey === key) return cachedTransporter
  cachedTransporter = nodemailer.createTransport({
    service: 'gmail',
    auth: {
      user: gmailUser,
      pass: gmailAppPassword,
    },
  })
  cachedTransporterKey = key
  return cachedTransporter
}

async function sendEmail({ to, subject, html, text }) {
  const config = getMailConfig()
  if (!config.configured) {
    console.warn(
      'Email notification skipped: set GMAIL_USER + GMAIL_APP_PASSWORD (or RESEND_API_KEY + MAIL_FROM) to enable emails.',
    )
    return false
  }

  const recipients = (Array.isArray(to) ? to : [to]).filter(Boolean)
  if (!recipients.length) return false

  if (config.useGmail) {
    try {
      const transporter = getGmailTransporter(
        config.gmailUser,
        config.gmailAppPassword,
      )
      await transporter.sendMail({
        from: `S.S. Technologies <${config.gmailUser}>`,
        to: recipients.join(', '),
        subject,
        html,
        text,
      })
      return true
    } catch (error) {
      console.error('Gmail SMTP email delivery failed:', error)
      return false
    }
  }

  try {
    const response = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${config.apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        from: config.from,
        to: recipients,
        subject,
        html,
        text,
      }),
    })

    if (!response.ok) {
      const details = await response.text()
      console.error('Resend email delivery failed:', response.status, details)
      return false
    }
    return true
  } catch (error) {
    console.error('Email delivery error:', error)
    return false
  }
}

export async function sendAssignmentEmail({ to, employeeName, type, record }) {
  const config = getMailConfig()
  const isTicket = type === 'ticket'
  const label = isTicket ? 'Support Ticket' : 'Order'
  const greetingName = employeeName || to
  const subject = `[S.S. Technologies] ${label} Assigned: ${record.id}`

  const rows = isTicket
    ? [
        ['Ticket ID', record.id],
        ['Status', record.status],
        ['Priority', record.priority],
        ['Category', record.category],
        ['Customer', record.customerName],
        ['Customer Email', record.email],
        ['Subject', record.subject],
      ]
    : [
        ['Order ID', record.id],
        ['Status', record.status],
        ['Customer', record.customerName],
        ['Customer Email', record.email],
        ['Delivery Address', record.deliveryAddress],
        ['Tracking ID', record.trackingId || 'Not added yet'],
      ]

  const htmlRows = rows
    .map(
      ([key, value]) =>
        `<tr><td style="padding:8px 12px;border-bottom:1px solid #d4e6f2;color:#556b82;font-size:13px;"><strong>${escapeHtml(key)}</strong></td><td style="padding:8px 12px;border-bottom:1px solid #d4e6f2;color:#001b3d;font-size:13px;">${escapeHtml(value)}</td></tr>`,
    )
    .join('')

  const portalLink = config.appUrl
    ? `<p style="margin:20px 0 0;"><a href="${escapeHtml(config.appUrl)}" style="display:inline-block;padding:10px 18px;background:#001b3d;color:#fff;text-decoration:none;border-radius:6px;font-weight:600;">Open Operations Portal</a></p>`
    : ''

  const html = `
    <div style="font-family:Inter,Arial,sans-serif;max-width:600px;margin:0 auto;color:#001b3d;">
      <h2 style="color:#001b3d;margin-bottom:8px;">New ${escapeHtml(label)} Assignment</h2>
      <p style="font-size:14px;line-height:1.5;">Hello ${escapeHtml(greetingName)}, a ${escapeHtml(label.toLowerCase())} has been assigned to you.</p>
      <table style="width:100%;border-collapse:collapse;margin:16px 0;border:1px solid #d4e6f2;">
        ${htmlRows}
      </table>
      ${portalLink}
      <p style="margin-top:24px;font-size:12px;color:#556b82;">S.S. Technologies Operations Portal</p>
    </div>
  `

  const text = [
    `Hello ${greetingName},`,
    `A ${label.toLowerCase()} has been assigned to you.`,
    '',
    ...rows.map(([key, value]) => `${key}: ${value ?? ''}`),
    config.appUrl ? `\nPortal: ${config.appUrl}` : '',
  ].join('\n')

  return sendEmail({ to, subject, html, text })
}

export async function sendAdminNotificationEmail({ type, record }) {
  const config = getMailConfig()
  if (!config.adminEmails.length) return false

  const isTicket = type === 'ticket'
  const label = isTicket ? 'Support Ticket' : 'Quote Request / Order'
  const subject = `[S.S. Technologies] New ${label}: ${record.id}`

  const rows = isTicket
    ? [
        ['Ticket ID', record.id],
        ['Priority', record.priority],
        ['Category', record.category],
        ['Customer', record.customerName],
        ['Email', record.email],
        ['Phone', record.phone],
        ['Subject', record.subject],
        ['Description', record.description],
      ]
    : [
        ['Order ID', record.id],
        ['Customer', record.customerName],
        ['Company', record.companyName || '—'],
        ['Email', record.email],
        ['Phone', record.phone],
        ['Items', record.itemsSummary],
        ['Estimated Total', `INR ${record.total}`],
        ['Delivery Address', record.deliveryAddress],
      ]

  const htmlRows = rows
    .map(
      ([key, value]) =>
        `<tr><td style="padding:8px 12px;border-bottom:1px solid #d4e6f2;color:#556b82;font-size:13px;"><strong>${escapeHtml(key)}</strong></td><td style="padding:8px 12px;border-bottom:1px solid #d4e6f2;color:#001b3d;font-size:13px;">${escapeHtml(value)}</td></tr>`,
    )
    .join('')

  const portalLink = config.appUrl
    ? `<p style="margin:20px 0 0;"><a href="${escapeHtml(config.appUrl)}" style="display:inline-block;padding:10px 18px;background:#001b3d;color:#fff;text-decoration:none;border-radius:6px;font-weight:600;">Review &amp; Assign Employee</a></p>`
    : ''

  const html = `
    <div style="font-family:Inter,Arial,sans-serif;max-width:600px;margin:0 auto;color:#001b3d;">
      <h2 style="color:#001b3d;margin-bottom:8px;">New ${escapeHtml(label)} Received</h2>
      <p style="font-size:14px;line-height:1.5;">A new customer submission is waiting in the portal for assignment.</p>
      <table style="width:100%;border-collapse:collapse;margin:16px 0;border:1px solid #d4e6f2;">
        ${htmlRows}
      </table>
      ${portalLink}
      <p style="margin-top:24px;font-size:12px;color:#556b82;">S.S. Technologies Operations Portal</p>
    </div>
  `

  const text = [
    `New ${label} received.`,
    '',
    ...rows.map(([key, value]) => `${key}: ${value ?? ''}`),
    config.appUrl ? `\nPortal: ${config.appUrl}` : '',
  ].join('\n')

  return sendEmail({ to: config.adminEmails, subject, html, text })
}
