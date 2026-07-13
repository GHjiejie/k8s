# Fruit Store Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the greeting demo with a responsive fruit store that supports local catalog filtering, a backend-authoritative anonymous cart, atomic in-memory checkout, and simulated paid-order confirmation through the existing Higress route.

**Architecture:** Keep the deployed topology unchanged and add a focused Go `store` package beneath the existing HTTP transport. The React frontend loads all products once, filters locally, and sends every cart or checkout mutation to the backend using `X-Cart-ID`; only that ID persists in the browser.

**Tech Stack:** Go 1.24 standard library, React 19.1, Vite 7, Vitest 3.2, Testing Library, CSS, Docker, Helm, Kubernetes Gateway API, Higress 2.2.3.

## Global Constraints

- Deploy application resources only to `default`; Higress remains in `higress-system`.
- Keep `dashboard-ui/`, `backend-service/`, and `higress/` as peer directories. Do not add root-level `apps/` or `charts/`.
- Preserve the public routes `/` and `/api`; do not add a Helm release, route, namespace, registry, or external image service.
- Use exactly the 20 products and seed values in the approved specification, fixed packages, integer quantities, and integer cents.
- Persist only `cartId` in the browser. Products, carts, orders, and stock live in backend memory and reset on backend restart.
- Simulate WeChat, Alipay, and bank-card payment. Successful checkout is immediately `paid`.
- Do not add login, order history, database persistence, promotions, shipping, pagination, or server-side filtering.
- Preserve `/healthz`, `/readyz`, existing charts, image names, probes, security contexts, rollouts, and ports 8080/8081.
- Use TDD and commit after every independently testable task.

## File Map

- Create `backend-service/internal/store/store.go`: domain types, 20-product seed, carts, checkout, locking, and errors.
- Create `backend-service/internal/store/store_test.go`: domain and concurrency tests.
- Modify `backend-service/internal/httpapi/handler.go` and `handler_test.go`: approved JSON routes and error mapping.
- Modify `backend-service/cmd/server/main.go`: create and inject one process-wide store.
- Modify `dashboard-ui/src/api.js`; create `api.test.js`: API request and error contract.
- Create `dashboard-ui/src/catalog.js` and `catalog.test.js`: pure filtering, sorting, validation, and money formatting.
- Create `dashboard-ui/src/components/ProductFilters.jsx`, `ProductGrid.jsx`, `CartPanel.jsx`, `CheckoutDialog.jsx`, and `OrderSuccessDialog.jsx`: focused UI units.
- Modify `dashboard-ui/src/App.jsx` and `App.test.jsx`: session recovery and full shopping flow.
- Modify `dashboard-ui/src/styles.css` and `index.html`: responsive visual system and metadata.
- Create `tests/store-api-e2e.sh`; modify root `Makefile` and `README.md`: public-path verification and documentation.

---

### Task 1: Catalog and Cart Domain

**Files:**
- Create: `backend-service/internal/store/store.go`
- Create: `backend-service/internal/store/store_test.go`

**Interfaces:**
- Produces: `New() *Store`, `Products() []Product`, `CreateCart() CartView`, `Cart(string) (CartView, error)`, `SetCartItem(string, string, int) (CartView, error)`.
- Produces: JSON-ready `Product`, `CartLine`, `CartView`, and `DomainError`.

- [ ] **Step 1: Write failing domain tests**

Create `store_test.go` with these concrete cases:

```go
func TestCatalogHasApprovedProducts(t *testing.T) {
	s := store.New()
	products := s.Products()
	if len(products) != 20 { t.Fatalf("len = %d, want 20", len(products)) }
	if products[0].ID != "mango" || products[0].PriceCents != 2990 || products[0].Stock != 12 { t.Fatalf("first = %#v", products[0]) }
	if products[19].ID != "cherry" || products[19].PriceCents != 6990 || products[19].Stock != 3 { t.Fatalf("last = %#v", products[19]) }
}

func TestCartLifecycleUsesBackendPrices(t *testing.T) {
	s := store.New()
	cart := s.CreateCart()
	updated, err := s.SetCartItem(cart.ID, "apple-fuji", 2)
	if err != nil { t.Fatal(err) }
	if updated.TotalCents != 3980 || updated.Items[0].LineTotalCents != 3980 { t.Fatalf("cart = %#v", updated) }
	empty, err := s.SetCartItem(cart.ID, "apple-fuji", 0)
	if err != nil || len(empty.Items) != 0 { t.Fatalf("empty/error = %#v/%v", empty, err) }
}

func TestCartErrors(t *testing.T) {
	s := store.New()
	cart := s.CreateCart()
	cases := []struct{ name, cartID, productID string; quantity int; code string }{
		{"missing cart", "missing", "apple-fuji", 1, "CART_NOT_FOUND"},
		{"missing product", cart.ID, "missing", 1, "PRODUCT_NOT_FOUND"},
		{"negative", cart.ID, "apple-fuji", -1, "INVALID_QUANTITY"},
		{"above stock", cart.ID, "cherry", 4, "INSUFFICIENT_STOCK"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			_, err := s.SetCartItem(tc.cartID, tc.productID, tc.quantity)
			var domainErr *store.DomainError
			if !errors.As(err, &domainErr) || domainErr.Code != tc.code { t.Fatalf("error = %#v", err) }
		})
	}
}
```

Also test that mutating the slice returned by `Products` cannot mutate stored stock.

- [ ] **Step 2: Verify tests fail**

Run: `cd backend-service && go test ./internal/store -v`

Expected: FAIL because `internal/store` does not exist.

- [ ] **Step 3: Implement the domain types and seed**

Use these exact public shapes in `store.go`:

```go
type Product struct { ID, Name, CategoryID, CategoryName, Package string; PriceCents, Stock int; Illustration string }
type CartLine struct { ProductID, Name, Package, Illustration string; Quantity, AvailableStock, UnitPriceCents, LineTotalCents int }
type CartView struct { ID string `json:"cartId"`; Items []CartLine `json:"items"`; TotalCents int `json:"totalCents"` }
type DomainError struct { Code string `json:"code"`; Message string `json:"message"`; Details map[string]any `json:"details,omitempty"` }
func (e *DomainError) Error() string { return e.Message }
```

Expand fields onto separate lines with the exact JSON tags from the spec: `id`, `name`, `categoryId`, `categoryName`, `package`, `priceCents`, `stock`, `illustration`, `productId`, `quantity`, `availableStock`, `unitPriceCents`, and `lineTotalCents`.

Create `Store` with `sync.RWMutex`, ordered `[]Product`, and `map[string]*cart`. Task 2 adds the order map together with the final `Order` type. Generate `cart_` IDs with 12 random bytes from `crypto/rand`. Implement the five interfaces above; `SetCartItem` replaces quantity, zero deletes, negative rejects, and above-stock returns:

```go
&DomainError{Code: "INSUFFICIENT_STOCK", Message: product.Name + "库存不足", Details: map[string]any{"productId": product.ID, "available": product.Stock}}
```

Seed all products in this exact order:

```go
[]Product{
	{ID:"mango", Name:"芒果", CategoryID:"tropical", CategoryName:"热带水果", Package:"1kg/袋", PriceCents:2990, Stock:12, Illustration:"🥭"},
	{ID:"pineapple", Name:"菠萝", CategoryID:"tropical", CategoryName:"热带水果", Package:"1个装", PriceCents:1690, Stock:10, Illustration:"🍍"},
	{ID:"banana", Name:"香蕉", CategoryID:"tropical", CategoryName:"热带水果", Package:"1kg/把", PriceCents:1290, Stock:18, Illustration:"🍌"},
	{ID:"coconut", Name:"椰青", CategoryID:"tropical", CategoryName:"热带水果", Package:"1个装", PriceCents:1290, Stock:8, Illustration:"🥥"},
	{ID:"strawberry", Name:"草莓", CategoryID:"berries", CategoryName:"浆果", Package:"500g/盒", PriceCents:2990, Stock:6, Illustration:"🍓"},
	{ID:"blueberry", Name:"蓝莓", CategoryID:"berries", CategoryName:"浆果", Package:"125g/盒", PriceCents:1880, Stock:9, Illustration:"🫐"},
	{ID:"raspberry", Name:"树莓", CategoryID:"berries", CategoryName:"浆果", Package:"125g/盒", PriceCents:2590, Stock:5, Illustration:"🍇"},
	{ID:"grape", Name:"葡萄", CategoryID:"berries", CategoryName:"浆果", Package:"1kg/盒", PriceCents:3590, Stock:11, Illustration:"🍇"},
	{ID:"orange", Name:"橙子", CategoryID:"citrus", CategoryName:"柑橘类", Package:"1kg/袋", PriceCents:1590, Stock:16, Illustration:"🍊"},
	{ID:"lemon", Name:"柠檬", CategoryID:"citrus", CategoryName:"柑橘类", Package:"500g/袋", PriceCents:990, Stock:14, Illustration:"🍋"},
	{ID:"pomelo", Name:"柚子", CategoryID:"citrus", CategoryName:"柑橘类", Package:"1个装", PriceCents:1390, Stock:7, Illustration:"🍈"},
	{ID:"mandarin", Name:"砂糖橘", CategoryID:"citrus", CategoryName:"柑橘类", Package:"1kg/袋", PriceCents:2290, Stock:13, Illustration:"🍊"},
	{ID:"apple-fuji", Name:"红富士", CategoryID:"apple-pear", CategoryName:"苹果与梨", Package:"1kg/袋", PriceCents:1990, Stock:20, Illustration:"🍎"},
	{ID:"apple-green", Name:"青苹果", CategoryID:"apple-pear", CategoryName:"苹果与梨", Package:"1kg/袋", PriceCents:2190, Stock:12, Illustration:"🍏"},
	{ID:"pear-snow", Name:"雪梨", CategoryID:"apple-pear", CategoryName:"苹果与梨", Package:"1kg/袋", PriceCents:1790, Stock:15, Illustration:"🍐"},
	{ID:"pear-fragrant", Name:"香梨", CategoryID:"apple-pear", CategoryName:"苹果与梨", Package:"1kg/袋", PriceCents:2490, Stock:10, Illustration:"🍐"},
	{ID:"watermelon", Name:"西瓜", CategoryID:"seasonal", CategoryName:"时令精选", Package:"1个装", PriceCents:3990, Stock:4, Illustration:"🍉"},
	{ID:"melon", Name:"哈密瓜", CategoryID:"seasonal", CategoryName:"时令精选", Package:"1个装", PriceCents:3290, Stock:5, Illustration:"🍈"},
	{ID:"kiwi", Name:"猕猴桃", CategoryID:"seasonal", CategoryName:"时令精选", Package:"6个/盒", PriceCents:2690, Stock:8, Illustration:"🥝"},
	{ID:"cherry", Name:"车厘子", CategoryID:"seasonal", CategoryName:"时令精选", Package:"500g/盒", PriceCents:6990, Stock:3, Illustration:"🍒"},
}
```

- [ ] **Step 4: Verify and commit**

Run: `cd backend-service && gofmt -w internal/store/*.go && go test -race ./internal/store -v`

Expected: catalog/cart/error/copy tests PASS without races.

```bash
git add backend-service/internal/store
git commit -m "feat: add in-memory fruit catalog and carts"
```

### Task 2: Atomic Checkout

**Files:**
- Modify: `backend-service/internal/store/store.go`
- Modify: `backend-service/internal/store/store_test.go`

**Interfaces:**
- Produces: `CheckoutInput`, `OrderLine`, `Order`, and `Checkout(string, CheckoutInput) (Order, error)`.

- [ ] **Step 1: Write failing checkout tests**

Add tests for: a two-box strawberry order totals 5980, returns `paid`, snapshots product data, lowers stock from 6 to 4, and leaves the same cart ID valid and empty; invalid mobile/payment returns `INVALID_CHECKOUT` without mutation; empty cart returns `CART_EMPTY`; two goroutines checking out all three cherries produce exactly one success and one `INSUFFICIENT_STOCK`.

Use this shared valid input:

```go
input := store.CheckoutInput{Recipient:"张三", Mobile:"13800138000", Address:"上海市浦东新区示例路 1 号", PaymentMethod:"wechat"}
```

For the concurrency assertion, collect two errors through a buffered channel and count one `nil` and one `DomainError.Code == "INSUFFICIENT_STOCK"`.

- [ ] **Step 2: Verify tests fail**

Run: `cd backend-service && go test ./internal/store -run 'Checkout|Concurrent' -v`

Expected: FAIL because checkout types and method do not exist.

- [ ] **Step 3: Implement checkout under one write lock**

Add `orders map[string]Order` to `Store`, initialize it in `New`, add JSON-ready `CheckoutInput`, `OrderLine`, and `Order` types with the spec field names, then implement:

```go
var mobilePattern = regexp.MustCompile(`^1[3-9][0-9]{9}$`)

func (s *Store) Checkout(cartID string, input CheckoutInput) (Order, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	c, ok := s.carts[cartID]
	if !ok {
		return Order{}, &DomainError{Code: "CART_NOT_FOUND", Message: "购物车不存在或已过期"}
	}
	if len(c.items) == 0 {
		return Order{}, &DomainError{Code: "CART_EMPTY", Message: "购物车为空"}
	}
	input.Recipient = strings.TrimSpace(input.Recipient)
	input.Mobile = strings.TrimSpace(input.Mobile)
	input.Address = strings.TrimSpace(input.Address)
	validPayment := input.PaymentMethod == "wechat" || input.PaymentMethod == "alipay" || input.PaymentMethod == "bank_card"
	if input.Recipient == "" || !mobilePattern.MatchString(input.Mobile) || input.Address == "" || !validPayment {
		return Order{}, &DomainError{Code: "INVALID_CHECKOUT", Message: "请填写有效的收货信息和支付方式"}
	}

	order := Order{OrderNumber: s.newID("order"), Items: []OrderLine{}, Recipient: input.Recipient,
		Mobile: input.Mobile, Address: input.Address, PaymentMethod: input.PaymentMethod,
		Status: "paid", CreatedAt: time.Now().UTC()}
	for _, product := range s.products {
		quantity, selected := c.items[product.ID]
		if !selected { continue }
		if quantity > product.Stock { return Order{}, insufficientStock(&product, product.Stock) }
		line := OrderLine{ProductID: product.ID, Name: product.Name, Package: product.Package,
			Quantity: quantity, UnitPriceCents: product.PriceCents, LineTotalCents: product.PriceCents * quantity}
		order.Items = append(order.Items, line)
		order.TotalCents += line.LineTotalCents
	}
	for productID, quantity := range c.items {
		product, _ := s.productLocked(productID)
		product.Stock -= quantity
	}
	s.orders[order.OrderNumber] = order
	c.items = make(map[string]int)
	c.updatedAt = time.Now().UTC()
	return order, nil
}
```

Do not deduct inside the validation loop. `Order` JSON fields are `orderNumber`, `items`, `totalCents`, `recipient`, `mobile`, `address`, `paymentMethod`, `status`, and `createdAt`.

- [ ] **Step 4: Verify and commit**

Run: `cd backend-service && gofmt -w internal/store/*.go && go test -race ./internal/store -v`

Expected: all domain tests PASS without races or partial deductions.

```bash
git add backend-service/internal/store
git commit -m "feat: add atomic fruit checkout"
```

### Task 3: HTTP API

**Files:**
- Modify: `backend-service/internal/httpapi/handler.go`
- Modify: `backend-service/internal/httpapi/handler_test.go`
- Modify: `backend-service/cmd/server/main.go`

**Interfaces:**
- Consumes: Task 1–2 store methods.
- Produces: `NewHandler(*slog.Logger, *store.Store) http.Handler` and the approved `/api` contract.

- [ ] **Step 1: Write failing table-driven HTTP tests**

Replace greeting tests with a helper that builds `httpapi.NewHandler(discardLogger, store.New())`. Cover:

```text
GET  /api/products                    -> 200, 20 products
POST /api/carts                       -> 201, cartId
GET  /api/cart + X-Cart-ID            -> 200
PUT  /api/cart/items/apple-fuji       -> 200, totalCents 3980 for quantity 2
POST /api/cart/checkout               -> 201, paid order
GET  /api/cart + unknown ID           -> 404 CART_NOT_FOUND
PUT  item with malformed/missing body -> 400 INVALID_QUANTITY
POST checkout with malformed body     -> 400 INVALID_CHECKOUT
wrong method                          -> 405 plus Allow header
GET /healthz and /readyz              -> unchanged 200
unknown route                         -> 404 NOT_FOUND JSON
```

- [ ] **Step 2: Verify tests fail**

Run: `cd backend-service && go test ./internal/httpapi -v`

Expected: FAIL because the constructor and routes still implement the greeting demo.

- [ ] **Step 3: Implement routing, decoding, and errors**

Use a switch on exact paths before the item prefix. Require exact methods, decode at most 1 MiB with unknown fields rejected, and map domain errors as follows:

```go
switch {
case r.URL.Path == "/healthz" || r.URL.Path == "/readyz":
	h.handleHealth(w, r)
case r.URL.Path == "/api/products":
	h.handleProducts(w, r)
case r.URL.Path == "/api/carts":
	h.handleCreateCart(w, r)
case r.URL.Path == "/api/cart":
	h.handleGetCart(w, r)
case r.URL.Path == "/api/cart/checkout":
	h.handleCheckout(w, r)
case strings.HasPrefix(r.URL.Path, "/api/cart/items/"):
	h.handleCartItem(w, r, strings.TrimPrefix(r.URL.Path, "/api/cart/items/"))
default:
	writeJSON(w, http.StatusNotFound, store.DomainError{Code: "NOT_FOUND", Message: "请求路径不存在"})
}

func decodeJSON(w http.ResponseWriter, r *http.Request, value any) error {
	decoder := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<20))
	decoder.DisallowUnknownFields()
	return decoder.Decode(value)
}

status := http.StatusBadRequest
switch domainErr.Code {
case "CART_NOT_FOUND", "PRODUCT_NOT_FOUND": status = http.StatusNotFound
case "INSUFFICIENT_STOCK": status = http.StatusConflict
}
writeJSON(w, status, domainErr)
```

Every error uses `{code,message,details?}`. Unexpected errors log server-side and return `500 INTERNAL_ERROR` with `服务暂时不可用`. Extract the product ID only from `/api/cart/items/{productId}` and reject an empty ID.

Construct the process-wide store in `main.go`:

```go
commerce := store.New()
server := &http.Server{
	Addr: ":8080", Handler: httpapi.NewHandler(logger, commerce), ReadHeaderTimeout: 5 * time.Second,
}
```

- [ ] **Step 4: Verify and commit**

Run: `cd backend-service && gofmt -w cmd/server/main.go internal/httpapi/*.go && go test -race ./... && go vet ./...`

Expected: all domain, HTTP, health, method, and error tests PASS; vet is silent.

```bash
git add backend-service/cmd/server/main.go backend-service/internal/httpapi
git commit -m "feat: expose fruit store API"
```

### Task 4: Frontend API and Catalog Logic

**Files:**
- Modify: `dashboard-ui/src/api.js`
- Create: `dashboard-ui/src/api.test.js`
- Create: `dashboard-ui/src/catalog.js`
- Create: `dashboard-ui/src/catalog.test.js`

**Interfaces:**
- Produces: `APIError`, `loadProducts`, `createCart`, `loadCart`, `setCartItem`, `checkoutCart`.
- Produces: `DEFAULT_FILTERS`, `applyProductFilters`, `validatePriceRange`, `formatCents`.

- [ ] **Step 1: Write failing API client tests**

Mock `fetch` and assert exact URLs/options:

```js
await loadProducts()
await createCart()
await loadCart('cart_1')
await setCartItem('cart_1', 'mango', 2)
await checkoutCart('cart_1', { recipient: '张三', mobile: '13800138000', address: '地址', paymentMethod: 'wechat' })

expect(fetchMock).toHaveBeenCalledWith('/api/products', expect.objectContaining({ signal: undefined }))
expect(fetchMock).toHaveBeenCalledWith('/api/carts', expect.objectContaining({ method: 'POST' }))
expect(fetchMock).toHaveBeenCalledWith('/api/cart/items/mango', expect.objectContaining({
  method: 'PUT', body: '{"quantity":2}', headers: expect.objectContaining({ 'X-Cart-ID': 'cart_1' }),
}))
```

Also return `404 {code:'CART_NOT_FOUND',message:'购物车不存在或已过期'}` and assert an `APIError` with that code, message, and status. Simulate a rejected fetch and assert `无法连接商店服务，请稍后重试`.

- [ ] **Step 2: Write failing pure catalog tests**

Use mango 2990/in stock, banana 1290/out of stock, coconut 1290/in stock, and Fuji 1990/in stock. Assert:

```js
expect(applyProductFilters(products, {
  ...DEFAULT_FILTERS, keyword: ' 热带 ', category: 'tropical',
  minPrice: '12.90', maxPrice: '29.90', inStockOnly: true,
}).map(({ id }) => id)).toEqual(['mango', 'coconut'])

expect(applyProductFilters(products, { ...DEFAULT_FILTERS, sort: 'price-asc' }).map(({ id }) => id))
  .toEqual(['banana', 'coconut', 'apple-fuji', 'mango'])
expect(validatePriceRange('30', '20')).toBe('最低价格不能高于最高价格')
expect(formatCents(2990)).toBe('¥29.90')
```

- [ ] **Step 3: Verify tests fail**

Run: `cd dashboard-ui && npm test -- src/api.test.js src/catalog.test.js`

Expected: FAIL because the exports and `catalog.js` do not exist.

- [ ] **Step 4: Implement `api.js`**

Replace the greeting client with:

```js
export class APIError extends Error {
  constructor(message, { code = 'INTERNAL_ERROR', status = 0, details } = {}) {
    super(message)
    this.name = 'APIError'
    this.code = code
    this.status = status
    this.details = details
  }
}

async function request(path, { signal, cartId, ...options } = {}) {
  const headers = { ...options.headers }
  if (cartId) headers['X-Cart-ID'] = cartId
  if (options.body) headers['Content-Type'] = 'application/json'
  let response
  try { response = await fetch(path, { ...options, headers, signal }) }
  catch (error) {
    if (error.name === 'AbortError') throw error
    throw new APIError('无法连接商店服务，请稍后重试')
  }
  const body = await response.json().catch(() => ({}))
  if (!response.ok) throw new APIError(body.message || '请求失败，请稍后重试', { code: body.code, status: response.status, details: body.details })
  return body
}

export const loadProducts = (signal) => request('/api/products', { signal })
export const createCart = () => request('/api/carts', { method: 'POST' })
export const loadCart = (cartId) => request('/api/cart', { cartId })
export const setCartItem = (cartId, productId, quantity) => request(`/api/cart/items/${encodeURIComponent(productId)}`, { method: 'PUT', cartId, body: JSON.stringify({ quantity }) })
export const checkoutCart = (cartId, checkout) => request('/api/cart/checkout', { method: 'POST', cartId, body: JSON.stringify(checkout) })
```

- [ ] **Step 5: Implement `catalog.js`**

```js
export const DEFAULT_FILTERS = Object.freeze({ keyword: '', category: 'all', minPrice: '', maxPrice: '', inStockOnly: false, sort: 'default' })

const cents = (value) => {
  if (value === '' || value === null || value === undefined) return null
  const parsed = Number(value)
  return Number.isFinite(parsed) && parsed >= 0 ? Math.round(parsed * 100) : null
}

export function validatePriceRange(minPrice, maxPrice) {
  const min = cents(minPrice), max = cents(maxPrice)
  return min !== null && max !== null && min > max ? '最低价格不能高于最高价格' : ''
}

export function applyProductFilters(products, filters) {
  const keyword = filters.keyword.trim().toLocaleLowerCase('zh-CN')
  const min = cents(filters.minPrice), max = cents(filters.maxPrice)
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
```

- [ ] **Step 6: Verify and commit**

Run: `cd dashboard-ui && npm test -- src/api.test.js src/catalog.test.js && npm run lint`

Expected: both suites PASS and ESLint is silent.

```bash
git add dashboard-ui/src/api.js dashboard-ui/src/api.test.js dashboard-ui/src/catalog.js dashboard-ui/src/catalog.test.js
git commit -m "feat: add fruit store frontend client"
```

### Task 5: Filterable Catalog UI

**Files:**
- Create: `dashboard-ui/src/components/ProductFilters.jsx`
- Create: `dashboard-ui/src/components/ProductGrid.jsx`
- Modify: `dashboard-ui/src/App.jsx`
- Modify: `dashboard-ui/src/App.test.jsx`

**Interfaces:**
- Consumes: Task 4 client and helpers.
- Produces: controlled filters, product grid, catalog loading/retry, and initial cart restoration.

- [ ] **Step 1: Replace greeting tests with failing catalog tests**

Mock `/api/products` with mango, sold-out banana, and Fuji; mock `/api/carts` with an empty cart. Assert loading copy `正在准备今日鲜果…`, heading `今日鲜果`, `仅剩 2 份`, and disabled button `香蕉已售罄`. Interact with labels `水果分类`, `搜索水果`, `仅看有货`, and `价格排序`, then assert combined results. Search for `不存在`, assert `没有找到合适的水果`, click `清空筛选`, and assert all products return.

- [ ] **Step 2: Verify tests fail**

Run: `cd dashboard-ui && npm test -- src/App.test.jsx`

Expected: FAIL because the greeting UI has no catalog.

- [ ] **Step 3: Implement `ProductFilters`**

Create a controlled `<aside aria-label="商品筛选">` containing:

```jsx
<label>搜索水果<input type="search" value={filters.keyword} onChange={...} /></label>
<label>水果分类<select value={filters.category} onChange={...}><option value="all">全部</option>{categories.map(...)}</select></label>
<fieldset><legend>每份价格</legend><input aria-label="最低价" type="number" min="0" step="0.01" ... /><input aria-label="最高价" ... />{rangeError && <p role="alert">{rangeError}</p>}</fieldset>
<label><input type="checkbox" checked={filters.inStockOnly} onChange={...} />仅看有货</label>
<label>价格排序<select value={filters.sort} onChange={...}><option value="default">推荐顺序</option><option value="price-asc">价格从低到高</option><option value="price-desc">价格从高到低</option></select></label>
<button type="button" onClick={onClear}>清空筛选</button>
```

The component only emits a complete updated filter object; it must not filter products.

- [ ] **Step 4: Implement `ProductGrid`**

Render each product as an article with emoji illustration, category, name, package, formatted price, stock copy, and button. Use these exact states:

```jsx
const soldOut = product.stock === 0
<span>{soldOut ? '已售罄' : `仅剩 ${product.stock} 份`}</span>
<button disabled={soldOut || pending} aria-label={soldOut ? `${product.name}已售罄` : `加入购物车：${product.name}`}>...</button>
```

For zero visible products render `<div role="status">`, heading `没有找到合适的水果`, and a `清空筛选` button.

- [ ] **Step 5: Implement catalog orchestration in `App`**

Add states for products, filters, cart ID, expanded cart, load status, retry counter, message, and pending product. On mount:

```js
const saved = localStorage.getItem('fruit-store-cart-id')
const [catalog, activeCart] = await Promise.all([
  loadProducts(signal),
  saved ? loadCart(saved).catch(recoverMissingCart) : createAndSaveCart(),
])
setProducts(catalog)
setCartId(activeCart.cartId)
setCart(activeCart)
```

`recoverMissingCart` only recovers `CART_NOT_FOUND`, removes the old ID, creates/saves a new cart, and sets message `之前的购物车已过期，请重新选择商品`. Other failures show an alert with a `重新加载` button and no mock data.

Derive unique categories from product order and derive visible products only with `applyProductFilters`. Render header `鲜果小铺`, desktop three-column semantic shell, filters, heading `今日鲜果`, grid, and a temporary cart summary showing item count/total. Adding sets quantity to existing quantity + 1 and replaces cart state with the response.

- [ ] **Step 6: Verify and commit**

Run: `cd dashboard-ui && npm test -- src/catalog.test.js src/App.test.jsx && npm run lint`

Expected: loading, failure/retry, catalog, stock, combined-filter, empty-state, and add tests PASS.

```bash
git add dashboard-ui/src/App.jsx dashboard-ui/src/App.test.jsx dashboard-ui/src/components/ProductFilters.jsx dashboard-ui/src/components/ProductGrid.jsx
git commit -m "feat: add filterable fruit catalog"
```

### Task 6: Cart, Checkout, and Paid Order UI

**Files:**
- Create: `dashboard-ui/src/components/CartPanel.jsx`
- Create: `dashboard-ui/src/components/CheckoutDialog.jsx`
- Create: `dashboard-ui/src/components/OrderSuccessDialog.jsx`
- Modify: `dashboard-ui/src/App.jsx`
- Modify: `dashboard-ui/src/App.test.jsx`

**Interfaces:**
- Consumes: expanded cart and order responses.
- Produces: quantity mutations, checkout validation/single submit, paid confirmation, mobile cart state.

- [ ] **Step 1: Add failing stateful user-flow tests**

Build a fetch mock that updates an in-memory quantity and always returns complete cart responses. Test this sequence: add mango, click `增加芒果数量`, see quantity 2 and total `¥59.80`, click `去结算`, fill `收货人`, `手机号`, `收货地址`, choose `微信支付`, click `确认支付 ¥59.80`, and see heading `支付成功`, `order_1001`, lines, amount, and address. Assert `/api/cart/checkout` was requested exactly once and the cart is empty afterward.

Add separate tests for:

- Empty/invalid form shows `请填写收货人、11 位手机号、收货地址并选择支付方式` without an API request.
- A pending payment disables submit and cannot double-submit.
- Increment, decrement, and delete send replacement quantities.
- `INSUFFICIENT_STOCK` shows backend message and refreshes products/cart.
- Any mutation returning `CART_NOT_FOUND` creates a new cart but does not replay the lost mutation.

- [ ] **Step 2: Verify tests fail**

Run: `cd dashboard-ui && npm test -- src/App.test.jsx`

Expected: FAIL because cart controls and dialogs do not exist.

- [ ] **Step 3: Implement `CartPanel`**

Render `<aside aria-label="购物车">` with empty state `果篮还是空的`, line name/package/unit price/line total, quantity stepper labels `减少{name}数量` and `增加{name}数量`, delete label `删除{name}`, summary `共 N 份`, total, and disabled-when-empty `去结算`. Disable a line's controls while its mutation is pending and disable increment at `availableStock`.

- [ ] **Step 4: Implement accessible dialogs**

`CheckoutDialog` uses `role="dialog"`, `aria-modal="true"`, initial focus on recipient, Escape close, controlled fields, and radios with labels `微信支付`, `支付宝`, `银行卡`. Validate with:

```js
const invalid = !recipient.trim() || !/^1[3-9][0-9]{9}$/.test(mobile.trim()) || !address.trim() || !paymentMethod
if (invalid) return setError('请填写收货人、11 位手机号、收货地址并选择支付方式')
onSubmit({ recipient: recipient.trim(), mobile: mobile.trim(), address: address.trim(), paymentMethod })
```

The submit accessible name is `确认支付 ${formatCents(totalCents)}` and pending copy is `支付处理中…`.

`OrderSuccessDialog` uses the same dialog contract and shows `支付成功`, order number, every immutable order line, formatted total, mapped payment label, recipient/mobile/address, and `继续选购`. Both dialogs restore focus to their opener.

- [ ] **Step 5: Complete `App` mutations and recovery**

Use one `replaceQuantity(itemOrProduct, quantity)` for add/increment/decrement/delete. It sets a per-product pending ID, calls `setCartItem`, replaces cart with the response, reloads products after success, and clears pending in `finally`.

Use one `submitCheckout(fields)` that disables payment, calls `checkoutCart`, closes checkout, stores the returned order, sets the same cart ID to an empty expanded cart, reloads products, and leaves localStorage unchanged. Checkout failure remains in the dialog. Centralize `CART_NOT_FOUND` recovery and never replay the failed mutation.

Add a sticky mobile launcher with accessible name `打开购物车，共 N 份` and state that toggles the cart drawer.

- [ ] **Step 6: Verify and commit**

Run: `cd dashboard-ui && npm test && npm run lint`

Expected: all API, filter, catalog, cart, expiration, validation, single-submit, and success tests PASS; lint is silent.

```bash
git add dashboard-ui/src/App.jsx dashboard-ui/src/App.test.jsx dashboard-ui/src/components
git commit -m "feat: add fruit cart and simulated checkout"
```

### Task 7: Responsive Family-Market Visual System

**Files:**
- Modify: `dashboard-ui/src/styles.css`
- Modify: `dashboard-ui/index.html`
- Modify: `dashboard-ui/src/App.test.jsx`

**Interfaces:**
- Consumes: Task 5–6 semantic classes.
- Produces: approved desktop three-column layout, mobile cart drawer, visible focus, and reduced motion.

- [ ] **Step 1: Add failing identity/accessibility assertions**

Assert heading `鲜果小铺`, complementary landmarks `商品筛选` and `购物车`, and button `打开购物车，共 0 份`. Add shell assertions for `<html lang="zh-CN">` and `<title>鲜果小铺</title>`.

- [ ] **Step 2: Verify metadata fails before the change**

Run:

```bash
cd dashboard-ui
npm test -- src/App.test.jsx
grep -q '<html lang="zh-CN">' index.html
grep -q '<title>鲜果小铺</title>' index.html
```

Expected: metadata grep commands FAIL against the old demo document.

- [ ] **Step 3: Replace the old blue demo CSS**

Organize `styles.css` by tokens, reset, shared controls, header, desktop layout, filters, catalog/cards, cart, dialogs, mobile, small phone, and reduced motion. Use these required foundations:

```css
:root {
  font-family: Inter, "PingFang SC", "Microsoft YaHei", ui-sans-serif, system-ui, sans-serif;
  color: #3f2d2a;
  background: #fff8e9;
  --ink: #3f2d2a;
  --muted: #806d68;
  --surface: #fffdf8;
  --coral: #ff7657;
  --coral-dark: #df4f37;
  --yellow: #ffd95a;
  --mint: #dff3cf;
  --danger: #b42318;
  --shadow: 0 18px 50px rgb(121 76 45 / 12%);
  --radius-lg: 28px;
  --radius-md: 18px;
}

.store-layout {
  display: grid;
  grid-template-columns: minmax(220px, 260px) minmax(0, 1fr) minmax(280px, 340px);
  gap: 24px;
  align-items: start;
}
.filters, .cart-panel { position: sticky; top: 20px; }
.product-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(210px, 1fr)); gap: 18px; }
:focus-visible { outline: 3px solid #3f2d2a; outline-offset: 3px; }

@media (max-width: 900px) {
  .store-layout { grid-template-columns: 1fr; }
  .cart-panel { position: fixed; inset: auto 0 0; z-index: 30; transform: translateY(105%); }
  .cart-panel.mobile-open { transform: translateY(0); }
  .mobile-cart-button { display: flex; }
}
@media (max-width: 560px) { .product-grid { grid-template-columns: 1fr; } }
@media (prefers-reduced-motion: reduce) {
  *, *::before, *::after { scroll-behavior: auto !important; transition-duration: .01ms !important; animation-duration: .01ms !important; }
}
```

Style every class emitted by components. Product cards are rounded, warm, and illustration-led; sold-out/low-stock/error states cannot rely only on color. Dialog content must remain scrollable within the viewport. Mobile filters become compact and the cart becomes a bottom drawer. No external URL may appear in CSS.

Update `index.html` with `lang="zh-CN"`, theme color `#ff7657`, and title `鲜果小铺`.

- [ ] **Step 4: Verify and commit**

Run:

```bash
cd dashboard-ui
npm test
npm run lint
npm run build
grep -q '<html lang="zh-CN">' index.html
grep -q '<title>鲜果小铺</title>' index.html
```

Expected: all tests PASS; lint/build and both metadata checks exit 0.

```bash
git add dashboard-ui/src/styles.css dashboard-ui/index.html dashboard-ui/src/App.test.jsx
git commit -m "style: add responsive fruit store design"
```

### Task 8: Higress Verification and README

**Files:**
- Create: `tests/store-api-e2e.sh`
- Modify: `Makefile`
- Modify: `README.md`

**Interfaces:**
- Consumes: public Higress store API and current deployment workflow.
- Produces: repeatable purchase smoke test and accurate operating instructions.

- [ ] **Step 1: Create the initially failing public API smoke test**

Create executable `tests/store-api-e2e.sh`:

```bash
#!/usr/bin/env bash
set -euo pipefail
base_url="${BASE_URL:-http://localhost:8080}"
work_dir="$(mktemp -d)"
trap 'rm -rf "$work_dir"' EXIT

curl -fsS "$base_url/api/products" >"$work_dir/products.json"
grep -q '"name":"芒果"' "$work_dir/products.json"
grep -q '"name":"车厘子"' "$work_dir/products.json"
curl -fsS -X POST "$base_url/api/carts" >"$work_dir/cart.json"
cart_id="$(sed -n 's/.*"cartId":"\([^"]*\)".*/\1/p' "$work_dir/cart.json")"
test -n "$cart_id"

curl -fsS -X PUT -H 'Content-Type: application/json' -H "X-Cart-ID: $cart_id" \
  -d '{"quantity":2}' "$base_url/api/cart/items/apple-fuji" >"$work_dir/updated.json"
grep -q '"totalCents":3980' "$work_dir/updated.json"

curl -fsS -X POST -H 'Content-Type: application/json' -H "X-Cart-ID: $cart_id" \
  -d '{"recipient":"张三","mobile":"13800138000","address":"上海市浦东新区示例路 1 号","paymentMethod":"wechat"}' \
  "$base_url/api/cart/checkout" >"$work_dir/order.json"
grep -q '"status":"paid"' "$work_dir/order.json"
grep -q '"totalCents":3980' "$work_dir/order.json"

curl -fsS -H "X-Cart-ID: $cart_id" "$base_url/api/cart" >"$work_dir/empty.json"
grep -q '"items":\[\]' "$work_dir/empty.json"
grep -q '"totalCents":0' "$work_dir/empty.json"
```

Run `chmod +x tests/store-api-e2e.sh`.

- [ ] **Step 2: Verify the smoke test fails against the old deployment**

With the existing port-forward running, run: `bash tests/store-api-e2e.sh`

Expected: FAIL at `/api/products` before the new backend is deployed.

- [ ] **Step 3: Update root verification**

Replace greeting checks in the root `Makefile` without changing other targets:

```make
verify:
	$(MAKE) -C backend-service verify
	$(MAKE) -C dashboard-ui verify
	$(MAKE) -C higress verify
	curl -fsS http://localhost:8080/ | grep -q '鲜果小铺'
	bash tests/store-api-e2e.sh
```

- [ ] **Step 4: Update README**

Retain prerequisites, install, troubleshooting, and cleanup. Document: 20 fruits and all five filter dimensions; backend authority; localStorage contains only cart ID; restart resets state; all three payments are simulated; unchanged build/test/lint/deploy/port-forward commands; `make verify` performs a paid purchase; desktop and mobile acceptance flow; store at 8080 and Console at 8081; applications and HTTPRoutes in `default`.

- [ ] **Step 5: Run static verification**

Run: `make test && make lint && git diff --check`

Expected: all frontend/backend/repository tests, Go vet, ESLint, Vite build, Helm lint, Helm template, and whitespace checks PASS.

- [ ] **Step 6: Build, deploy, and verify through Higress**

Run `make build && make deploy`. Keep `make port-forward` running in another terminal, then run `make verify`.

Expected: both Deployments roll out; Gateway and HTTPRoutes remain Accepted/Programmed; store HTML check and one paid API purchase succeed.

- [ ] **Step 7: Verify a real desktop and mobile browser flow**

At desktop width and a viewport no wider than 560px, complete filter → add → quantity → checkout → payment → success. Verify three desktop columns, mobile cart drawer, sold-out/low-stock states, keyboard-operable dialogs, focus restoration, complete order data, empty cart, lower stock, no console/network errors, no overflow, and no external image requests.

- [ ] **Step 8: Commit**

```bash
git add Makefile README.md tests/store-api-e2e.sh
git commit -m "docs: add fruit store deployment verification"
```

### Task 9: Final Regression and Review

**Files:**
- Review: all Task 1–8 changes

**Interfaces:**
- Produces: verified evidence that the approved design is complete and deployment topology is unchanged.

- [ ] **Step 1: Run the full regression**

Run:

```bash
make test
make lint
git status --short
git log --oneline -8
```

Expected: all checks PASS, worktree is clean, and task-level commits are present.

- [ ] **Step 2: Audit invariants and stale demo behavior**

Run:

```bash
helm template dashboard-ui dashboard-ui/charts/dashboard-ui --namespace default >/dev/null
helm template backend-service backend-service/charts/backend-service --namespace default >/dev/null
helm template higress-routes higress/charts/higress-routes --namespace default >/dev/null
rg -n 'namespace: demo|/api/message|Hello through Higress|apps/' . --glob '!docs/superpowers/**' --glob '!.git/**'
```

Expected: all renders succeed; there is no `demo` namespace, greeting behavior, or new `apps/` structure.

- [ ] **Step 3: Request code review**

Use `superpowers:requesting-code-review` for `4dfe612..HEAD`. Require review of concurrency, atomicity, HTTP status/error mapping, cart expiration, single-submit behavior, accessibility, and Helm invariants. Fix findings with failing tests first and rerun the affected checks plus `make test && make lint`.

- [ ] **Step 4: Verify immediately before completion**

Use `superpowers:verification-before-completion`, rerun its required commands, and report final test, rollout, store URL, Console URL, and browser-flow evidence. Then use `superpowers:finishing-a-development-branch` to present integration choices.
