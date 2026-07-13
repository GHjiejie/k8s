export default function ProductFilters({ categories, filters, rangeError, onChange, onClear }) {
  const update = (field, value) => onChange({ ...filters, [field]: value })

  return (
    <aside className="filters" aria-label="商品筛选">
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
    </aside>
  )
}
