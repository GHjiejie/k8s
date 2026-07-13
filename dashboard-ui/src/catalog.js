export const DEFAULT_FILTERS = Object.freeze({
  keyword: '',
  category: 'all',
  minPrice: '',
  maxPrice: '',
  inStockOnly: false,
  sort: 'default',
})

const cents = (value) => {
  if (value === null || value === undefined || String(value).trim() === '') return null
  const parsed = Number(value)
  return Number.isFinite(parsed) && parsed >= 0 ? Math.round(parsed * 100) : null
}

export function validatePriceRange(minPrice, maxPrice) {
  const min = cents(minPrice)
  const max = cents(maxPrice)
  return min !== null && max !== null && min > max ? '最低价格不能高于最高价格' : ''
}

export function applyProductFilters(products, filters) {
  const keyword = filters.keyword.trim().toLocaleLowerCase('zh-CN')
  const min = cents(filters.minPrice)
  const max = cents(filters.maxPrice)
  const invalid = validatePriceRange(filters.minPrice, filters.maxPrice)
  const result = products.filter((product) => {
    const text = `${product.name} ${product.categoryName}`.toLocaleLowerCase('zh-CN')
    return (!keyword || text.includes(keyword))
      && (filters.category === 'all' || product.categoryId === filters.category)
      && (invalid || min === null || product.priceCents >= min)
      && (invalid || max === null || product.priceCents <= max)
      && (!filters.inStockOnly || product.stock > 0)
  })

  if (filters.sort === 'price-asc') return result.sort((a, b) => a.priceCents - b.priceCents)
  if (filters.sort === 'price-desc') return result.sort((a, b) => b.priceCents - a.priceCents)
  return result
}

export const formatCents = (value) => `¥${(value / 100).toFixed(2)}`
