import { useEffect, useState } from 'react'

const MOBILE_FILTER_QUERY = '(max-width: 900px)'
const FILTER_FORM_ID = 'product-filter-form'

function mobileFiltersApply() {
  return typeof window.matchMedia === 'function' && window.matchMedia(MOBILE_FILTER_QUERY).matches
}

export default function ProductFilters({ categories, filters, rangeError, onChange, onClear }) {
  const [isMobile, setIsMobile] = useState(mobileFiltersApply)
  const [expanded, setExpanded] = useState(false)
  const update = (field, value) => onChange({ ...filters, [field]: value })

  useEffect(() => {
    if (typeof window.matchMedia !== 'function') return undefined
    const media = window.matchMedia(MOBILE_FILTER_QUERY)
    const updateViewport = (event) => {
      setIsMobile(event.matches)
      if (event.matches) setExpanded(false)
    }
    setIsMobile(media.matches)
    media.addEventListener('change', updateViewport)
    return () => media.removeEventListener('change', updateViewport)
  }, [])

  const formVisible = !isMobile || expanded

  return (
    <aside className="filters" aria-label="商品筛选">
      {isMobile && (
        <button
          type="button"
          className="filter-disclosure"
          aria-expanded={expanded}
          aria-controls={FILTER_FORM_ID}
          aria-label={`${expanded ? '收起' : '展开'}商品筛选`}
          onClick={() => setExpanded((open) => !open)}
        >
          <span>商品筛选</span>
          <span aria-hidden="true">{expanded ? '收起 −' : '展开 +'}</span>
        </button>
      )}

      <form
        id={FILTER_FORM_ID}
        className="filter-form"
        hidden={!formVisible}
        onSubmit={(event) => event.preventDefault()}
      >
        <label>
          搜索水果
          <input
            type="search"
            value={filters.keyword}
            onChange={(event) => update('keyword', event.target.value)}
          />
        </label>

        <label>
          水果分类
          <select value={filters.category} onChange={(event) => update('category', event.target.value)}>
            <option value="all">全部</option>
            {categories.map((category) => (
              <option key={category.id} value={category.id}>{category.name}</option>
            ))}
          </select>
        </label>

        <fieldset>
          <legend>每份价格</legend>
          <input
            aria-label="最低价"
            type="number"
            min="0"
            step="0.01"
            value={filters.minPrice}
            onChange={(event) => update('minPrice', event.target.value)}
          />
          <input
            aria-label="最高价"
            type="number"
            min="0"
            step="0.01"
            value={filters.maxPrice}
            onChange={(event) => update('maxPrice', event.target.value)}
          />
          {rangeError && <p role="alert">{rangeError}</p>}
        </fieldset>

        <label>
          <input
            type="checkbox"
            checked={filters.inStockOnly}
            onChange={(event) => update('inStockOnly', event.target.checked)}
          />
          仅看有货
        </label>

        <label>
          价格排序
          <select value={filters.sort} onChange={(event) => update('sort', event.target.value)}>
            <option value="default">推荐顺序</option>
            <option value="price-asc">价格从低到高</option>
            <option value="price-desc">价格从高到低</option>
          </select>
        </label>

        <button type="button" onClick={onClear}>清空筛选</button>
      </form>
    </aside>
  )
}
