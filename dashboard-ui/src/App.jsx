import { useCallback, useEffect, useRef, useState } from 'react'
import { createCart, loadCart, loadProducts, setCartItem } from './api.js'
import { DEFAULT_FILTERS, applyProductFilters, formatCents, validatePriceRange } from './catalog.js'
import ProductFilters from './components/ProductFilters.jsx'
import ProductGrid from './components/ProductGrid.jsx'

const CART_STORAGE_KEY = 'fruit-store-cart-id'

export default function App() {
  const [products, setProducts] = useState([])
  const [filters, setFilters] = useState({ ...DEFAULT_FILTERS })
  const [cartId, setCartId] = useState('')
  const [cart, setCart] = useState(null)
  const [loadStatus, setLoadStatus] = useState('loading')
  const [retryCounter, setRetryCounter] = useState(0)
  const [message, setMessage] = useState('')
  const [pendingProduct, setPendingProduct] = useState('')
  const initializationRef = useRef(null)

  const retry = useCallback(() => {
    setMessage('')
    setLoadStatus('loading')
    setRetryCounter((value) => value + 1)
  }, [])

  useEffect(() => {
    const initialization = {
      active: true,
      controller: new AbortController(),
    }
    initializationRef.current = initialization

    const isCurrent = () => initialization.active && initializationRef.current === initialization
    const ensureCurrent = () => {
      if (!isCurrent()) throw new DOMException('Initialization was superseded', 'AbortError')
    }

    const createAndSaveCart = async () => {
      const created = await createCart()
      ensureCurrent()
      localStorage.setItem(CART_STORAGE_KEY, created.cartId)
      return created
    }

    const recoverMissingCart = async (error) => {
      ensureCurrent()
      if (error.code !== 'CART_NOT_FOUND') throw error
      localStorage.removeItem(CART_STORAGE_KEY)
      const created = await createAndSaveCart()
      ensureCurrent()
      setMessage('之前的购物车已过期，请重新选择商品')
      return created
    }

    const initialize = async () => {
      try {
        ensureCurrent()
        const saved = localStorage.getItem(CART_STORAGE_KEY)
        const [catalog, activeCart] = await Promise.all([
          loadProducts(initialization.controller.signal),
          saved ? loadCart(saved).catch(recoverMissingCart) : createAndSaveCart(),
        ])
        ensureCurrent()
        setProducts(catalog)
        setCartId(activeCart.cartId)
        setCart(activeCart)
        setLoadStatus('success')
      } catch (error) {
        if (!isCurrent() || error.name === 'AbortError') return
        setMessage(error.message)
        setLoadStatus('error')
      }
    }

    Promise.resolve().then(() => {
      if (isCurrent()) initialize()
    })
    return () => {
      initialization.active = false
      initialization.controller.abort()
    }
  }, [retryCounter])

  const clearFilters = useCallback(() => setFilters({ ...DEFAULT_FILTERS }), [])

  const addProduct = async (product) => {
    if (!cartId || !cart || pendingProduct) return
    const existing = cart.items.find((item) => item.productId === product.id)
    setPendingProduct(product.id)
    setMessage('')
    try {
      const updated = await setCartItem(cartId, product.id, (existing?.quantity || 0) + 1)
      setCart(updated)
    } catch (error) {
      setMessage(error.message)
    } finally {
      setPendingProduct('')
    }
  }

  const categories = products.reduce((result, product) => {
    if (!result.some((category) => category.id === product.categoryId)) {
      result.push({ id: product.categoryId, name: product.categoryName })
    }
    return result
  }, [])
  const visibleProducts = applyProductFilters(products, filters)
  const rangeError = validatePriceRange(filters.minPrice, filters.maxPrice)
  const itemCount = cart?.items.reduce((total, item) => total + item.quantity, 0) || 0

  return (
    <>
      <header>
        <h1>鲜果小铺</h1>
      </header>

      {loadStatus === 'loading' && <p>正在准备今日鲜果…</p>}

      {loadStatus === 'error' && (
        <div role="alert">
          <p>{message}</p>
          <button type="button" onClick={retry}>重新加载</button>
        </div>
      )}

      {loadStatus === 'success' && (
        <main className="store-layout">
          <ProductFilters
            categories={categories}
            filters={filters}
            rangeError={rangeError}
            onChange={setFilters}
            onClear={clearFilters}
          />

          <section aria-labelledby="catalog-heading">
            <h2 id="catalog-heading">今日鲜果</h2>
            {message && <p role="status">{message}</p>}
            <ProductGrid
              products={visibleProducts}
              pending={Boolean(pendingProduct)}
              pendingProductId={pendingProduct}
              onAdd={addProduct}
              onClear={clearFilters}
            />
          </section>

          <aside className="cart-panel" aria-label="购物车摘要">
            <h2>购物车</h2>
            <p>共 {itemCount} 份</p>
            <p>{formatCents(cart?.totalCents || 0)}</p>
          </aside>
        </main>
      )}
    </>
  )
}
