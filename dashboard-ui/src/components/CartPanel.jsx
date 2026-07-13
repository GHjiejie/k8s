import { formatCents } from '../catalog.js'

export default function CartPanel({ panelRef, cart, pendingProductId, mobileOpen, onReplace, onCheckout }) {
  const items = cart?.items || []
  const itemCount = items.reduce((total, item) => total + item.quantity, 0)

  return (
    <aside
      ref={panelRef}
      id="shopping-cart"
      className={`cart-panel${mobileOpen ? ' is-open' : ''}`}
      aria-label="购物车"
      tabIndex={-1}
    >
      <h2>购物车</h2>

      {items.length === 0 ? (
        <p>果篮还是空的</p>
      ) : (
        <ul className="cart-lines">
          {items.map((item) => {
            const pending = pendingProductId === item.productId
            return (
              <li key={item.productId}>
                <span aria-hidden="true">{item.illustration}</span>
                <h3>{item.name}</h3>
                <p>{item.package}</p>
                <p>单价 {formatCents(item.unitPriceCents)}</p>
                <p>小计 {formatCents(item.lineTotalCents)}</p>
                <div className="quantity-stepper">
                  <button
                    type="button"
                    aria-label={`减少${item.name}数量`}
                    disabled={pending}
                    onClick={() => onReplace(item, item.quantity - 1)}
                  >
                    −
                  </button>
                  <output aria-label={`${item.name}数量`}>{item.quantity}</output>
                  <button
                    type="button"
                    aria-label={`增加${item.name}数量`}
                    disabled={pending || item.quantity >= item.availableStock}
                    onClick={() => onReplace(item, item.quantity + 1)}
                  >
                    +
                  </button>
                </div>
                <button
                  type="button"
                  aria-label={`删除${item.name}`}
                  disabled={pending}
                  onClick={() => onReplace(item, 0)}
                >
                  删除
                </button>
              </li>
            )
          })}
        </ul>
      )}

      <div className="cart-summary">
        <p>共 {itemCount} 份</p>
        <p>{formatCents(cart?.totalCents || 0)}</p>
        <button type="button" disabled={items.length === 0 || Boolean(pendingProductId)} onClick={onCheckout}>去结算</button>
      </div>
    </aside>
  )
}
