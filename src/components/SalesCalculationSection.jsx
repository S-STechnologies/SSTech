import { useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'

const emptyForm = {
  productRef: '',
  purchaseAmount: '',
  sellingAmount: '',
  commissionType: 'fixed',
  commissionValue: '',
  courierCharges: '',
}

const formatInr = (value) =>
  new Intl.NumberFormat('en-IN', {
    style: 'currency',
    currency: 'INR',
    minimumFractionDigits: 0,
    maximumFractionDigits: 2,
  }).format(Number.isFinite(Number(value)) ? Number(value) : 0)

const formatPercent = (value) =>
  `${(Number.isFinite(Number(value)) ? Number(value) : 0).toFixed(2)}%`

const formatCommission = (item) => {
  const val = Number(item.commissionValue || 0)
  if (val <= 0) return '—'
  return item.commissionType === 'percent' ? `${val}%` : formatInr(val)
}

const formatDate = (value) => {
  if (!value) return '—'
  const normalized =
    String(value).includes(' ') && !String(value).includes('T')
      ? `${String(value).replace(' ', 'T')}Z`
      : String(value)
  const parsed = new Date(normalized)
  return Number.isNaN(parsed.getTime()) ? String(value) : parsed.toLocaleDateString('en-IN')
}

export default function SalesCalculationSection({ api }) {
  const [form, setForm] = useState(emptyForm)
  const [editingId, setEditingId] = useState(null)
  const [items, setItems] = useState([])
  const [loading, setLoading] = useState(true)
  const [search, setSearch] = useState('')
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')
  const [saving, setSaving] = useState(false)
  const [viewItem, setViewItem] = useState(null)
  const [deleteTarget, setDeleteTarget] = useState(null)
  const [deleting, setDeleting] = useState(false)
  const [deleteError, setDeleteError] = useState('')

  const savingRef = useRef(false)
  const deletingRef = useRef(false)
  const formRef = useRef(null)

  useEffect(() => {
    let cancelled = false
    const timer = window.setTimeout(() => {
      api(`/management/sales-calculations?q=${encodeURIComponent(search)}`)
        .then((rows) => {
          if (!cancelled) {
            setItems(rows)
            setError('')
          }
        })
        .catch((err) => {
          if (!cancelled) setError(err.message)
        })
        .finally(() => {
          if (!cancelled) setLoading(false)
        })
    }, search ? 200 : 0)
    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [api, search])

  const liveTotals = useMemo(() => {
    const purchase = Number(form.purchaseAmount || 0)
    const selling = Number(form.sellingAmount || 0)
    const courier = Number(form.courierCharges || 0)
    const hasCore =
      form.purchaseAmount !== '' &&
      form.sellingAmount !== '' &&
      Number.isFinite(purchase) &&
      Number.isFinite(selling) &&
      Number.isFinite(courier)

    if (!hasCore) return { ready: false, totalProfit: 0, profitMargin: 0 }

    const totalProfit = Number((selling - purchase - courier).toFixed(2))
    const profitMargin =
      selling > 0 ? Number(((totalProfit / selling) * 100).toFixed(2)) : 0
    return { ready: true, totalProfit, profitMargin }
  }, [form.purchaseAmount, form.sellingAmount, form.courierCharges])

  function setField(field, value) {
    setForm((current) => ({ ...current, [field]: value }))
  }

  function resetForm() {
    setForm(emptyForm)
    setEditingId(null)
  }

  async function handleSubmit(event) {
    event.preventDefault()
    if (savingRef.current) return
    setError('')
    setMessage('')

    const productRef = form.productRef.trim()
    const purchaseAmount = Number(form.purchaseAmount)
    const sellingAmount = Number(form.sellingAmount)
    const commissionValue =
      form.commissionValue === '' ? 0 : Number(form.commissionValue)
    const courierCharges =
      form.courierCharges === '' ? 0 : Number(form.courierCharges)

    if (!productRef) {
      setError('Product Name / ID / Model is required.')
      return
    }
    if (!Number.isFinite(purchaseAmount) || purchaseAmount < 0) {
      setError('Enter a valid non-negative Purchase Amount.')
      return
    }
    if (!Number.isFinite(sellingAmount) || sellingAmount < 0) {
      setError('Enter a valid non-negative Selling Amount.')
      return
    }
    if (!Number.isFinite(commissionValue) || commissionValue < 0) {
      setError('Enter a valid non-negative Commission.')
      return
    }
    if (form.commissionType === 'percent' && commissionValue > 100) {
      setError('Commission percentage must be between 0 and 100.')
      return
    }
    if (!Number.isFinite(courierCharges) || courierCharges < 0) {
      setError('Enter a valid non-negative Courier Charges amount.')
      return
    }

    savingRef.current = true
    setSaving(true)
    try {
      const payload = {
        productRef,
        purchaseAmount,
        sellingAmount,
        commissionType: form.commissionType,
        commissionValue,
        courierCharges,
      }
      if (editingId) {
        const updated = await api(
          `/management/sales-calculations/${encodeURIComponent(editingId)}`,
          { method: 'PUT', body: JSON.stringify(payload) },
        )
        setItems((current) =>
          current.map((row) => (row.id === editingId ? updated : row)),
        )
        setMessage('Sales calculation updated.')
      } else {
        const created = await api('/management/sales-calculations', {
          method: 'POST',
          body: JSON.stringify(payload),
        })
        const query = search.trim().toLowerCase()
        const matchesSearch =
          !query ||
          [created.id, created.productRef, created.createdByEmployee].some((value) =>
            String(value ?? '').toLowerCase().includes(query),
          )
        if (matchesSearch) {
          setItems((current) => [created, ...current])
        }
        setMessage('Sales calculation saved.')
      }
      resetForm()
    } catch (err) {
      setError(err.message)
    } finally {
      savingRef.current = false
      setSaving(false)
    }
  }

  function startEdit(item) {
    setError('')
    setMessage('')
    setEditingId(item.id)
    setForm({
      productRef: item.productRef || '',
      purchaseAmount: String(item.purchaseAmount ?? ''),
      sellingAmount: String(item.sellingAmount ?? ''),
      commissionType: item.commissionType === 'percent' ? 'percent' : 'fixed',
      commissionValue:
        Number(item.commissionValue || 0) > 0 ? String(item.commissionValue) : '',
      courierCharges:
        Number(item.courierCharges || 0) > 0 ? String(item.courierCharges) : '',
    })
    formRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' })
  }

  useEffect(() => {
    const onKeyDown = (event) => {
      if (event.key !== 'Escape') return
      if (deletingRef.current) return
      if (deleteTarget) setDeleteTarget(null)
      else if (viewItem) setViewItem(null)
    }
    if (!viewItem && !deleteTarget) return undefined
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [viewItem, deleteTarget])

  function openDeleteConfirm(item) {
    setDeleteError('')
    setDeleteTarget(item)
  }

  async function confirmDelete() {
    if (!deleteTarget || deletingRef.current) return
    deletingRef.current = true
    setDeleting(true)
    setDeleteError('')
    setError('')
    setMessage('')
    try {
      await api(
        `/management/sales-calculations/${encodeURIComponent(deleteTarget.id)}`,
        { method: 'DELETE' },
      )
      const deletedId = deleteTarget.id
      setItems((current) => current.filter((row) => row.id !== deletedId))
      if (editingId === deletedId) resetForm()
      if (viewItem?.id === deletedId) setViewItem(null)
      setDeleteTarget(null)
      setMessage('Sales calculation deleted.')
    } catch (err) {
      setDeleteError(err.message)
    } finally {
      deletingRef.current = false
      setDeleting(false)
    }
  }

  return (
    <section className="employee-page" ref={formRef}>
      <div className="employee-heading">
        <div>
          <p className="eyebrow">S S Technologies · SALES</p>
          <h1>Sales Calculation</h1>
          <p>Calculate product profit &amp; margin and maintain saved sales records.</p>
        </div>
        <span className="date-chip">{items.length} saved</span>
      </div>

      <form className="panel order-form" onSubmit={handleSubmit} style={{ marginBottom: '24px' }}>
        <div className="step-heading">
          <span className="step-number">{editingId ? 'ED' : '01'}</span>
          <div>
            <h2>{editingId ? 'Edit Sales Calculation' : 'New Sales Calculation'}</h2>
            <p>
              Total Profit = Selling Amount − Purchase Amount − Courier Charges.
              Commission is saved for reference only.
            </p>
          </div>
        </div>

        <div className="field-grid">
          <label className="field-label field-wide">
            Product Name / ID / Model <span>*</span>
            <input
              type="text"
              required
              maxLength="200"
              value={form.productRef}
              onChange={(event) => setField('productRef', event.target.value)}
              placeholder="e.g. HP EliteDesk 800 G9 / SKU-123"
            />
          </label>
          <label className="field-label">
            Purchase Amount (₹) <span>*</span>
            <input
              type="number"
              min="0"
              step="0.01"
              required
              value={form.purchaseAmount}
              onChange={(event) => setField('purchaseAmount', event.target.value)}
              placeholder="0.00"
            />
          </label>
          <label className="field-label">
            Selling Amount (₹) <span>*</span>
            <input
              type="number"
              min="0"
              step="0.01"
              required
              value={form.sellingAmount}
              onChange={(event) => setField('sellingAmount', event.target.value)}
              placeholder="0.00"
            />
          </label>
          <label className="field-label">
            <div className="field-label-head">
              Commission Type <small className="optional-label">(optional)</small>
            </div>
            <select
              value={form.commissionType}
              onChange={(event) => setField('commissionType', event.target.value)}
            >
              <option value="fixed">Fixed amount (₹)</option>
              <option value="percent">Percentage (%)</option>
            </select>
          </label>
          <label className="field-label">
            <div className="field-label-head">
              Commission ({form.commissionType === 'percent' ? '%' : '₹'}) <small className="optional-label">(optional)</small>
            </div>
            <input
              type="number"
              min="0"
              max={form.commissionType === 'percent' ? '100' : undefined}
              step="0.01"
              value={form.commissionValue}
              onChange={(event) => setField('commissionValue', event.target.value)}
              placeholder={form.commissionType === 'percent' ? 'e.g. 5' : '0.00'}
            />
          </label>
          <label className="field-label">
            <div className="field-label-head">
              Courier Charges (₹) <small className="optional-label">(optional)</small>
            </div>
            <input
              type="number"
              min="0"
              step="0.01"
              value={form.courierCharges}
              onChange={(event) => setField('courierCharges', event.target.value)}
              placeholder="0.00"
            />
          </label>
        </div>

        <div className="metric-grid" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', marginTop: '6px', marginBottom: '18px' }}>
          <div className="metric-card" style={{ minHeight: 'auto', cursor: 'default' }}>
            <span>Total Profit (₹)</span>
            <strong style={{ color: liveTotals.ready && liveTotals.totalProfit < 0 ? '#a94f50' : 'var(--ink)' }}>
              {liveTotals.ready ? formatInr(liveTotals.totalProfit) : '—'}
            </strong>
            <small>Selling − Purchase − Courier</small>
          </div>
          <div className="metric-card" style={{ minHeight: 'auto', cursor: 'default' }}>
            <span>Profit Margin (%)</span>
            <strong style={{ color: liveTotals.ready && liveTotals.profitMargin < 0 ? '#a94f50' : 'var(--ink)' }}>
              {liveTotals.ready ? formatPercent(liveTotals.profitMargin) : '—'}
            </strong>
            <small>(Total Profit ÷ Selling) × 100</small>
          </div>
        </div>

        {error && <p className="form-error" role="alert">{error}</p>}
        {message && <p className="import-message" role="status">{message}</p>}

        <div className="submit-row">
          <span>
            {editingId ? `Editing record ${editingId}` : 'Stored securely in the portal database'}
          </span>
          <div className="button-row">
            {editingId && (
              <button
                className="button button-secondary"
                type="button"
                onClick={resetForm}
                disabled={saving}
              >
                Cancel
              </button>
            )}
            <button className="button button-primary" type="submit" disabled={saving}>
              {saving
                ? 'Saving…'
                : editingId
                  ? 'Update Calculation'
                  : 'Save Calculation'}
            </button>
          </div>
        </div>
      </form>

      <section className="panel queue-panel">
        <div className="queue-header">
          <div>
            <p className="eyebrow">SAVED RECORDS</p>
            <h2>Sales Calculations</h2>
          </div>
          <label className="queue-search">
            <span className="sr-only">Search sales calculations</span>
            <input
              type="search"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder="Search by product, ID, model…"
            />
          </label>
        </div>

        <div className="table-wrap">
          {loading ? (
            <p className="empty-table">Loading sales calculations…</p>
          ) : items.length === 0 ? (
            <p className="empty-table">No sales calculations found.</p>
          ) : (
            <table>
              <thead>
                <tr>
                  <th>Product Name / ID / Model</th>
                  <th>Purchase (₹)</th>
                  <th>Selling (₹)</th>
                  <th>Commission</th>
                  <th>Courier (₹)</th>
                  <th>Total Profit (₹)</th>
                  <th>Profit Margin (%)</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody>
                {items.map((item) => (
                  <tr key={item.id}>
                    <td className="sales-ref-cell">
                      <strong>{item.productRef}</strong>
                      <small>{item.id} · {formatDate(item.createdAt)}</small>
                    </td>
                    <td>{formatInr(item.purchaseAmount)}</td>
                    <td>{formatInr(item.sellingAmount)}</td>
                    <td>{formatCommission(item)}</td>
                    <td>{formatInr(item.courierCharges)}</td>
                    <td>
                      <strong style={{ color: Number(item.totalProfit) < 0 ? '#a94f50' : '#2f7a4b' }}>
                        {formatInr(item.totalProfit)}
                      </strong>
                    </td>
                    <td>
                      <span className={`status-pill ${Number(item.profitMargin) < 0 ? 'status-cancelled' : 'status-completed'}`}>
                        {formatPercent(item.profitMargin)}
                      </span>
                    </td>
                    <td>
                      <button
                        className="table-action"
                        type="button"
                        onClick={() => setViewItem(item)}
                      >
                        View
                      </button>
                      <button
                        className="table-action"
                        type="button"
                        onClick={() => startEdit(item)}
                      >
                        Edit
                      </button>
                      <button
                        className="table-action"
                        type="button"
                        onClick={() => openDeleteConfirm(item)}
                      >
                        Delete
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </section>

      {viewItem && createPortal(
        <div
          className="modal-backdrop"
          role="presentation"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) setViewItem(null)
          }}
        >
          <div className="edit-modal">
            <button
              className="modal-close"
              type="button"
              aria-label="Close"
              onClick={() => setViewItem(null)}
            >
              ×
            </button>
            <p className="eyebrow">SALES CALCULATION DETAILS</p>
            <h2>{viewItem.productRef}</h2>
            <div className="detail-list">
              <div><span>Record ID</span><strong>{viewItem.id}</strong></div>
              <div><span>Saved On</span><strong>{formatDate(viewItem.createdAt)}</strong></div>
              <div><span>Purchase Amount (₹)</span><strong>{formatInr(viewItem.purchaseAmount)}</strong></div>
              <div><span>Selling Amount (₹)</span><strong>{formatInr(viewItem.sellingAmount)}</strong></div>
              <div><span>Commission</span><strong>{formatCommission(viewItem)}</strong></div>
              <div><span>Courier Charges (₹)</span><strong>{formatInr(viewItem.courierCharges)}</strong></div>
              <div><span>Total Profit (₹)</span><strong>{formatInr(viewItem.totalProfit)}</strong></div>
              <div><span>Profit Margin (%)</span><strong>{formatPercent(viewItem.profitMargin)}</strong></div>
              {viewItem.createdByEmployee && (
                <div><span>Created By</span><strong>{viewItem.createdByEmployee}</strong></div>
              )}
            </div>
            <div className="modal-actions">
              <button
                className="button button-secondary"
                type="button"
                onClick={() => {
                  const target = viewItem
                  setViewItem(null)
                  startEdit(target)
                }}
              >
                Edit
              </button>
              <button
                className="button button-primary"
                type="button"
                onClick={() => setViewItem(null)}
              >
                Close
              </button>
            </div>
          </div>
        </div>,
        document.body,
      )}

      {deleteTarget && createPortal(
        <div
          className="modal-backdrop"
          role="presentation"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget && !deleting) setDeleteTarget(null)
          }}
        >
          <div className="edit-modal">
            <button
              className="modal-close"
              type="button"
              aria-label="Close"
              onClick={() => setDeleteTarget(null)}
              disabled={deleting}
            >
              ×
            </button>
            <p className="eyebrow">DELETE PRODUCT</p>
            <h2>{deleteTarget.productRef}</h2>
            <p>Are you sure you want to delete this product?</p>
            {deleteError && <p className="form-error" role="alert">{deleteError}</p>}
            <div className="modal-actions">
              <button
                className="button button-secondary"
                type="button"
                onClick={() => setDeleteTarget(null)}
                disabled={deleting}
              >
                Cancel
              </button>
              <button
                className="button button-primary"
                type="button"
                onClick={confirmDelete}
                disabled={deleting}
              >
                {deleting ? 'Deleting…' : 'Delete'}
              </button>
            </div>
          </div>
        </div>,
        document.body,
      )}
    </section>
  )
}
