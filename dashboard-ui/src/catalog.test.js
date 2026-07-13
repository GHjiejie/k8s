import { describe, expect, it } from 'vitest'
import { DEFAULT_FILTERS, applyProductFilters, formatCents, validatePriceRange } from './catalog.js'

const products = [
  {
    id: 'mango',
    name: '芒果',
    categoryId: 'tropical',
    categoryName: '热带水果',
    priceCents: 2990,
    stock: 8,
  },
  {
    id: 'banana',
    name: '香蕉',
    categoryId: 'tropical',
    categoryName: '热带水果',
    priceCents: 1290,
    stock: 0,
  },
  {
    id: 'coconut',
    name: '椰子',
    categoryId: 'tropical',
    categoryName: '热带水果',
    priceCents: 1290,
    stock: 5,
  },
  {
    id: 'apple-fuji',
    name: '红富士',
    categoryId: 'temperate',
    categoryName: '温带水果',
    priceCents: 1990,
    stock: 4,
  },
]

describe('catalog utilities', () => {
  it('filters by normalized keyword, category, inclusive price range, and stock', () => {
    const result = applyProductFilters(products, {
      ...DEFAULT_FILTERS,
      keyword: ' 热带 ',
      category: 'tropical',
      minPrice: '12.90',
      maxPrice: '29.90',
      inStockOnly: true,
    })

    expect(result.map(({ id }) => id)).toEqual(['mango', 'coconut'])
  })

  it('sorts equal prices stably in ascending order', () => {
    const result = applyProductFilters(products, {
      ...DEFAULT_FILTERS,
      sort: 'price-asc',
    })

    expect(result.map(({ id }) => id)).toEqual(['banana', 'coconut', 'apple-fuji', 'mango'])
  })

  it('sorts equal prices stably in descending order', () => {
    const result = applyProductFilters(products, {
      ...DEFAULT_FILTERS,
      sort: 'price-desc',
    })

    expect(result.map(({ id }) => id)).toEqual(['mango', 'apple-fuji', 'banana', 'coconut'])
  })

  it('treats blank and invalid price bounds as unset', () => {
    const result = applyProductFilters(products, {
      ...DEFAULT_FILTERS,
      minPrice: 'not-a-price',
      maxPrice: '   ',
    })

    expect(result.map(({ id }) => id)).toEqual(['mango', 'banana', 'coconut', 'apple-fuji'])
  })

  it('does not mutate the input product order while sorting', () => {
    const originalOrder = products.map(({ id }) => id)

    applyProductFilters(products, { ...DEFAULT_FILTERS, sort: 'price-asc' })

    expect(products.map(({ id }) => id)).toEqual(originalOrder)
  })

  it('rejects a minimum price greater than the maximum price', () => {
    expect(validatePriceRange('30', '20')).toBe('最低价格不能高于最高价格')
  })

  it('formats integer cents as yuan with two decimals', () => {
    expect(formatCents(2990)).toBe('¥29.90')
  })
})
