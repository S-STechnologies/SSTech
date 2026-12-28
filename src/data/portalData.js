export function calculateItemTotals(item) {
  const baseAmount = item.unitPrice * item.qty;
  const discountedBase = Math.max(0, baseAmount - item.discount);
  const taxAmount = Math.round((discountedBase * item.taxRate) / 100);
  const total = discountedBase + taxAmount;
  return { baseAmount, taxAmount, total };
}

export function calculateQuoteSummary(items = []) {
  const subtotal = items.reduce((sum, i) => sum + i.unitPrice * i.qty, 0);
  const totalDiscount = items.reduce(
    (sum, i) => sum + Number(i.discount || 0),
    0,
  );
  const totalTax = items.reduce(
    (sum, i) => sum + calculateItemTotals(i).taxAmount,
    0,
  );
  const grandTotal = items.reduce(
    (sum, i) => sum + calculateItemTotals(i).total,
    0,
  );
  return { subtotal, totalDiscount, totalTax, grandTotal };
}
