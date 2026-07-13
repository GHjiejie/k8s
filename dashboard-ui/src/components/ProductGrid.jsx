import { formatCents } from '../catalog.js'

export default function ProductGrid({ products, pending, pendingProductId, onAdd, onClear }) {
  if (products.length === 0) {
    return (
      <div role="status">
        <h3>没有找到合适的水果</h3>
        <button type="button" onClick={onClear}>清空筛选</button>
      </div>
    )
  }

  return (
    <div className="product-grid" aria-label="水果商品列表">
      {products.map((product) => {
        const soldOut = product.stock === 0
        const productPending = pendingProductId === product.id
        return (
          <article key={product.id}>
            <span aria-hidden="true">{product.illustration}</span>
            <p>{product.categoryName}</p>
            <h3>{product.name}</h3>
            <p>{product.package}</p>
            <p>{formatCents(product.priceCents)}</p>
            <span>{soldOut ? '已售罄' : `仅剩 ${product.stock} 份`}</span>
            <button
              type="button"
              disabled={soldOut || pending}
              aria-label={soldOut ? `${product.name}已售罄` : `加入购物车：${product.name}`}
              onClick={() => onAdd(product)}
            >
              {soldOut ? '已售罄' : productPending ? '添加中…' : '加入果篮'}
            </button>
          </article>
        )
      })}
    </div>
  )
}
