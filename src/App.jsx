import { useEffect, useMemo, useRef, useState } from 'react'
import { Barcode, ArrowUpRight } from 'lucide-react'
import companyLogo from './assets/company-logo.png'
import { calculateItemTotals, calculateQuoteSummary } from './data/portalData'
import { downloadQuotationPdf, printQuotation } from './utils/quotationDocument'
import SalesCalculationSection from './components/SalesCalculationSection'
import './App.css'

const emptySummary = {
  totalOrders: 0,
  pendingOrders: 0,
  openTickets: 0,
  resolvedTickets: 0,
  totalCustomers: 0,
  totalProducts: 0,
  totalServices: 0,
}

const todayBusinessDate = () =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date())

const apiBase = (import.meta.env.VITE_API_BASE_URL || '').replace(/\/$/, '')

async function api(path, options = {}) {
  const headers = new Headers(options.headers)
  if (options.body && !(options.body instanceof FormData)) {
    headers.set('Content-Type', 'application/json')
  }
  const response = await fetch(`${apiBase}/api${path}`, {
    ...options,
    headers,
    credentials: 'same-origin',
  })
  if (response.status === 204) return null
  const responseText = await response.text()
  let data
  try {
    data = JSON.parse(responseText)
  } catch {
    if (response.status === 404) {
      throw new Error(
        'API endpoint not found (HTTP 404). Make sure the backend server is deployed and /api is routed to it.',
      )
    }
    if (response.status === 502) {
      throw new Error(
        'The API server is unavailable. Start it with npm run dev locally or check the hosting service.',
      )
    }
    throw new Error(`The server returned an invalid response (HTTP ${response.status}).`)
  }
  if (!response.ok) {
    throw new Error(
      typeof data?.error === 'string'
        ? data.error
        : 'The request could not be completed.',
    )
  }
  return data
}

const money = (amount) =>
  new Intl.NumberFormat('en-IN', {
    style: 'currency',
    currency: 'INR',
    maximumFractionDigits: 0,
  }).format(amount || 0)

function App() {
  const [section, setSection] = useState('orders')
  const [clientMode, setClientMode] = useState('order')
  const [employee, setEmployee] = useState(null)
  const [setupToken, setSetupToken] = useState(
    () => new URLSearchParams(window.location.search).get('setup') || '',
  )
  const [products, setProducts] = useState([])
  const [services, setServices] = useState([])
  const [cart, setCart] = useState([])
  const [activeOrder, setActiveOrder] = useState(null)
  const [activeTicket, setActiveTicket] = useState(null)
  const [queue, setQueue] = useState('tickets')
  const [search, setSearch] = useState('')
  const [summary, setSummary] = useState(emptySummary)
  const [recordsByQueue, setRecordsByQueue] = useState({})
  const [queueLoading, setQueueLoading] = useState(false)
  const [employeeList, setEmployeeList] = useState([])
  const [editing, setEditing] = useState(null)
  const [ticketHistory, setTicketHistory] = useState([])
  const [formError, setFormError] = useState('')
  const [dashboardError, setDashboardError] = useState('')
  const [importMessage, setImportMessage] = useState('')
  const [loginError, setLoginError] = useState('')
  const [editError, setEditError] = useState('')
  const [managementUsers, setManagementUsers] = useState([])
  const [managementLoading, setManagementLoading] = useState(true)
  const [managementError, setManagementError] = useState('')
  const [managementMessage, setManagementMessage] = useState('')
  const [managementDraft, setManagementDraft] = useState(null)
  const [managementLink, setManagementLink] = useState('')
  const [newUser, setNewUser] = useState({ name: '', email: '', role: 'Employee' })
  const [setupError, setSetupError] = useState('')
  const [loading, setLoading] = useState(true)
  const [submitting, setSubmitting] = useState(false)
  const submittingRef = useRef(false)
  const [deleteTarget, setDeleteTarget] = useState(null)
  const [deleteError, setDeleteError] = useState('')
  const [resetTarget, setResetTarget] = useState(null)
  const [adminPassword, setAdminPassword] = useState('')
  const [resetError, setResetError] = useState('')
  const [signingOut, setSigningOut] = useState(false)
  const [signOutError, setSignOutError] = useState('')

  function beginSubmit() {
    if (submittingRef.current) return false
    submittingRef.current = true
    setSubmitting(true)
    return true
  }

  function endSubmit() {
    submittingRef.current = false
    setSubmitting(false)
  }

  useEffect(() => {
    let cancelled = false
    Promise.all([api('/auth/me'), api('/products'), api('/services')])
      .then(([auth, productList, serviceList]) => {
        if (cancelled) return
        setEmployee(auth.employee)
        setProducts(productList)
        setServices(serviceList)
        setLoading(false)
      })
      .catch((error) => {
        if (cancelled) return
        setLoginError(error.message)
        setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [])

  useEffect(() => {
    if (!employee || employee.role !== 'Admin') return
    let cancelled = false
    api('/management/employees')
      .then((list) => {
        if (!cancelled) setEmployeeList(list.filter((member) => member.isActive))
      })
      .catch(() => {
        if (!cancelled) setEmployeeList([])
      })
    return () => {
      cancelled = true
    }
  }, [employee, managementUsers])

  useEffect(() => {
    if (!employee) return
    let cancelled = false
    api('/management/summary')
      .then((nextSummary) => {
        if (!cancelled) setSummary(nextSummary)
      })
      .catch((error) => {
        if (!cancelled) setDashboardError(error.message)
      })
    return () => {
      cancelled = true
    }
  }, [employee])

  useEffect(() => {
    if (!employee || section !== 'employees') return
    let cancelled = false
    const timer = window.setTimeout(() => {
      if (cancelled) return
      setQueueLoading(true)
      api(`/management/${queue}?q=${encodeURIComponent(search)}`)
        .then((nextRecords) => {
          if (cancelled) return
          setRecordsByQueue((current) => ({ ...current, [queue]: nextRecords }))
          setDashboardError('')
        })
        .catch((error) => {
          if (!cancelled) setDashboardError(error.message)
        })
        .finally(() => {
          if (!cancelled) setQueueLoading(false)
        })
    }, search ? 200 : 0)
    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [employee, section, queue, search])

  useEffect(() => {
    if (!employee || employee.role !== 'Admin' || section !== 'user-management') return
    let cancelled = false
    api('/management/employees')
      .then((users) => {
        if (cancelled) return
        setManagementUsers(users)
        setManagementError('')
      })
      .catch((error) => {
        if (!cancelled) setManagementError(error.message)
      })
      .finally(() => {
        if (!cancelled) setManagementLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [employee, section])

  useEffect(() => {
    if (!editing && !deleteTarget && !resetTarget) return undefined
    const onKeyDown = (event) => {
      if (event.key !== 'Escape' || submittingRef.current) return
      if (resetTarget) setResetTarget(null)
      else if (deleteTarget) setDeleteTarget(null)
      else if (editing) setEditing(null)
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [editing, deleteTarget, resetTarget])

  const orderSummary = useMemo(
    () =>
      calculateQuoteSummary(
        cart.map((item) => ({
          ...item,
          unitPrice: item.price,
          taxRate: item.taxRate,
        })),
      ),
    [cart],
  )

  const queues = [
    { id: 'tickets', label: 'Support tickets', count: summary.openTickets },
    { id: 'orders', label: 'Orders', count: summary.totalOrders },
    { id: 'products', label: 'Products', count: summary.totalProducts ?? products.length },
    { id: 'services', label: 'Services', count: summary.totalServices ?? services.length },
    { id: 'customers', label: 'Customers', count: summary.totalCustomers || 0 },
  ]

  function addProduct(event) {
    const product = products.find((item) => item.id === event.target.value)
    if (!product) return
    setCart((items) =>
      items.some((item) => item.id === product.id)
        ? items
        : [...items, { ...product, qty: 1, discount: product.defaultDiscount || 0 }],
    )
    event.target.value = ''
    setFormError('')
  }

  function updateOrderField(id, field, value) {
    setCart((items) =>
      items.map((item) => {
        if (item.id !== id) return item
        if (field === 'qty') {
          const requested = Number(value)
          const quantity = Number.isSafeInteger(requested) ? requested : 1
          return {
            ...item,
            qty: Math.min(
              item.quantityOnHand,
              Math.max(1, quantity),
            ),
          }
        }
        return { ...item, [field]: value }
      }),
    )
  }

  async function placeOrder(event) {
    event.preventDefault()
    if (!beginSubmit()) return
    setFormError('')
    if (!cart.length) {
      setFormError('Add at least one product to continue.')
      endSubmit()
      return
    }
    const form = new FormData(event.currentTarget)
    const orderedItems = cart.map((item) => ({ ...item }))
    try {
      const result = await api('/orders', {
        method: 'POST',
        body: JSON.stringify({
          customerName: form.get('customerName'),
          companyName: form.get('company'),
          email: form.get('email'),
          phone: form.get('phone'),
          address: form.get('address'),
          deliveryAddress: form.get('deliveryAddress'),
          serviceId: form.get('service'),
          paymentTerms: form.get('paymentTerm'),
          expectedDelivery: form.get('expectedDelivery'),
          notes: form.get('notes'),
          items: cart.map((item) => ({
            productId: item.id,
            quantity: item.qty,
          })),
        }),
      })
      setActiveOrder({
        ...result,
        customerName: String(form.get('customerName')),
        companyName: String(form.get('company')),
        email: String(form.get('email')),
        phone: String(form.get('phone')),
        address: String(form.get('address')),
        deliveryAddress: String(form.get('deliveryAddress')),
        expectedDelivery: String(form.get('expectedDelivery') || ''),
        notes: String(form.get('notes') || ''),
        paymentTerms: String(form.get('paymentTerm')),
        serviceName: services.find((service) => service.id === form.get('service'))?.name || '',
        createdAt: new Date().toISOString(),
        items: orderedItems,
      })
      setCart([])
      if (employee) {
        api('/management/summary').then(setSummary).catch(() => {})
        setRecordsByQueue((current) => {
          const next = { ...current }
          delete next.orders
          delete next.customers
          return next
        })
      }
      window.scrollTo({ top: 0, behavior: 'smooth' })
    } catch (error) {
      setFormError(error.message)
    } finally {
      endSubmit()
    }
  }

  async function downloadSavedOrderBill(orderId, mode = 'pdf') {
    setDashboardError('')
    try {
      const fullOrder = await api(`/management/orders/${encodeURIComponent(orderId)}`)
      if (mode === 'print') {
        await printQuotation(fullOrder, companyLogo, money)
      } else {
        await downloadQuotationPdf(fullOrder, companyLogo, money)
      }
    } catch (error) {
      setDashboardError(error.message)
    }
  }

  async function raiseTicket(event) {
    event.preventDefault()
    if (!beginSubmit()) return
    setFormError('')
    const form = new FormData(event.currentTarget)
    try {
      const ticket = await api('/tickets', {
        method: 'POST',
        body: form,
      })
      setActiveTicket({
        ...ticket,
        customerName: String(form.get('customerName')),
      })
      if (employee) {
        api('/management/summary').then(setSummary).catch(() => {})
        setRecordsByQueue((current) => {
          const next = { ...current }
          delete next.tickets
          delete next.customers
          return next
        })
      }
      window.scrollTo({ top: 0, behavior: 'smooth' })
    } catch (error) {
      setFormError(error.message)
    } finally {
      endSubmit()
    }
  }

  async function signOut() {
    if (signingOut) return
    setSigningOut(true)
    setSignOutError('')
    setDashboardError('')
    try {
      await api('/auth/logout', { method: 'POST' })
      setEmployee(null)
      setEmployeeList([])
      setRecordsByQueue({})
      setSummary(emptySummary)
      setEditing(null)
      setDeleteTarget(null)
      setResetTarget(null)
      setManagementDraft(null)
      setManagementLink('')
      setManagementUsers([])
      setDashboardError('')
      setImportMessage('')
      setFormError('')
      setActiveOrder(null)
      setActiveTicket(null)
      setSection('orders')
      setQueue('tickets')
    } catch (error) {
      const message = error?.message || 'Could not sign out. Please try again.'
      setSignOutError(message)
      setDashboardError(message)
    } finally {
      setSigningOut(false)
    }
  }

  async function signIn(event) {
    event.preventDefault()
    setLoginError('')
    const form = new FormData(event.currentTarget)
    try {
      const result = await api('/auth/login', {
        method: 'POST',
        body: JSON.stringify({
          email: String(form.get('email')).trim(),
          password: String(form.get('password')),
        }),
      })
      setEmployee(result.employee)
      setSection('employees')
    } catch (error) {
      setLoginError(error.message)
    }
  }

  async function refreshManagementUsers() {
    const users = await api('/management/employees')
    setManagementUsers(users)
  }

  async function createManagedEmployee(event) {
    event.preventDefault()
    if (!beginSubmit()) return
    setManagementError('')
    setManagementMessage('')
    setManagementLink('')
    try {
      const result = await api('/management/employees', {
        method: 'POST',
        body: JSON.stringify(newUser),
      })
      await refreshManagementUsers()
      setNewUser({ name: '', email: '', role: 'Employee' })
      setManagementLink(result.setupUrl)
      setManagementMessage('Account created. Share this one-time setup link securely; it expires in 24 hours.')
    } catch (error) {
      setManagementError(error.message)
    } finally {
      endSubmit()
    }
  }

  async function saveManagedEmployee(event) {
    const id = event?.currentTarget?.dataset?.id
    if (!id || !managementDraft || managementDraft.id !== id || !beginSubmit()) return
    setManagementError('')
    setManagementMessage('')
    setManagementLink('')
    try {
      const updated = await api(`/management/employees/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        body: JSON.stringify({
          name: managementDraft.name,
          email: managementDraft.email,
          role: managementDraft.role,
          isActive: managementDraft.isActive,
        }),
      })
      setManagementDraft(null)
      await refreshManagementUsers()
      if (employee.id === id) {
        if (updated.isActive) {
          setEmployee({ id: updated.id, name: updated.name, email: updated.email, role: updated.role })
          if (updated.role !== 'Admin') setSection('employees')
        } else {
          setEmployee(null)
          setSection('orders')
        }
      }
      setManagementMessage('Employee account updated.')
    } catch (error) {
      setManagementError(error.message)
    } finally {
      endSubmit()
    }
  }

  function openResetPassword(user) {
    setResetError('')
    setAdminPassword('')
    setResetTarget(user)
  }

  async function submitAdminPasswordReset(event) {
    event.preventDefault()
    if (!resetTarget || !beginSubmit()) return
    setResetError('')
    setManagementError('')
    setManagementMessage('')
    setManagementLink('')
    if (!adminPassword.trim()) {
      setResetError('Enter a password in "Set Password by Admin" to continue.')
      endSubmit()
      return
    }
    if (adminPassword.length < 6) {
      setResetError('Password must be at least 6 characters.')
      endSubmit()
      return
    }
    try {
      await api(
        `/management/employees/${encodeURIComponent(resetTarget.id)}/password-reset`,
        { method: 'POST', body: JSON.stringify({ newPassword: adminPassword }) },
      )
      await refreshManagementUsers()
      setManagementMessage(`Password updated for ${resetTarget.name} (${resetTarget.email}). They can log in immediately.`)
      setResetTarget(null)
      setAdminPassword('')
    } catch (error) {
      setResetError(error.message)
    } finally {
      endSubmit()
    }
  }

  async function submitPasswordSetup(event) {
    event.preventDefault()
    setSetupError('')
    const form = new FormData(event.currentTarget)
    const password = String(form.get('password'))
    if (password !== String(form.get('confirmPassword'))) {
      setSetupError('The passwords do not match.')
      return
    }
    try {
      const result = await api('/auth/password-setup', {
        method: 'POST',
        body: JSON.stringify({ token: setupToken, password }),
      })
      window.history.replaceState({}, '', window.location.pathname)
      setSetupToken('')
      if (result.employee) {
        setEmployee(result.employee)
        setSection('employees')
      } else if (result.accountInactive) {
        setLoginError('Password updated. An administrator must activate this account before sign-in.')
      }
    } catch (error) {
      setSetupError(error.message)
    }
  }

  async function importBrowserData() {
    setDashboardError('')
    setImportMessage('')
    try {
      const saved = window.localStorage.getItem('sst-service-portal')
      if (!saved) {
        setImportMessage('No saved browser records were found.')
        return
      }
      const legacyRecords = JSON.parse(saved)
      const imported = await api('/management/import-browser-data', {
        method: 'POST',
        body: JSON.stringify(legacyRecords),
      })
      setImportMessage(
        `Imported ${imported.orders} orders, ${imported.tickets} tickets, and ${imported.enquiries} enquiries.`,
      )
      const [nextSummary, nextRecords] = await Promise.all([
        api('/management/summary'),
        api(`/management/${queue}?q=${encodeURIComponent(search)}`),
      ])
      setSummary(nextSummary)
      setRecordsByQueue({ [queue]: nextRecords })
    } catch (error) {
      setDashboardError(error.message)
    }
  }

  async function startEditing(type, record) {
    setEditError('')
    setTicketHistory([])
    setEditing({ type, key: record?.id || '', isNew: !record, data: record ? { ...record } : {} })
    if (type === 'tickets' && record) {
      try {
        setTicketHistory(
          await api(`/management/tickets/${encodeURIComponent(record.id)}/history`),
        )
      } catch (error) {
        setEditError(error.message)
      }
    }
  }

  const setEditField = (field, value) =>
    setEditing((current) => ({
      ...current,
      data: { ...current.data, [field]: value },
    }))

  async function saveEdit(event) {
    event.preventDefault()
    if (!beginSubmit()) return
    setEditError('')
    const { type, key, isNew, data } = editing
    const routes = {
      tickets: { path: `/management/tickets/${encodeURIComponent(key)}`, method: 'PUT' },
      orders: { path: `/management/orders/${encodeURIComponent(key)}`, method: 'PUT' },
      products: {
        path: isNew ? '/management/products' : `/management/products/${encodeURIComponent(key)}`,
        method: isNew ? 'POST' : 'PUT',
      },
      services: {
        path: isNew ? '/management/services' : `/management/services/${encodeURIComponent(key)}`,
        method: isNew ? 'POST' : 'PUT',
      },
    }
    const route = routes[type]
    const payload =
      type === 'tickets'
        ? {
          status: data.status,
          assignedEmployee: data.assignedEmployee || '',
          resolutionNotes: data.resolutionNotes || '',
          response: data.response || '',
        }
        : type === 'orders'
          ? {
            status: data.status,
            assignedEmployee: data.assignedEmployee || '',
            trackingId: data.trackingId || '',
          }
          : type === 'products'
            ? {
              name: data.name || '',
              brand: data.brand || '',
              model: data.model || '',
              sku: data.sku || '',
              description: data.description || '',
              price: Number(data.price),
              defaultDiscount: Number(data.defaultDiscount || 0),
              taxRate: Number(data.taxRate),
              warrantyPeriod: data.warrantyPeriod || '',
              availabilityStatus: data.availabilityStatus || 'Available',
              quantityOnHand: Number(data.quantityOnHand ?? 0),
            }
            : {
              name: data.name || '',
              category: data.category || '',
              description: data.description || '',
              price: data.price ?? '',
              status: data.status || 'Active',
            }
    try {
      const saveResult = await api(route.path, {
        method: route.method,
        body: JSON.stringify(payload),
      })
      setEditing(null)
      if (saveResult?.emailSent === true) {
        setImportMessage('Assignment saved and notification email sent.')
      } else if (saveResult?.emailSent === false) {
        setImportMessage('Assignment saved, but the notification email could not be sent (check email settings).')
      }
      if (type === 'products' || type === 'orders') {
        setProducts(await api('/products'))
      } else if (type === 'services') {
        setServices(await api('/services'))
      }
      const nextRecords = await api(
        `/management/${queue}?q=${encodeURIComponent(search)}`,
      )
      setRecordsByQueue((current) => {
        const next = { ...current, [queue]: nextRecords }
        if (type === 'orders' && queue !== 'products') {
          delete next.products
        }
        return next
      })
      setSummary(await api('/management/summary'))
    } catch (error) {
      setEditError(error.message)
    } finally {
      endSubmit()
    }
  }

  function openDeleteProduct(product) {
    setDeleteError('')
    setDeleteTarget(product)
  }

  async function confirmDeleteProduct(force = false) {
    if (!deleteTarget || !beginSubmit()) return
    setDeleteError('')
    setDashboardError('')
    try {
      await api(
        `/management/products/${encodeURIComponent(deleteTarget.id)}${force ? '?force=true' : ''}`,
        { method: 'DELETE' },
      )
      setRecordsByQueue((current) => {
        const next = {
          ...current,
          products: (current.products || []).filter((record) => record.id !== deleteTarget.id),
        }
        if (force) delete next.orders
        return next
      })
      setProducts(await api('/products'))
      setSummary(await api('/management/summary'))
      setDeleteTarget(null)
    } catch (error) {
      setDeleteError(error.message)
      const freshProducts = await api(
        `/management/products?q=${encodeURIComponent(queue === 'products' ? search : '')}`,
      ).catch(() => null)
      if (freshProducts) {
        setRecordsByQueue((current) => ({ ...current, products: freshProducts }))
        const updatedTarget = freshProducts.find((item) => item.id === deleteTarget.id)
        if (updatedTarget) setDeleteTarget(updatedTarget)
      }
    } finally {
      endSubmit()
    }
  }

  function renderClientOrder() {
    if (activeOrder) {
      const normalizedQuoteItems = activeOrder.items.map((item) => ({
        ...item,
        qty: Number(item.qty || 1),
        unitPrice: Number(item.price ?? item.unitPrice ?? 0),
        taxRate: Number(item.taxRate || 0),
        discount: Number(item.discount || 0),
      }))
      const quoteTotals = calculateQuoteSummary(normalizedQuoteItems)
      return (
        <section className="confirmation-page">
          <div className="confirmation-banner">
            <span className="success-mark">✓</span>
            <div>
              <p className="eyebrow">REQUEST RECEIVED</p>
              <h1>Thank you, {activeOrder.customerName}.</h1>
              <p>Our team will contact you to confirm your quote and next steps.</p>
            </div>
          </div>
          <article className="panel order-detail-panel">
            <div className="panel-heading">
              <div><span className="eyebrow">QUOTATION REFERENCE</span><h2>{activeOrder.orderId}</h2></div>
              <span className="status-pill">{activeOrder.status}</span>
            </div>
            <div className="table-wrap quotation-preview-wrap">
              <table className="quotation-table">
                <thead>
                  <tr>
                    <th>Company Product Name</th>
                    <th className="num">QTY</th>
                    <th className="num">Unit Price</th>
                    <th className="num">GST %</th>
                    <th className="num">Taxable Amount</th>
                    <th className="num">Tax Amount</th>
                    <th className="num">Total Amount</th>
                  </tr>
                </thead>
                <tbody>
                  {normalizedQuoteItems.map((item) => {
                    const line = calculateItemTotals(item)
                    return (
                      <tr key={item.id}>
                        <td>
                          <strong>{item.name}</strong>
                          <small>{[item.brand, item.sku].filter(Boolean).join(' · ')}{item.discount > 0 ? ` · Discount: -${money(item.discount)}` : ''}</small>
                        </td>
                        <td className="num">{item.qty}</td>
                        <td className="num">{money(item.unitPrice)}</td>
                        <td className="num">{item.taxRate}%</td>
                        <td className="num">{money(line.taxableAmount)}</td>
                        <td className="num">{money(line.taxAmount)}</td>
                        <td className="num"><strong>{money(line.total)}</strong></td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
            <div className="quotation-summary">
              <div><span>Subtotal</span><strong>{money(quoteTotals.subtotal)}</strong></div>
              {quoteTotals.totalDiscount > 0 && <div><span>Discount</span><strong>-{money(quoteTotals.totalDiscount)}</strong></div>}
              <div><span>Total Taxable Amount</span><strong>{money(quoteTotals.totalTaxable)}</strong></div>
              <div><span>Total Tax (GST)</span><strong>{money(quoteTotals.totalTax)}</strong></div>
              <div className="quotation-grand"><span>Grand Total</span><strong>{money(quoteTotals.grandTotal)}</strong></div>
            </div>
            <p className="detail-service">Service: {activeOrder.serviceName} · Payment: {activeOrder.paymentTerms}</p>
            <div className="button-row">
              <button className="button button-primary" onClick={() => downloadQuotationPdf(activeOrder, companyLogo, money)}>Download PDF</button>
              <button className="button button-secondary" onClick={() => printQuotation(activeOrder, companyLogo, money)}>Print</button>
              <button className="text-button" onClick={() => setActiveOrder(null)}>Submit another quote request</button>
            </div>
          </article>
        </section>
      )
    }
    return (
      <section className="orders-page">
        <div className="page-intro">
          <div>
            <p className="eyebrow">S S Technologies · ORDER DESK</p>
            <h1>Let’s get you <span>set up.</span></h1>
            <p>Tell us what your business needs. Our team will take it from here.</p>
          </div>
          <div className="intro-badge"><span>01</span><div><strong>Personalised service</strong><small>From quote to delivery</small></div></div>
        </div>
        <div className="form-layout">
          <form className="panel order-form" onSubmit={placeOrder}>
            <div className="step-heading">
              <span className="step-number">01</span>
              <div><h2>What do you need?</h2><p>Choose a service and add the products you’d like a quote for.</p></div>
            </div>
            <label className="field-label" htmlFor="service">Service required <span>*</span></label>
            <select id="service" name="service" required defaultValue="">
              <option value="" disabled>Select a service</option>
              {services.map((service) => <option key={service.id} value={service.id}>{service.name}</option>)}
            </select>
            <label className="field-label" htmlFor="product-select">Add products</label>
            <select id="product-select" className="product-select" defaultValue="" onChange={addProduct}>
              <option value="" disabled>Select a product to add</option>
              {products.length === 0 && <option value="" disabled>No products currently in stock</option>}
              {products.map((product) => (
                <option key={product.id} value={product.id}>{product.name} · {money(product.price)} · {product.quantityOnHand} in stock</option>
              ))}
            </select>
            {cart.length > 0 && (
              <div className="cart-table">
                {cart.map((item) => (
                  <div className="cart-row" key={item.id}>
                    <span className="product-icon">▦</span>
                    <span className="product-copy"><strong>{item.name}</strong><small>{item.sku} · {item.quantityOnHand} in stock · {item.warrantyPeriod || 'Warranty details on request'}</small></span>
                    <label className="qty-control"><span className="sr-only">Quantity for {item.name}</span><input type="number" min="1" max={item.quantityOnHand} step="1" value={item.qty} onChange={(event) => updateOrderField(item.id, 'qty', event.target.value)} /></label>
                    <strong className="line-price">{money(calculateQuoteSummary([{ ...item, qty: item.qty, unitPrice: item.price, taxRate: item.taxRate, discount: item.discount || 0 }]).grandTotal)}</strong>
                    <button className="remove-button" type="button" aria-label={`Remove ${item.name}`} onClick={() => setCart((items) => items.filter((row) => row.id !== item.id))}>×</button>
                  </div>
                ))}
              </div>
            )}
            <div className="form-divider" />
            <div className="step-heading">
              <span className="step-number">02</span>
              <div><h2>Your details</h2><p>So we know where to send your personalised quote.</p></div>
            </div>
            <div className="field-grid">
              <label className="field-label">Full name <span>*</span><input name="customerName" autoComplete="name" placeholder="e.g. Ramesh Kumar" required /></label>
              <label className="field-label">Company name<input name="company" autoComplete="organization" placeholder="Your company" /></label>
              <label className="field-label">Work email <span>*</span><input type="email" name="email" autoComplete="email" placeholder="you@company.com" required /></label>
              <label className="field-label">Phone number <span>*</span><input type="tel" name="phone" autoComplete="tel" placeholder="+91 98765 43210" required /></label>
              <label className="field-label">Expected delivery date<input type="date" name="expectedDelivery" min={todayBusinessDate()} /></label>
              <label className="field-label field-wide">Billing address <span>*</span><textarea name="address" autoComplete="street-address" rows="2" placeholder="Street, city, state, PIN code" required /></label>
              <label className="field-label field-wide">Delivery address <span>*</span><textarea name="deliveryAddress" rows="2" placeholder="Where should we deliver?" required /></label>
            </div>
            <div className="form-divider" />
            <div className="field-grid">
              <label className="field-label">Preferred payment terms
                <select name="paymentTerm" defaultValue="Payment Due Within 10 Days">
                  <option>Payment Due Within 10 Days</option>
                  <option>Payment Due Within 15 Days</option>
                  <option>Payment Due Within 30 Days</option>
                  <option>On delivery</option>
                </select>
              </label>
              <label className="field-label field-wide">Anything else we should know?
                <textarea name="notes" rows="3" placeholder="Delivery instructions, special requirements…" />
              </label>
            </div>
            {formError && <p className="form-error" role="alert">{formError}</p>}
            <div className="submit-row">
              <span><span className="secure-dot">✓</span> Your information is sent securely to our team</span>
              <button className="button button-primary" type="submit" disabled={submitting}>{submitting ? 'Submitting…' : 'Request my quote'} <span aria-hidden="true">→</span></button>
            </div>
          </form>
          <aside className="order-aside">
            <article className="panel quote-card">
              <span className="eyebrow">YOUR ESTIMATE</span>
              <h3>Order summary</h3>
              {cart.length ? (
                <>
                  <div className="estimate-lines">
                    {cart.map((item) => {
                      const totals = calculateQuoteSummary([{
                        ...item,
                        qty: item.qty,
                        unitPrice: item.price,
                        taxRate: item.taxRate,
                        discount: item.discount || 0,
                      }])
                      return <div key={item.id}><span>{item.qty} × {item.name}</span><strong>{money(totals.grandTotal)}</strong></div>
                    })}
                  </div>
                  <div className="estimate-total"><span>Estimated total, incl. tax</span><strong>{money(orderSummary.grandTotal)}</strong></div>
                  <p className="estimate-note">Includes applicable GST. Final pricing is confirmed in your quotation.</p>
                </>
              ) : (
                <p className="empty-hint">Your selected products and estimated total will appear here.</p>
              )}
            </article>
            <article className="trust-card">
              <span>✧</span><div><strong>Need a hand?</strong><p>Talk to our team at <a href="tel:+917718953563">+91 7718953563</a></p></div>
            </article>
            <button className="ticket-link-card" onClick={() => { setClientMode('support'); setFormError('') }}>
              <span className="ticket-link-icon">?</span><span><strong>Technical support</strong><small>Raise a ticket with our team</small></span><span aria-hidden="true">→</span>
            </button>
          </aside>
        </div>
      </section>
    )
  }

  function renderSupport() {
    if (activeTicket) {
      return (
        <section className="support-page">
          <div className="support-confirmation panel">
            <span className="success-mark">✓</span>
            <p className="eyebrow">SUPPORT REQUEST RECEIVED</p>
            <h1>Thank you, {activeTicket.customerName}.</h1>
            <p>Your case is in our support queue. Keep this reference handy.</p>
            <div className="support-reference"><span>Ticket reference</span><strong>{activeTicket.ticketId}</strong></div>
            <div className="response-box"><span className="eyebrow">CURRENT STATUS</span><p>Our support team will review your request.</p><span className="status-pill">{activeTicket.status}</span></div>
            <button className="button button-secondary" onClick={() => { setActiveTicket(null); setClientMode('order') }}>Return to the order desk</button>
          </div>
        </section>
      )
    }
    return (
      <section className="support-page">
        <div className="support-page-heading">
          <p className="eyebrow">S S Technologies · CUSTOMER CARE</p>
          <h1>Technical support</h1>
          <p>Raise a ticket and our technical team will follow up. Fields marked * are required.</p>
        </div>
        <form className="panel support-form" onSubmit={raiseTicket}>
          <div className="field-grid">
            <label className="field-label">Customer name <span>*</span><input name="customerName" autoComplete="name" placeholder="Full name" required maxLength="120" /></label>
            <label className="field-label">Email address <span>*</span><input name="email" type="email" autoComplete="email" placeholder="you@company.com" required /></label>
            <label className="field-label">Contact number <span>*</span><input name="phone" type="tel" autoComplete="tel" placeholder="+91 98765 43210" required /></label>
            <label className="field-label">Company name<input name="companyName" autoComplete="organization" placeholder="Optional" maxLength="160" /></label>
            <label className="field-label">Issue category <span>*</span>
              <select name="category" defaultValue="" required>
                <option value="" disabled>Select a category</option>
                <option>Hardware</option><option>Software</option><option>Network</option><option>Account access</option><option>Warranty</option><option>Other</option>
              </select>
            </label>
            <label className="field-label">Priority <span>*</span>
              <select name="priority" defaultValue="Medium" required>
                <option>Low</option><option>Medium</option><option>High</option><option>Critical</option>
              </select>
            </label>
            <label className="field-label field-wide">Subject <span>*</span><input name="subject" placeholder="A short summary of the issue" required maxLength="200" /></label>
            <label className="field-label field-wide">Detailed issue description <span>*</span><textarea name="description" rows="7" placeholder="Explain what happened, which device or service is affected, and any troubleshooting you have tried…" required maxLength="10000" /></label>
            <label className="field-label field-wide"><div className="field-label-head">Attachment <small className="optional-label">(optional · max 4 MB)</small></div><input type="file" name="attachment" accept=".jpg,.jpeg,.png,.webp,.pdf,.doc,.docx" /></label>
          </div>
          {formError && <p className="form-error" role="alert">{formError}</p>}
          <div className="submit-row">
            <span><span className="secure-dot">✓</span> Your ticket is visible only to authorized employees</span>
            <button className="button button-primary" type="submit" disabled={submitting}>{submitting ? 'Submitting…' : 'Submit support ticket'} <span aria-hidden="true">→</span></button>
          </div>
        </form>
      </section>
    )
  }

  function renderEmployeeDashboard() {
    if (!employee) {
      return (
        <section className="login-page">
          <div className="login-art">
            <span className="login-orbit orbit-one" /><span className="login-orbit orbit-two" />
            <div className="login-art-content"><img className="login-art-logo" src={companyLogo} alt="" /><p className="eyebrow">S S Technologies</p><h2>Great Technology<br />That <span>Moves You Forward</span></h2><p>One place to keep every customer promise moving.</p><div className="login-mini-stat"><span>✦</span><div><strong>Operations portal</strong><small>Orders · Support</small></div></div></div>
          </div>
          <div className="login-panel">
            <p className="eyebrow">EMPLOYEE ACCESS</p>
            <h1>Welcome back.</h1>
            <p className="login-subtitle">Sign in with your employee email and password.</p>
            <form onSubmit={signIn}>
              <label className="field-label">Work email<input type="email" name="email" autoComplete="username" placeholder="you@company.com" required /></label>
              <label className="field-label">Password<input type="password" name="password" autoComplete="current-password" placeholder="Enter your password" required /></label>
              {loginError && <p className="form-error" role="alert">{loginError}</p>}
              <button className="button button-primary login-button" type="submit">Sign in to workspace <span aria-hidden="true">→</span></button>
            </form>
            <p className="security-note">Employee passwords are stored as salted hashes on the server.</p>
          </div>
        </section>
      )
    }

    const metrics = [
      ['Total orders', summary.totalOrders, 'orders'],
      ['Pending orders', summary.pendingOrders, 'orders'],
      ['Open tickets', summary.openTickets, 'tickets'],
      ['Resolved tickets', summary.resolvedTickets, 'tickets'],
      ['Customers', summary.totalCustomers || 0, 'customers'],
    ]
    const canManageCatalog = employee.role === 'Admin'
    const records = recordsByQueue[queue] || []
    const isInitialQueueLoad = queueLoading && !recordsByQueue[queue]

    return (
      <section className="employee-page">
        <div className="employee-heading">
          <div><p className="eyebrow">S S Technologies · OPERATIONS</p><h1>Welcome, {employee.name.split(' ')[0]}.</h1><p>{employee.email} · {employee.role}</p></div>
          <div className="employee-heading-actions">
            <a
              className="button button-primary barcode-cta-button"
              href="https://sstech-qr.vercel.app/print-qr"
              target="_blank"
              rel="noopener noreferrer"
            >
              <Barcode size={20} aria-hidden="true" />
              <span>PRINT BARCODES FOR PRODUCTS</span>
              <ArrowUpRight size={18} aria-hidden="true" />
            </a>
            <span className="date-chip">{employee.role}</span>
          </div>
        </div>
        <div className="metric-grid">
          {metrics.map(([label, count, target]) => (
            <button className="metric-card" key={label} onClick={() => { setQueue(target); setSearch('') }}>
              <span>{label}</span><strong>{count}</strong><small>Open workspace <span aria-hidden="true">↗</span></small>
            </button>
          ))}
        </div>
        <section className="panel queue-panel">
          <div className="queue-header"><div><p className="eyebrow">WORKSPACE</p><h2>{queues.find((item) => item.id === queue)?.label}</h2></div><label className="queue-search"><span className="sr-only">Search {queue}</span><input type="search" value={search} onChange={(event) => setSearch(event.target.value)} placeholder={queue === 'products' ? 'Search products by name, brand, model, SKU…' : queue === 'customers' ? 'Search customers by name, company, email, phone…' : `Search ${queue}…`} /></label></div>
          <div className="queue-tabs" role="tablist">
            {queues.map((item) => (
              <button role="tab" aria-selected={queue === item.id} className={queue === item.id ? 'queue-tab selected' : 'queue-tab'} key={item.id} onClick={() => { setQueue(item.id); setSearch('') }}>
                {item.label}<span>{item.count}</span>
              </button>
            ))}
          </div>
          {dashboardError && <p className="form-error dashboard-error" role="alert">{dashboardError}</p>}
          {importMessage && <p className="import-message" role="status">{importMessage}</p>}
          <div className="table-wrap">
            {queue === 'tickets' && (
              <table><thead><tr><th>Ticket</th><th>Customer / issue</th><th>Priority</th><th>Assigned to</th><th>Status</th><th /></tr></thead><tbody>
                {records.map((ticket) => <tr key={ticket.id}><td><strong>{ticket.id}</strong><small>{ticket.createdAt ? new Date(ticket.createdAt).toLocaleDateString() : '—'}</small></td><td><strong>{ticket.customerName}</strong><small>{ticket.subject}</small></td><td><span className={`priority priority-${(ticket.priority || 'medium').toLowerCase()}`}>{ticket.priority || 'Medium'}</span></td><td>{ticket.assignedEmployee || 'Unassigned'}</td><td><span className="status-pill">{ticket.status || 'Open'}</span></td><td><button className="table-action" onClick={() => startEditing('tickets', ticket)}>Update</button></td></tr>)}
              </tbody></table>
            )}
            {queue === 'orders' && (
              <table><thead><tr><th>Order</th><th>Customer</th><th>Delivery</th><th>Total</th><th>Status</th><th /></tr></thead><tbody>
                {records.map((order) => <tr key={order.id}><td><strong>{order.id}</strong><small>{order.createdAt ? new Date(order.createdAt).toLocaleDateString() : '—'}</small></td><td><strong>{order.customerName}</strong><small>{order.companyName}</small></td><td>{order.itemsSummary || order.deliveryAddress}</td><td>{money(order.totalAmount)}</td><td><span className={`status-pill status-${(order.status || 'new').toLowerCase()}`}>{order.status || 'NEW'}</span></td><td><button className="table-action" onClick={() => startEditing('orders', order)}>Edit</button><button className="table-action" onClick={() => downloadSavedOrderBill(order.id, 'pdf')}>Bill / PDF</button></td></tr>)}
              </tbody></table>
            )}
            {queue === 'products' && (
              <table><thead><tr><th>Product</th><th>Brand / model</th><th>SKU</th><th>Price</th><th>Stock</th><th>Availability</th><th /></tr></thead><tbody>
                {records.map((product) => <tr key={product.id}><td><strong>{product.name}</strong><small>{product.description}</small></td><td>{product.brand} {product.model}</td><td>{product.sku}</td><td>{money(product.price)}</td><td>{product.quantityOnHand}</td><td>{product.availabilityStatus}</td><td>{canManageCatalog && <><button className="table-action" onClick={() => startEditing('products', product)}>Edit</button><button className="table-action" onClick={() => openDeleteProduct(product)}>Delete</button></>}</td></tr>)}
              </tbody></table>
            )}
            {queue === 'services' && (
              <table><thead><tr><th>Service</th><th>Category</th><th>Description</th><th>Price</th><th>Status</th><th /></tr></thead><tbody>
                {records.map((service) => <tr key={service.id}><td><strong>{service.name}</strong></td><td>{service.category}</td><td>{service.description}</td><td>{service.price === null ? 'On request' : money(service.price)}</td><td>{service.status}</td><td>{canManageCatalog && <button className="table-action" onClick={() => startEditing('services', service)}>Edit</button>}</td></tr>)}
              </tbody></table>
            )}
            {queue === 'customers' && (
              <table><thead><tr><th>Customer</th><th>Company</th><th>Email</th><th>Contact</th><th>Address</th></tr></thead><tbody>
                {records.map((customer) => <tr key={customer.id}><td><strong>{customer.name}</strong><small>{customer.id}</small></td><td>{customer.companyName}</td><td>{customer.email}</td><td>{customer.phone}</td><td>{customer.address}</td></tr>)}
              </tbody></table>
            )}
            {isInitialQueueLoad && <p className="empty-table">Loading {queue}…</p>}
            {!isInitialQueueLoad && !records.length && <p className="empty-table">No {queue} found.</p>}
          </div>
          <div className="queue-tabs dashboard-actions">
            {canManageCatalog && <button className="button button-secondary" onClick={() => startEditing(queue, null)} disabled={!['products', 'services'].includes(queue)}>Add {queue === 'products' ? 'product' : 'service'}</button>}
            {canManageCatalog && <button className="button button-secondary" onClick={importBrowserData}>Import saved browser records</button>}
            <button className="button button-secondary" onClick={() => { setSearch(''); setQueue('products') }}>Search product</button>
            <button className="button button-secondary" onClick={() => { setSearch(''); setQueue('customers') }}>Search customer</button>
          </div>
        </section>
      </section>
    )
  }

  function renderPasswordSetup() {
    return (
      <section className="login-page setup-page">
        <div className="login-panel setup-panel">
          <p className="eyebrow">SECURE ACCOUNT SETUP</p>
          <h1>Set your password.</h1>
          <p className="login-subtitle">Choose a password with at least 12 characters. This one-time link expires after 24 hours.</p>
          <form onSubmit={submitPasswordSetup}>
            <label className="field-label">New password<input type="password" name="password" autoComplete="new-password" minLength="12" maxLength="256" required /></label>
            <label className="field-label">Confirm password<input type="password" name="confirmPassword" autoComplete="new-password" minLength="12" maxLength="256" required /></label>
            {setupError && <p className="form-error" role="alert">{setupError}</p>}
            <button className="button button-primary login-button" type="submit">Save password</button>
          </form>
        </div>
      </section>
    )
  }

  function renderEmployeeManagement() {
    if (employee?.role !== 'Admin') return null
    return (
      <section className="employee-page user-management-page">
        <div className="employee-heading">
          <div><p className="eyebrow">ADMINISTRATION</p><h1>Employee Management</h1><p>Manage account access, roles, and password setup.</p></div>
          <span className="date-chip">{managementUsers.length} accounts</span>
        </div>
        <section className="panel account-create-panel">
          <h2>Add an account</h2>
          <form className="account-create-form" onSubmit={createManagedEmployee}>
            <label className="field-label">Name<input value={newUser.name} onChange={(event) => setNewUser({ ...newUser, name: event.target.value })} maxLength="120" required /></label>
            <label className="field-label">Email<input type="email" value={newUser.email} onChange={(event) => setNewUser({ ...newUser, email: event.target.value })} maxLength="254" required /></label>
            <label className="field-label">Role<select value={newUser.role} onChange={(event) => setNewUser({ ...newUser, role: event.target.value })}><option>Employee</option><option>Admin</option></select></label>
            <button className="button button-primary" type="submit" disabled={submitting}>{submitting ? 'Creating…' : 'Create account'}</button>
          </form>
          <p className="security-note">The user chooses their own password using a one-time setup link. No password is generated or displayed here.</p>
        </section>
        {managementError && <p className="form-error dashboard-error" role="alert">{managementError}</p>}
        {managementMessage && <p className="import-message" role="status">{managementMessage}</p>}
        {managementLink && <label className="field-label setup-link-field">One-time setup link<input readOnly value={managementLink} onFocus={(event) => event.target.select()} /></label>}
        <section className="panel user-management-panel">
          {managementLoading ? <p className="loading-message">Loading employee accounts…</p> : (
            <div className="table-wrap">
              <table>
                <thead><tr><th>User ID</th><th>Name</th><th>Email</th><th>Role</th><th>Status</th><th>Created</th><th>Actions</th></tr></thead>
                <tbody>
                  {managementUsers.map((user) => {
                    const draft = managementDraft?.id === user.id ? managementDraft : null
                    return (
                      <tr key={user.id}>
                        <td><small>{user.id}</small></td>
                        <td>{draft ? <input aria-label={`Name for ${user.email}`} value={draft.name} onChange={(event) => setManagementDraft({ ...draft, name: event.target.value })} maxLength="120" /> : user.name}</td>
                        <td>{draft ? <input aria-label={`Email for ${user.name}`} type="email" value={draft.email} onChange={(event) => setManagementDraft({ ...draft, email: event.target.value })} maxLength="254" /> : user.email}</td>
                        <td>{draft ? <select aria-label={`Role for ${user.email}`} value={draft.role} onChange={(event) => setManagementDraft({ ...draft, role: event.target.value })}><option>Employee</option><option>Admin</option></select> : user.role}</td>
                        <td>{draft ? <select aria-label={`Status for ${user.email}`} value={draft.isActive ? 'active' : 'inactive'} onChange={(event) => setManagementDraft({ ...draft, isActive: event.target.value === 'active' })}><option value="active">Active</option><option value="inactive">Inactive</option></select> : user.isActive ? 'Active' : user.hasPassword ? 'Inactive' : 'Setup pending'}</td>
                        <td>{new Date(`${user.createdAt.replace(' ', 'T')}Z`).toLocaleDateString()}</td>
                        <td className="account-actions">
                          {draft ? <>
                            <button className="table-action" data-id={user.id} onClick={saveManagedEmployee} disabled={submitting}>{submitting ? 'Saving…' : 'Save'}</button>
                            <button className="table-action" onClick={() => setManagementDraft(null)} disabled={submitting}>Cancel</button>
                          </> : <>
                            <button className="table-action" onClick={() => setManagementDraft({ id: user.id, name: user.name, email: user.email, role: user.role, isActive: Boolean(user.isActive) })}>Edit</button>
                            <button className="table-action" onClick={() => openResetPassword(user)}>Reset password</button>
                          </>}
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
              {!managementUsers.length && !managementLoading && <p className="empty-table">No employee accounts found.</p>}
            </div>
          )}
        </section>
      </section>
    )
  }

  function renderAbout() {
    const strengths = [
      {
        title: 'Customer-Centric Approach',
        text: 'Solutions designed around your business requirements.',
      },
      {
        title: 'Reliable IT Support',
        text: 'Dependable technical assistance to keep your operations running smoothly.',
      },
      {
        title: 'Quality Products',
        text: 'Hardware products from established technology brands.',
      },
      {
        title: 'Technical Expertise',
        text: 'Professional knowledge across IT infrastructure, security and technology solutions.',
      },
      {
        title: 'Customized Solutions',
        text: 'Flexible services that adapt to your organization’s needs.',
      },
      {
        title: 'Long-Term Partnership',
        text: 'Building lasting relationships through trust, transparency and consistent service.',
      },
    ]

    const expertise = [
      {
        num: '01',
        title: 'Information Technology Services',
        text: 'Comprehensive IT solutions designed to improve business operations, infrastructure and technology management.',
      },
      {
        num: '02',
        title: 'Server & Network Security',
        text: 'Security-focused solutions to help protect business infrastructure, networks and critical information.',
      },
      {
        num: '03',
        title: 'Patch Management',
        text: 'Regular software updates and patch management to improve system security, stability and performance.',
      },
      {
        num: '04',
        title: 'IT Infrastructure Management',
        text: 'Efficient management and support of IT infrastructure to ensure smooth and reliable business operations.',
      },
      {
        num: '05',
        title: 'Hardware & IT Products',
        text: 'Reliable IT hardware and technology products to meet business and organizational requirements.',
      },
      {
        num: '06',
        title: 'Software Development & IT Consulting',
        text: 'Technology-driven solutions and professional guidance to help businesses address their IT challenges.',
      },
    ]

    return (
      <section className="about-page">
        <div className="page-intro">
          <div>
            <p className="eyebrow">ABOUT US</p>
            <h1>Thoughtful Technology. <span>Reliable Solutions.</span></h1>
            <p>Your Trusted Partner in IT Services &amp; Technology Solutions</p>
          </div>
          <div className="intro-badge">
            <span>20+</span>
            <div><strong>Years of Experience</strong><small>Committed to innovation</small></div>
          </div>
        </div>

        <article className="panel about-lead">
          <p>
            S.S. Technologies is a trusted IT services and technology solutions provider, delivering reliable IT infrastructure, cybersecurity, software solutions, IT consulting and hardware products to businesses.
          </p>
          <p>
            We help organizations simplify their IT operations, strengthen security, improve performance and embrace digital transformation through practical, innovative and customized technology solutions.
          </p>
          <p>
            With a customer-first approach and a commitment to quality, we focus on building long-term business relationships by providing dependable services, professional expertise and solutions tailored to every client’s requirements.
          </p>
        </article>

        <div className="about-hero panel">
          <div className="about-hero-copy">
            <p className="eyebrow">WHO WE ARE</p>
            <h2>20 Years of Experience. A Commitment to Innovation.</h2>
            <p>
              For over two decades, S.S. Technologies has been committed to delivering dependable IT services and quality hardware solutions that help businesses operate efficiently and grow with confidence.
            </p>
            <p>
              What began with a vision to provide better technology solutions has evolved into a business focused on supporting the changing IT needs of modern organizations.
            </p>
            <p>
              Over the years, we have expanded our capabilities across IT infrastructure management, server security, cybersecurity, software development, hardware supply, patch management and IT consulting.
            </p>
            <p>
              <strong>Our goal is simple:</strong> to make technology work better for your business.
            </p>
            <p>
              We understand that every organization has different technology requirements. That’s why we focus on understanding our clients’ needs and delivering solutions that are practical, scalable and reliable.
            </p>
            <p>
              Through our industry partnerships, technical expertise and customer-focused approach, we aim to provide quality products and services that create lasting value. Today, we continue our journey with the same commitment to innovation, reliability and customer satisfaction.
            </p>
          </div>
          <div className="about-hero-brand">
            <img className="about-logo" src={companyLogo} alt="S S Technologies" />
            <div className="about-contact-card">
              <strong>Contact Details</strong>
              <a href="tel:02240066213">022-40066213</a>
              <a href="tel:+917718953563">+91 7718953563</a>
              <a href="mailto:info@s-stechnologies.com">info@s-stechnologies.com</a>
              <a href="https://s-stechnologies.com" target="_blank" rel="noreferrer">https://s-stechnologies.com</a>
            </div>
          </div>
        </div>

        <section className="about-section">
          <div className="about-section-heading">
            <p className="eyebrow">WHY CHOOSE US</p>
            <h2>Your Business Deserves the Right Technology Partner.</h2>
            <p>
              At S.S. Technologies, we believe that successful technology solutions are built on trust, expertise and consistent support. We work closely with our clients to understand their challenges and provide solutions that support their business goals.
            </p>
          </div>
          <div className="about-grid about-grid-3">
            {strengths.map((item) => (
              <article className="panel about-card" key={item.title}>
                <span className="about-check" aria-hidden="true">✓</span>
                <h3>{item.title}</h3>
                <p>{item.text}</p>
              </article>
            ))}
          </div>
        </section>

        <section className="about-section">
          <div className="about-section-heading">
            <p className="eyebrow">OUR EXPERTISE</p>
            <h2>Complete IT Solutions for Your Business</h2>
          </div>
          <div className="about-grid about-grid-3">
            {expertise.map((item) => (
              <article className="panel about-card" key={item.num}>
                <span className="step-number">{item.num}</span>
                <h3>{item.title}</h3>
                <p>{item.text}</p>
              </article>
            ))}
          </div>
        </section>

        <div className="about-mv-grid">
          <article className="panel about-card about-mv-card">
            <p className="eyebrow">OUR MISSION</p>
            <p>
              To empower businesses with reliable, innovative and cost-effective IT solutions that improve productivity, strengthen security and support sustainable growth.
            </p>
          </article>
          <article className="panel about-card about-mv-card">
            <p className="eyebrow">OUR VISION</p>
            <p>
              To become a trusted technology partner for businesses by delivering meaningful innovation, dependable services and long-term value.
            </p>
          </article>
        </div>

        <section className="about-cta">
          <p className="eyebrow">LET’S BUILD A SMARTER FUTURE TOGETHER</p>
          <h2>Ready to move your business forward?</h2>
          <p>
            Looking for reliable IT services, quality hardware products or professional technology support?
            S.S. Technologies is ready to help your business move forward with the right technology solutions.
          </p>
          <p className="about-cta-tagline">Thoughtful Technology. Reliable Solutions.</p>
          <div className="about-cta-meta">
            <span><strong>Email:</strong> <a href="mailto:info@s-stechnologies.com">info@s-stechnologies.com</a></span>
            <span><strong>Website:</strong> <a href="https://s-stechnologies.com" target="_blank" rel="noreferrer">https://s-stechnologies.com</a></span>
          </div>
          <div className="button-row about-cta-actions">
            <button className="button about-cta-btn-light" onClick={() => { setSection('orders'); setClientMode('order'); setFormError('') }}>Request a quote <span aria-hidden="true">→</span></button>
            <button className="button about-cta-btn-outline" onClick={() => { setSection('orders'); setClientMode('support'); setActiveTicket(null); setFormError('') }}>Raise a support ticket</button>
          </div>
        </section>
      </section>
    )
  }

  return (
    <div className="app-shell">
      <header className="topbar">
        <a className="brand" href="#home" onClick={(event) => { event.preventDefault(); setSection('orders'); setClientMode('order'); setActiveOrder(null); setActiveTicket(null) }} aria-label="S S Technologies">
          <img className="company-logo" src={companyLogo} alt="" />
          <span>S S Technologies<span className="brand-light"></span><small>Computer Sales Service, AMC, Networking</small></span>
        </a>
        <nav className="main-nav" aria-label="Main navigation">
          <button className={section === 'orders' && clientMode === 'order' ? 'nav-link active' : 'nav-link'} onClick={() => { setSection('orders'); setClientMode('order'); setFormError('') }}>Order desk</button>
          <button className={section === 'orders' && clientMode === 'support' ? 'nav-link active' : 'nav-link'} onClick={() => { setSection('orders'); setClientMode('support'); setActiveTicket(null); setFormError('') }}>Ticket</button>
          <button className={section === 'about' ? 'nav-link active' : 'nav-link'} onClick={() => { setSection('about'); setFormError('') }}>About Us</button>
          <button className={section === 'employees' ? 'nav-link active' : 'nav-link'} onClick={() => setSection('employees')}>Employees</button>
          {employee && <button className={section === 'sales-calculation' ? 'nav-link active' : 'nav-link'} onClick={() => setSection('sales-calculation')}>Sales Calculation</button>}
          {employee?.role === 'Admin' && <button className={section === 'user-management' ? 'nav-link active' : 'nav-link'} onClick={() => { setManagementLoading(true); setSection('user-management') }}>User Management</button>}
        </nav>
        <div className="header-right">
          {employee ? (
            <button type="button" className="account-button" onClick={signOut} disabled={signingOut}><span className="avatar">{employee.name.split(' ').map((part) => part[0]).join('').slice(0, 2)}</span><span>{employee.name} <small>{signingOut ? 'Signing out…' : 'Sign out'}</small></span></button>
          ) : (
            <button type="button" className="login-shortcut" onClick={() => setSection('employees')}>Employee login <span aria-hidden="true">↗</span></button>
          )}
        </div>
      </header>
      {signOutError && (
        <div className="signout-error-banner" role="alert">
          <span>{signOutError}</span>
          <button type="button" className="banner-close" aria-label="Dismiss" onClick={() => setSignOutError('')}>×</button>
        </div>
      )}
      <main>
        {loading && <p className="loading-message">Connecting to S.S. Technologies services…</p>}
        {!loading && setupToken && renderPasswordSetup()}
        {!loading && !setupToken && section === 'orders' && clientMode === 'order' && renderClientOrder()}
        {!loading && !setupToken && section === 'orders' && clientMode === 'support' && renderSupport()}
        {!loading && !setupToken && section === 'about' && renderAbout()}
        {!loading && !setupToken && section === 'employees' && renderEmployeeDashboard()}
        {!loading && !setupToken && section === 'sales-calculation' && employee && <SalesCalculationSection api={api} />}
        {!loading && !setupToken && section === 'user-management' && renderEmployeeManagement()}
      </main>
      {editing && (
        <div className="modal-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) setEditing(null) }}>
          <form className="edit-modal" onSubmit={saveEdit}>
            <button className="modal-close" type="button" aria-label="Close" onClick={() => setEditing(null)}>×</button>
            <p className="eyebrow">UPDATE RECORD</p>
            <h2>{editing.isNew ? `Add ${editing.type.slice(0, -1)}` : editing.data.subject || editing.data.name || editing.data.id}</h2>
            {editing.type === 'tickets' && <>
              <div className="ticket-description"><strong>{editing.data.category} · {editing.data.customerName}</strong><p>{editing.data.description}</p>{editing.data.attachmentName && <a href={`${apiBase}/api/management/tickets/${encodeURIComponent(editing.key)}/attachment`}>Download {editing.data.attachmentName}</a>}</div>
              <label className="field-label">Ticket status<select value={editing.data.status} onChange={(event) => setEditField('status', event.target.value)}>{['Open', 'In Progress', 'Pending', 'Resolved', 'Closed'].map((status) => <option key={status}>{status}</option>)}</select></label>
              <label className="field-label">Assigned employee
                {employee?.role === 'Admin' && employeeList.length > 0 ? (
                  <select value={editing.data.assignedEmployee || ''} onChange={(event) => setEditField('assignedEmployee', event.target.value)}>
                    <option value="">Unassigned</option>
                    {editing.data.assignedEmployee && !employeeList.some((member) => member.email === editing.data.assignedEmployee) && (
                      <option value={editing.data.assignedEmployee}>{editing.data.assignedEmployee} (inactive)</option>
                    )}
                    {employeeList.map((member) => (
                      <option key={member.email} value={member.email}>{member.name} ({member.email})</option>
                    ))}
                  </select>
                ) : (
                  <input value={editing.data.assignedEmployee || ''} onChange={(event) => setEditField('assignedEmployee', event.target.value)} placeholder="Employee email" />
                )}
              </label>
              <label className="field-label">Resolution notes<textarea rows="3" value={editing.data.resolutionNotes || ''} onChange={(event) => setEditField('resolutionNotes', event.target.value)} /></label>
              <label className="field-label">Employee response<textarea rows="3" value={editing.data.response || ''} onChange={(event) => setEditField('response', event.target.value)} placeholder="Add an update to the ticket history" /></label>
              {ticketHistory.length > 0 && <div className="ticket-history"><strong>Ticket history</strong>{ticketHistory.map((entry, index) => <p key={`${entry.createdAt}-${index}`}><span>{entry.status} · {entry.employeeEmail}</span><small>{entry.response}</small></p>)}</div>}
            </>}
            {editing.type === 'orders' && <>
              <label className="field-label">Order status<select value={editing.data.status} onChange={(event) => setEditField('status', event.target.value)}>{['NEW', 'PROCESSING', 'SHIPPED', 'COMPLETED', 'CANCELLED'].map((status) => <option key={status}>{status}</option>)}</select></label>
              <label className="field-label">Assigned employee
                {employee?.role === 'Admin' && employeeList.length > 0 ? (
                  <select value={editing.data.assignedEmployee || ''} onChange={(event) => setEditField('assignedEmployee', event.target.value)}>
                    <option value="">Unassigned</option>
                    {editing.data.assignedEmployee && !employeeList.some((member) => member.email === editing.data.assignedEmployee) && (
                      <option value={editing.data.assignedEmployee}>{editing.data.assignedEmployee} (inactive)</option>
                    )}
                    {employeeList.map((member) => (
                      <option key={member.email} value={member.email}>{member.name} ({member.email})</option>
                    ))}
                  </select>
                ) : (
                  <input value={editing.data.assignedEmployee || ''} onChange={(event) => setEditField('assignedEmployee', event.target.value)} placeholder="Employee email" />
                )}
              </label>
              <label className="field-label">Tracking ID<input value={editing.data.trackingId || ''} onChange={(event) => setEditField('trackingId', event.target.value)} /></label>
            </>}
            {editing.type === 'products' && <>
              <label className="field-label">Product name <span>*</span><input required value={editing.data.name || ''} onChange={(event) => setEditField('name', event.target.value)} /></label>
              <div className="field-grid">
                <label className="field-label">Brand <span>*</span><input required value={editing.data.brand || ''} onChange={(event) => setEditField('brand', event.target.value)} /></label>
                <label className="field-label">Model<input value={editing.data.model || ''} onChange={(event) => setEditField('model', event.target.value)} /></label>
                <label className="field-label">Item code / SKU<input value={editing.data.sku || ''} onChange={(event) => setEditField('sku', event.target.value)} /></label>
                <label className="field-label">Price <span>*</span><input type="number" min="0" step="0.01" required value={editing.data.price ?? ''} onChange={(event) => setEditField('price', event.target.value)} /></label>
                <label className="field-label">Default discount<input type="number" min="0" step="0.01" value={editing.data.defaultDiscount ?? 0} onChange={(event) => setEditField('defaultDiscount', event.target.value)} /></label>
                <label className="field-label">Tax percentage <span>*</span><input type="number" min="0" step="0.01" required value={editing.data.taxRate ?? ''} onChange={(event) => setEditField('taxRate', event.target.value)} /></label>
                <label className="field-label">Quantity on hand <span>*</span><input type="number" min="0" step="1" required value={editing.data.quantityOnHand ?? 0} onChange={(event) => setEditField('quantityOnHand', event.target.value)} /></label>
                <label className="field-label">Warranty period<input value={editing.data.warrantyPeriod || ''} onChange={(event) => setEditField('warrantyPeriod', event.target.value)} /></label>
              </div>
              <label className="field-label">Description<textarea rows="3" value={editing.data.description || ''} onChange={(event) => setEditField('description', event.target.value)} /></label>
              <label className="field-label">Availability<select value={editing.data.availabilityStatus || 'Available'} onChange={(event) => setEditField('availabilityStatus', event.target.value)}>{['Available', 'Unavailable', 'Discontinued'].map((status) => <option key={status}>{status}</option>)}</select></label>
            </>}
            {editing.type === 'services' && <>
              <label className="field-label">Service name<input required value={editing.data.name || ''} onChange={(event) => setEditField('name', event.target.value)} /></label>
              <label className="field-label">Category<input required value={editing.data.category || ''} onChange={(event) => setEditField('category', event.target.value)} /></label>
              <label className="field-label">Description<textarea rows="3" value={editing.data.description || ''} onChange={(event) => setEditField('description', event.target.value)} /></label>
              <label className="field-label">Price (optional)<input type="number" min="0" step="0.01" value={editing.data.price ?? ''} onChange={(event) => setEditField('price', event.target.value)} /></label>
              <label className="field-label">Status<select value={editing.data.status || 'Active'} onChange={(event) => setEditField('status', event.target.value)}><option>Active</option><option>Inactive</option></select></label>
            </>}
            {editError && <p className="form-error" role="alert">{editError}</p>}
            <div className="modal-actions"><button className="button button-secondary" type="button" onClick={() => setEditing(null)} disabled={submitting}>Cancel</button><button className="button button-primary" type="submit" disabled={submitting}>{submitting ? 'Saving…' : 'Save changes'}</button></div>
          </form>
        </div>
      )}
      {deleteTarget && (
        <div className="modal-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget && !submitting) setDeleteTarget(null) }}>
          <div className="edit-modal">
            <button className="modal-close" type="button" aria-label="Close" onClick={() => setDeleteTarget(null)} disabled={submitting}>×</button>
            <p className="eyebrow">DELETE PRODUCT</p>
            <h2>{deleteTarget.name}</h2>
            {Number(deleteTarget.activeOrderCount || 0) > 0 ? (
              <p className="form-error">This product is linked to {deleteTarget.activeOrderCount} active order(s). Cancel or complete those orders first, or mark the product as Discontinued.</p>
            ) : Number(deleteTarget.closedOrderCount || 0) > 0 ? (
              <p>This product is linked to {deleteTarget.closedOrderCount} completed/cancelled order(s). Use <strong>Force Delete</strong> to permanently remove it and its linked closed order items.</p>
            ) : (
              <p>This product is not linked to any orders. Click <strong>Normal Delete</strong> to remove it permanently.</p>
            )}
            {deleteError && <p className="form-error" role="alert">{deleteError}</p>}
            <div className="modal-actions">
              <button className="button button-secondary" type="button" onClick={() => setDeleteTarget(null)} disabled={submitting}>Cancel / Back</button>
              {Number(deleteTarget.activeOrderCount || 0) === 0 && Number(deleteTarget.closedOrderCount || 0) === 0 && (
                <button className="button button-primary" type="button" onClick={() => confirmDeleteProduct(false)} disabled={submitting}>{submitting ? 'Deleting…' : 'Normal Delete'}</button>
              )}
              {Number(deleteTarget.activeOrderCount || 0) === 0 && Number(deleteTarget.closedOrderCount || 0) > 0 && (
                <button className="button button-primary" type="button" onClick={() => confirmDeleteProduct(true)} disabled={submitting}>{submitting ? 'Deleting…' : 'Force Delete'}</button>
              )}
            </div>
          </div>
        </div>
      )}
      {resetTarget && (
        <div className="modal-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget && !submitting) setResetTarget(null) }}>
          <form className="edit-modal" onSubmit={submitAdminPasswordReset}>
            <button className="modal-close" type="button" aria-label="Close" onClick={() => setResetTarget(null)} disabled={submitting}>×</button>
            <p className="eyebrow">RESET PASSWORD</p>
            <h2>{resetTarget.name}</h2>
            <p>{resetTarget.email}</p>
            <label className="field-label">Set Password by Admin <span>*</span>
              <input type="text" required minLength="6" maxLength="256" value={adminPassword} onChange={(event) => setAdminPassword(event.target.value)} placeholder="Enter new password (min 6 characters)" />
            </label>
            {resetError && <p className="form-error" role="alert">{resetError}</p>}
            <div className="modal-actions">
              <button className="button button-secondary" type="button" onClick={() => setResetTarget(null)} disabled={submitting}>Cancel / Back</button>
              <button className="button button-primary" type="submit" disabled={submitting}>{submitting ? 'Saving…' : 'Save password'}</button>
            </div>
          </form>
        </div>
      )}
      <footer className="site-footer">
        <div className="footer-left">
          <div className="footer-brand">
            <img className="footer-logo" src={companyLogo} alt="" />
            <strong>S S Technologies</strong>
          </div>
          <span className="footer-copy">© {new Date().getFullYear()} S S Technologies</span>
        </div>
        <span className="footer-tagline">Smart Technology. Smarter Solutions.</span>
        <div className="footer-help">
          <strong>Need help?</strong>
          <div className="footer-help-cols">
            <div className="footer-help-col">
              <a href="tel:02240066213">022-40066213</a>
              <a href="tel:+917718953563">+91 7718953563</a>
            </div>
            <div className="footer-help-col">
              <a className="footer-email" href="mailto:info@s-stechnologies.com">info@s-stechnologies.com</a>
            </div>
          </div>
        </div>
      </footer>
    </div>
  )
}

export default App
