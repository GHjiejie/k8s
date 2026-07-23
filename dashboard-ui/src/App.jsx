import { useCallback, useEffect, useRef, useState } from 'react'
import { checkoutCart, createCart, loadCart, loadProducts, setCartItem } from './api.js'
import { DEFAULT_FILTERS, applyProductFilters, validatePriceRange } from './catalog.js'
import CartPanel from './components/CartPanel.jsx'
import AccountPanel from './components/AccountPanel.jsx'
import CheckoutDialog from './components/CheckoutDialog.jsx'
import OrderSuccessDialog from './components/OrderSuccessDialog.jsx'
import ProductFilters from './components/ProductFilters.jsx'
import ProductGrid from './components/ProductGrid.jsx'

const CART_STORAGE_KEY = 'fruit-store-cart-id'
const RECOVERY_MESSAGE = '之前的购物车已过期，请重新选择商品'

export default function App() {
  const [products, setProducts] = useState([])
  const [filters, setFilters] = useState({ ...DEFAULT_FILTERS })
  const [cartId, setCartId] = useState('')
  const [cart, setCart] = useState(null)
  const [loadStatus, setLoadStatus] = useState('loading')
  const [retryCounter, setRetryCounter] = useState(0)
  const [message, setMessage] = useState('')
  const [pendingProduct, setPendingProduct] = useState('')
  const [checkoutOpen, setCheckoutOpen] = useState(false)
  const [checkoutPending, setCheckoutPending] = useState(false)
  const [order, setOrder] = useState(null)
  const [mobileCartOpen, setMobileCartOpen] = useState(false)
  const initializationRef = useRef(null)
  const mountedRef = useRef(true)
  const pendingProductRef = useRef('')
  const checkoutPendingRef = useRef(false)
  const mainRef = useRef(null)
  const retryButtonRef = useRef(null)
  const mobileCartPanelRef = useRef(null)
  const mobileCartLauncherRef = useRef(null)
  const checkoutRestoreFocusRef = useRef(null)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  useEffect(() => {
    if (!mobileCartOpen) return undefined
    const frame = requestAnimationFrame(() => mobileCartPanelRef.current?.focus())
    return () => cancelAnimationFrame(frame)
  }, [mobileCartOpen])

  const retry = useCallback(() => {
    setMessage('')
    setLoadStatus('loading')
    setRetryCounter((value) => value + 1)
  }, [])

  const createAndSaveCart = useCallback(async (isCurrent = () => mountedRef.current) => {
    const created = await createCart()
    if (isCurrent()) localStorage.setItem(CART_STORAGE_KEY, created.cartId)
    return created
  }, [])

  const recoverMissingCart = useCallback(async (error, isCurrent = () => mountedRef.current) => {
    if (error.code !== 'CART_NOT_FOUND') throw error
    if (!isCurrent()) throw new DOMException('Cart recovery was superseded', 'AbortError')
    localStorage.removeItem(CART_STORAGE_KEY)
    setCartId('')
    setCart(null)
    let created
    try {
      created = await createAndSaveCart(isCurrent)
    } catch (recoveryError) {
      if (isCurrent()) {
        setMessage(recoveryError.message)
        setLoadStatus('error')
      }
      throw recoveryError
    }
    if (isCurrent()) {
      setCartId(created.cartId)
      setCart(created)
      setMessage(RECOVERY_MESSAGE)
    }
    return created
  }, [createAndSaveCart])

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

    const initialize = async () => {
      try {
        ensureCurrent()
        const saved = localStorage.getItem(CART_STORAGE_KEY)
        const [catalog, activeCart] = await Promise.all([
          loadProducts(initialization.controller.signal),
          saved
            ? loadCart(saved).catch((error) => recoverMissingCart(error, isCurrent))
            : createAndSaveCart(isCurrent),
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
  }, [createAndSaveCart, recoverMissingCart, retryCounter])

  const clearFilters = useCallback(() => setFilters({ ...DEFAULT_FILTERS }), [])

  const refreshProductsAndCart = useCallback(async (activeCartId) => {
    const [catalog, activeCart] = await Promise.all([
      loadProducts(),
      loadCart(activeCartId),
    ])
    if (!mountedRef.current) return
    setProducts(catalog)
    setCart(activeCart)
  }, [])

  const replaceQuantity = async (itemOrProduct, quantity) => {
    if (!cartId || !cart || pendingProductRef.current || checkoutPendingRef.current) return
    const productId = itemOrProduct.productId || itemOrProduct.id
    pendingProductRef.current = productId
    setPendingProduct(productId)
    setMessage('')
    try {
      const updated = await setCartItem(cartId, productId, quantity)
      if (!mountedRef.current) return
      setCart(updated)
      const catalog = await loadProducts()
      if (mountedRef.current) setProducts(catalog)
    } catch (error) {
      if (!mountedRef.current) return
      if (error.code === 'CART_NOT_FOUND') {
        try {
          await recoverMissingCart(error)
        } catch {
          // Recovery owns the retryable error state; do not reject the event handler.
        }
      } else if (error.code === 'INSUFFICIENT_STOCK') {
        setMessage(error.message)
        try {
          await refreshProductsAndCart(cartId)
        } catch {
          // Keep the actionable stock message when the best-effort refresh also fails.
        }
      } else {
        setMessage(error.message)
      }
    } finally {
      pendingProductRef.current = ''
      if (mountedRef.current) setPendingProduct('')
    }
  }

  const addProduct = (product) => {
    const existing = cart?.items.find((item) => item.productId === product.id)
    return replaceQuantity(product, (existing?.quantity || 0) + 1)
  }

  const closeCheckout = useCallback(() => setCheckoutOpen(false), [])
  const closeOrder = useCallback(() => setOrder(null), [])

  const submitCheckout = async (fields) => {
    if (checkoutPendingRef.current || pendingProductRef.current) return
    checkoutPendingRef.current = true
    setCheckoutPending(true)
    try {
      const paidOrder = await checkoutCart(cartId, fields)
      if (!mountedRef.current) return
      setCheckoutOpen(false)
      setOrder(paidOrder)
      setCart({ cartId, items: [], totalCents: 0 })
      try {
        const catalog = await loadProducts()
        if (mountedRef.current) setProducts(catalog)
      } catch (refreshError) {
        if (mountedRef.current) setMessage(refreshError.message)
      }
    } catch (error) {
      if (!mountedRef.current) throw error
      if (error.code === 'CART_NOT_FOUND') {
        await recoverMissingCart(error)
      } else if (error.code === 'INSUFFICIENT_STOCK') {
        setMessage(error.message)
        try {
          await refreshProductsAndCart(cartId)
        } catch {
          // The checkout dialog retains the backend stock error for the shopper.
        }
      }
      throw error
    } finally {
      checkoutPendingRef.current = false
      if (mountedRef.current) setCheckoutPending(false)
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
  const fallbackFocusTarget = useCallback(
    () => mainRef.current || retryButtonRef.current || mobileCartLauncherRef.current,
    [],
  )

  return (
    <>
      <header>
        <div className="store-header-inner">
          <h1>鲜果小铺</h1>
          <AccountPanel />
        </div>
      </header>

      {loadStatus === 'loading' && <p>正在准备今日鲜果…</p>}

      {loadStatus === 'error' && (
        <div role="alert">
          <p>{message}</p>
          <button ref={retryButtonRef} type="button" onClick={retry}>重新加载</button>
        </div>
      )}

      {loadStatus === 'success' && (
        <>
          <main ref={mainRef} className="store-layout" tabIndex={-1}>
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
                pending={Boolean(pendingProduct) || checkoutPending}
                pendingProductId={pendingProduct}
                onAdd={addProduct}
                onClear={clearFilters}
              />
            </section>

            <CartPanel
              panelRef={mobileCartPanelRef}
              cart={cart}
              pendingProductId={pendingProduct}
              mobileOpen={mobileCartOpen}
              onReplace={replaceQuantity}
              onCheckout={() => {
                checkoutRestoreFocusRef.current = mobileCartOpen
                  ? mobileCartLauncherRef.current
                  : document.activeElement
                setMobileCartOpen(false)
                setCheckoutOpen(true)
              }}
            />
          </main>

          <button
            ref={mobileCartLauncherRef}
            type="button"
            className="mobile-cart-launcher"
            aria-label={`${mobileCartOpen ? '关闭' : '打开'}购物车，共 ${itemCount} 份`}
            aria-controls="shopping-cart"
            aria-expanded={mobileCartOpen}
            onClick={() => setMobileCartOpen((open) => !open)}
          >
            购物车（{itemCount}）
          </button>
        </>
      )}

      {checkoutOpen && (
        <CheckoutDialog
          totalCents={cart?.totalCents || 0}
          pending={checkoutPending}
          onClose={closeCheckout}
          onSubmit={submitCheckout}
          restoreFocusTarget={checkoutRestoreFocusRef.current}
          fallbackFocusTarget={fallbackFocusTarget}
        />
      )}

      {order && (
        <OrderSuccessDialog
          order={order}
          onClose={closeOrder}
          restoreFocusTarget={checkoutRestoreFocusRef.current}
          fallbackFocusTarget={fallbackFocusTarget}
        />
      )}
    </>
  )
}
