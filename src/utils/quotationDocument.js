import { calculateItemTotals, calculateQuoteSummary } from '../data/portalData'

const escapeHtml = (value) =>
  String(value ?? '').replace(/[&<>"']/g, (character) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  })[character])

function formatDate(value) {
  if (!value) return new Date().toLocaleDateString('en-IN')
  const normalized = String(value).includes(' ') && !String(value).includes('T')
    ? `${String(value).replace(' ', 'T')}Z`
    : String(value)
  const parsed = new Date(normalized)
  return Number.isNaN(parsed.getTime())
    ? String(value)
    : parsed.toLocaleDateString('en-IN', {
        day: '2-digit',
        month: 'short',
        year: 'numeric',
      })
}

async function resolveLogoUrl(logoSrc) {
  if (!logoSrc) return ''
  if (logoSrc.startsWith('data:')) return logoSrc
  const absoluteUrl = new URL(logoSrc, window.location.origin).href
  try {
    const response = await fetch(absoluteUrl)
    if (!response.ok) return absoluteUrl
    const blob = await response.blob()
    return await new Promise((resolve) => {
      const reader = new FileReader()
      reader.onloadend = () => resolve(typeof reader.result === 'string' ? reader.result : absoluteUrl)
      reader.onerror = () => resolve(absoluteUrl)
      reader.readAsDataURL(blob)
    })
  } catch {
    return absoluteUrl
  }
}

export function buildQuotationHtml(order, logoSrc, money) {
  const items = Array.isArray(order.items) ? order.items : []
  const normalizedItems = items.map((item) => ({
    ...item,
    qty: Number(item.qty || item.quantity || 1),
    unitPrice: Number(item.price ?? item.unitPrice ?? 0),
    taxRate: Number(item.taxRate ?? item.tax_percentage ?? 0),
    discount: Number(item.discount || 0),
  }))
  const summary = calculateQuoteSummary(normalizedItems)

  const rowsHtml = normalizedItems
    .map((item) => {
      const line = calculateItemTotals(item)
      const meta = [item.brand, item.sku, item.warrantyPeriod].filter(Boolean).join(' · ')
      return `
        <tr>
          <td class="col-product">
            <strong>${escapeHtml(item.name)}</strong>
            ${meta ? `<small>${escapeHtml(meta)}</small>` : ''}
            ${item.discount > 0 ? `<small class="discount-note">Discount: -${escapeHtml(money(item.discount))}</small>` : ''}
          </td>
          <td class="num">${item.qty}</td>
          <td class="num">${escapeHtml(money(item.unitPrice))}</td>
          <td class="num">${item.taxRate}%</td>
          <td class="num">${escapeHtml(money(line.taxableAmount))}</td>
          <td class="num">${escapeHtml(money(line.taxAmount))}</td>
          <td class="num total-col"><strong>${escapeHtml(money(line.total))}</strong></td>
        </tr>`
    })
    .join('')

  const grandTotal = normalizedItems.length > 0 ? summary.grandTotal : Number(order.total || 0)

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>Quotation_${escapeHtml(order.orderId || 'Bill')}</title>
  <style>
    @page { size: A4; margin: 14mm; }
    * { box-sizing: border-box; }
    html, body {
      margin: 0;
      padding: 0;
      background: #fff;
      color: #001B3D;
      font-family: Inter, "Segoe UI", Arial, sans-serif;
      font-size: 12px;
      line-height: 1.45;
      -webkit-print-color-adjust: exact;
      print-color-adjust: exact;
    }
    .sheet {
      max-width: 780px;
      margin: 0 auto;
      padding: 20px 24px;
    }
    .doc-header {
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: 20px;
      padding-bottom: 16px;
      border-bottom: 2.5px solid #001B3D;
    }
    .doc-brand {
      display: flex;
      align-items: center;
      gap: 14px;
    }
    .doc-logo {
      display: block;
      width: 96px;
      height: 54px;
      object-fit: contain;
    }
    .doc-brand h1 {
      margin: 0;
      font-size: 20px;
      letter-spacing: -0.4px;
      color: #001B3D;
    }
    .doc-brand p {
      margin: 2px 0 0;
      font-size: 10px;
      color: #556B82;
      font-weight: 600;
      letter-spacing: 0.4px;
    }
    .doc-title {
      text-align: right;
    }
    .doc-title span {
      display: inline-block;
      padding: 4px 10px;
      border-radius: 4px;
      background: #001B3D;
      color: #fff;
      font-size: 10px;
      font-weight: 700;
      letter-spacing: 1px;
      text-transform: uppercase;
    }
    .doc-title h2 {
      margin: 6px 0 2px;
      font-size: 14px;
      color: #001B3D;
    }
    .doc-title small {
      color: #556B82;
      font-size: 10px;
    }
    .info-grid {
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: 18px;
      margin: 18px 0;
      padding: 14px 16px;
      border: 1px solid #D4E6F2;
      border-radius: 8px;
      background: #F4F9FD;
    }
    .info-block h3 {
      margin: 0 0 6px;
      font-size: 9.5px;
      letter-spacing: 1px;
      text-transform: uppercase;
      color: #556B82;
    }
    .info-block p {
      margin: 2px 0;
      font-size: 11px;
      color: #001B3D;
    }
    .items-table {
      width: 100%;
      border-collapse: collapse;
      margin: 18px 0;
      table-layout: auto;
    }
    .items-table thead th {
      padding: 9px 8px;
      background: #001B3D;
      color: #fff;
      font-size: 9.5px;
      font-weight: 700;
      text-transform: uppercase;
      letter-spacing: 0.4px;
      text-align: left;
      border: 1px solid #001B3D;
    }
    .items-table thead th.num,
    .items-table tbody td.num {
      text-align: right;
      white-space: nowrap;
    }
    .items-table tbody td {
      padding: 10px 8px;
      border-bottom: 1px solid #D4E6F2;
      border-left: 1px solid #E5EEF5;
      border-right: 1px solid #E5EEF5;
      vertical-align: top;
      font-size: 11px;
      color: #001B3D;
    }
    .items-table tbody tr:nth-child(even) td {
      background: #F8FBFE;
    }
    .col-product strong {
      display: block;
      font-size: 11.5px;
      color: #001B3D;
    }
    .col-product small {
      display: block;
      margin-top: 2px;
      font-size: 9.5px;
      color: #556B82;
    }
    .discount-note {
      color: #1f6f43 !important;
      font-weight: 600;
    }
    .summary-wrap {
      display: flex;
      justify-content: flex-end;
      margin-top: 8px;
    }
    .summary-box {
      width: 280px;
      border: 1px solid #D4E6F2;
      border-radius: 8px;
      overflow: hidden;
    }
    .summary-row {
      display: flex;
      justify-content: space-between;
      padding: 7px 12px;
      font-size: 11px;
      border-bottom: 1px solid #E5EEF5;
      color: #34444f;
    }
    .summary-row strong {
      color: #001B3D;
      white-space: nowrap;
    }
    .summary-grand {
      background: #001B3D;
      color: #fff;
      font-size: 13px;
      font-weight: 700;
      padding: 10px 12px;
      border-bottom: 0;
    }
    .summary-grand strong {
      color: #fff;
    }
    .terms {
      margin-top: 22px;
      padding-top: 14px;
      border-top: 1px solid #D4E6F2;
      font-size: 10.5px;
      color: #556B82;
    }
    .terms p {
      margin: 3px 0;
    }
    .terms strong {
      color: #001B3D;
    }
    .doc-footer {
      margin-top: 24px;
      padding-top: 10px;
      border-top: 1px solid #E5EEF5;
      display: flex;
      justify-content: space-between;
      font-size: 9.5px;
      color: #556B82;
    }
    @media print {
      .sheet { padding: 0; max-width: none; }
    }
  </style>
</head>
<body>
  <div class="sheet">
    <header class="doc-header">
      <div class="doc-brand">
        ${logoSrc ? `<img class="doc-logo" src="${escapeHtml(logoSrc)}" alt="S.S. Technologies" />` : ''}
        <div>
          <h1>S.S. Technologies</h1>
          <p>Computer Sales, Service, AMC &amp; Networking</p>
          <p>022-40066213 &nbsp;|&nbsp; +91 7718953563 &nbsp;|&nbsp; info@s-stechnologies.com</p>
        </div>
      </div>
      <div class="doc-title">
        <span>Quotation / Bill</span>
        <h2>${escapeHtml(order.orderId)}</h2>
        <small>Date: ${escapeHtml(formatDate(order.createdAt))}</small>
      </div>
    </header>

    <section class="info-grid">
      <div class="info-block">
        <h3>Customer Details</h3>
        <p><strong>${escapeHtml(order.customerName)}</strong></p>
        ${order.companyName ? `<p>${escapeHtml(order.companyName)}</p>` : ''}
        ${order.email ? `<p>${escapeHtml(order.email)}</p>` : ''}
        ${order.phone ? `<p>${escapeHtml(order.phone)}</p>` : ''}
      </div>
      <div class="info-block">
        <h3>Order &amp; Delivery</h3>
        <p><strong>Status:</strong> ${escapeHtml(order.status || 'NEW')}</p>
        ${order.serviceName ? `<p><strong>Service:</strong> ${escapeHtml(order.serviceName)}</p>` : ''}
        ${order.deliveryAddress ? `<p><strong>Delivery:</strong> ${escapeHtml(order.deliveryAddress)}</p>` : ''}
        ${order.expectedDelivery ? `<p><strong>Expected Delivery:</strong> ${escapeHtml(formatDate(order.expectedDelivery))}</p>` : ''}
      </div>
    </section>

    <table class="items-table">
      <thead>
        <tr>
          <th>Company Product Name</th>
          <th class="num">QTY</th>
          <th class="num">Unit Price</th>
          <th class="num">GST %</th>
          <th class="num">Taxable Amount</th>
          <th class="num">Tax Amount</th>
          <th class="num">Total Amount</th>
        </tr>
      </thead>
      <tbody>
        ${rowsHtml || '<tr><td colspan="7" style="text-align:center;color:#556B82;">No line items found.</td></tr>'}
      </tbody>
    </table>

    <div class="summary-wrap">
      <div class="summary-box">
        ${normalizedItems.length > 0 ? `
          <div class="summary-row"><span>Subtotal</span><strong>${escapeHtml(money(summary.subtotal))}</strong></div>
          ${summary.totalDiscount > 0 ? `<div class="summary-row"><span>Discount</span><strong>-${escapeHtml(money(summary.totalDiscount))}</strong></div>` : ''}
          <div class="summary-row"><span>Total Taxable Amount</span><strong>${escapeHtml(money(summary.totalTaxable))}</strong></div>
          <div class="summary-row"><span>Total Tax (GST)</span><strong>${escapeHtml(money(summary.totalTax))}</strong></div>
        ` : `
          <div class="summary-row"><span>Saved Subtotal</span><strong>${escapeHtml(money(Number(order.subtotal || 0)))}</strong></div>
          ${Number(order.discount || 0) > 0 ? `<div class="summary-row"><span>Discount</span><strong>-${escapeHtml(money(Number(order.discount || 0)))}</strong></div>` : ''}
          <div class="summary-row"><span>Saved Tax (GST)</span><strong>${escapeHtml(money(Number(order.tax || 0)))}</strong></div>
        `}
        <div class="summary-row summary-grand"><span>Grand Total</span><strong>${escapeHtml(money(grandTotal))}</strong></div>
      </div>
    </div>

    <div class="terms">
      ${order.paymentTerms ? `<p><strong>Payment Terms:</strong> ${escapeHtml(order.paymentTerms)}</p>` : ''}
      ${order.address ? `<p><strong>Billing Address:</strong> ${escapeHtml(order.address)}</p>` : ''}
      ${order.notes ? `<p><strong>Notes:</strong> ${escapeHtml(order.notes)}</p>` : ''}
      <p>Final pricing and availability are confirmed upon order approval. This is a system-generated quotation document.</p>
    </div>

    <footer class="doc-footer">
      <span>S.S. Technologies · Thoughtful Technology. Reliable Solutions.</span>
      <span>https://s-stechnologies.com</span>
    </footer>
  </div>
</body>
</html>`
}

function triggerHiddenIframePrint(html, suggestedTitle) {
  const existing = document.getElementById('sst-print-frame')
  if (existing) existing.remove()

  const iframe = document.createElement('iframe')
  iframe.id = 'sst-print-frame'
  iframe.style.position = 'fixed'
  iframe.style.right = '0'
  iframe.style.bottom = '0'
  iframe.style.width = '0'
  iframe.style.height = '0'
  iframe.style.border = '0'
  iframe.setAttribute('aria-hidden', 'true')
  document.body.appendChild(iframe)

  const doc = iframe.contentDocument || iframe.contentWindow?.document
  if (!doc) {
    iframe.remove()
    return
  }
  doc.open()
  doc.write(html)
  doc.close()

  const cleanup = () => {
    window.clearTimeout(fallbackTimer)
    iframe.remove()
  }
  const fallbackTimer = window.setTimeout(cleanup, 60000)

  const runPrint = () => {
    const previousTitle = document.title
    try {
      if (suggestedTitle) document.title = suggestedTitle
      iframe.contentWindow?.addEventListener('afterprint', cleanup, { once: true })
      iframe.contentWindow?.focus()
      iframe.contentWindow?.print()
    } finally {
      window.setTimeout(() => {
        if (suggestedTitle) document.title = previousTitle
      }, 300)
    }
  }

  const images = Array.from(doc.images || [])
  if (!images.length || images.every((img) => img.complete)) {
    window.setTimeout(runPrint, 120)
  } else {
    Promise.all(
      images.map(
        (img) =>
          new Promise((resolve) => {
            if (img.complete) return resolve()
            img.onload = resolve
            img.onerror = resolve
          }),
      ),
    ).then(() => window.setTimeout(runPrint, 80))
  }
}

export async function printQuotation(order, logoSrc, money) {
  const resolvedLogo = await resolveLogoUrl(logoSrc)
  const html = buildQuotationHtml(order, resolvedLogo, money)
  triggerHiddenIframePrint(html, `Quotation_${order.orderId || 'Bill'}`)
}

export async function downloadQuotationPdf(order, logoSrc, money) {
  const resolvedLogo = await resolveLogoUrl(logoSrc)
  const html = buildQuotationHtml(order, resolvedLogo, money)
  // Print dialog lets every browser save a vector-crisp PDF with identical layout.
  triggerHiddenIframePrint(html, `Quotation_${order.orderId || 'Bill'}`)
}
