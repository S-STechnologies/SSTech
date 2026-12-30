export function calculateItemTotals(item) {
  const unitPrice = Number(item.unitPrice || 0)
  const qty = Number(item.qty || 0)
  const discount = Number(item.discount || 0)
  const taxRate = Number(item.taxRate || 0)
  const baseAmount = unitPrice * qty
  const taxableAmount = Math.max(0, baseAmount - discount)
  const taxAmount = Math.round((taxableAmount * taxRate) / 100)
  const total = taxableAmount + taxAmount
  return { baseAmount, taxableAmount, taxAmount, total }
}

export function calculateQuoteSummary(items = []) {
  const subtotal = items.reduce(
    (sum, i) => sum + Number(i.unitPrice || 0) * Number(i.qty || 0),
    0,
  )
  const totalDiscount = items.reduce(
    (sum, i) => sum + Number(i.discount || 0),
    0,
  )
  const totalTaxable = items.reduce(
    (sum, i) => sum + calculateItemTotals(i).taxableAmount,
    0,
  )
  const totalTax = items.reduce(
    (sum, i) => sum + calculateItemTotals(i).taxAmount,
    0,
  )
  const grandTotal = items.reduce(
    (sum, i) => sum + calculateItemTotals(i).total,
    0,
  )
  return { subtotal, totalDiscount, totalTaxable, totalTax, grandTotal }
}
