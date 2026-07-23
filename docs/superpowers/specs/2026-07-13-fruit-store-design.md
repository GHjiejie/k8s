# Fruit Store Design

## Goal

Turn the existing local Higress gateway demo into a realistic fruit-store workflow. A visitor can browse and filter 20 fruits, maintain an anonymous server-side cart, enter delivery details, select a simulated payment method, and receive a paid order confirmation.

The complete browser path remains:

```text
Browser -> Higress Gateway -> dashboard-ui
Browser -> Higress Gateway -> /api/* -> backend-service
```

The feature demonstrates application behavior through Higress and Kubernetes with PostgreSQL-backed commerce state, without introducing accounts or external payment providers.

## Scope

The implementation includes:

- A responsive fruit catalog with keyword, category, price, stock, and sorting controls.
- Twenty fixed products sold in integer quantities using fixed package sizes.
- Anonymous carts held in PostgreSQL and identified by a browser-stored cart ID.
- Backend-authoritative prices, stock, cart totals, and checkout.
- Delivery details and three simulated payment methods.
- A paid-order confirmation containing the order number and complete order summary.
- Unit, component, Helm, and browser-level verification.

The implementation excludes login, user profiles, order history, real payment processing, shipping calculation, promotions, pagination, and server-side product search.

## Existing Deployment Architecture

The existing Higress, Helm, and Kubernetes topology is unchanged. All public application APIs remain under `/api`, so the current Gateway API routes continue to direct `/` to `dashboard-ui` and `/api` to `backend-service`.

Application resources remain in the `default` namespace. Higress resources remain in `higress-system`. The browser uses relative `/api` URLs and never addresses a Kubernetes Service directly.

The component directories remain peers at the repository root. There are no root-level `apps/` or `charts/` directories:

```text
dashboard-ui/
  src/
  charts/dashboard-ui/
  Dockerfile
  Makefile

backend-service/
  cmd/
  internal/
  charts/backend-service/
  Dockerfile
  Makefile

higress/
  charts/higress-routes/
  Makefile
```

The existing local images, component Helm charts, root orchestration, health probes, restricted security contexts, and workstation endpoints remain in use:

- Store: `http://localhost:8080`
- Public API: `http://localhost:8080/api/*`
- Higress Console: `http://localhost:8081`

## Backend Domain Model

`backend-service` owns all mutable commerce state. PostgreSQL stores products, carts, inventory, completed orders, and immutable order snapshots; checkout uses a database transaction and row locks to prevent overselling.

### Product

A product contains:

- Stable string ID.
- Display name.
- Category ID and display name.
- Fixed package description such as `1kg/袋` or `125g/盒`.
- Unit price in integer cents (`priceCents`).
- Current integer stock count.
- A stable illustration key used by the frontend's bundled visual system.

### Cart

A cart contains a cryptographically unpredictable ID, product ID-to-quantity items, and an updated timestamp. Cart items do not store client-supplied names or prices. Every cart response joins the items with current product data and returns backend-calculated line totals and cart total.

There is no expiration timer in this demonstration. A cart becomes invalid only when the backend process restarts or the server no longer recognizes its ID.

### Order

An order contains:

- A unique, human-readable order number.
- An immutable snapshot of product name, package, unit price, quantity, and line total.
- Backend-calculated `totalCents`.
- Recipient name, mobile number, and delivery address.
- Payment method: `wechat`, `alipay`, or `bank_card`.
- Payment status fixed to `paid` for successful simulated checkouts.
- Creation timestamp.

Orders are retained in PostgreSQL for the process lifetime and beyond backend restarts. No order-history API or UI is exposed.

## HTTP API

All responses use JSON. Monetary values are integer cents; display formatting belongs to the frontend.

### Product catalog

`GET /api/products` returns all 20 products in the curated default order. It performs no server-side filtering, sorting, or pagination.

### Cart creation

`POST /api/carts` creates an empty cart and returns its `cartId` and expanded empty-cart representation. The browser stores only this ID in `localStorage`.

### Read cart

`GET /api/cart` requires `X-Cart-ID`. It returns expanded line items, current stock information, and the recalculated total.

### Change cart item

`PUT /api/cart/items/{productId}` requires `X-Cart-ID` and body:

```json
{ "quantity": 2 }
```

Quantity is a non-negative integer. A positive value replaces the current quantity; zero removes the item. The backend rejects a positive quantity greater than current stock and returns the complete updated cart on success.

### Checkout

`POST /api/cart/checkout` requires `X-Cart-ID` and body:

```json
{
  "recipient": "张三",
  "mobile": "13800138000",
  "address": "上海市浦东新区示例路 1 号",
  "paymentMethod": "wechat"
}
```

It returns the complete paid-order snapshot. A successful checkout clears the cart but keeps the same cart ID valid and empty, allowing the visitor to continue shopping without creating another session.

## Checkout Consistency and Concurrency

Checkout is one atomic operation under the store's write lock:

1. Confirm the cart exists and is not empty.
2. Validate delivery fields and the allowed payment method.
3. Reload every referenced product and its current price.
4. Confirm that every requested quantity is available.
5. Recalculate every line and the total using integer cents.
6. Deduct all stock, create the paid-order snapshot, and clear the cart.
7. Return the order.

If any validation or stock check fails, no stock is deducted, no order is created, and the cart remains intact. Serializing the final validation and deduction prevents two concurrent checkouts from overselling the same stock.

## Error Contract

Errors use one stable shape:

```json
{
  "code": "INSUFFICIENT_STOCK",
  "message": "草莓库存不足",
  "details": {
    "productId": "strawberry",
    "available": 2
  }
}
```

Supported business error codes are:

- `CART_NOT_FOUND`
- `CART_EMPTY`
- `PRODUCT_NOT_FOUND`
- `INVALID_QUANTITY`
- `INSUFFICIENT_STOCK`
- `INVALID_CHECKOUT`
- `INTERNAL_ERROR`

Malformed input and business validation errors use appropriate `4xx` statuses. Unknown carts use `404 CART_NOT_FOUND`; unexpected failures use `500 INTERNAL_ERROR` without leaking internals.

If a stored cart ID is no longer recognized, the frontend removes it, creates a new empty cart, and tells the visitor that the previous cart expired and products must be selected again. Other mutations retain the backend response as the authority: the frontend refreshes product and cart state when stock or cart contents have changed.

## Product Catalog

The catalog is fixed seed data, with a stable default order and deliberately varied prices and stock. Exact seed values are:

| Category | Product | Package | Price | Initial stock |
|---|---|---:|---:|---:|
| 热带水果 | 芒果 | 1kg/袋 | ¥29.90 | 12 |
| 热带水果 | 菠萝 | 1个装 | ¥16.90 | 10 |
| 热带水果 | 香蕉 | 1kg/把 | ¥12.90 | 18 |
| 热带水果 | 椰青 | 1个装 | ¥12.90 | 8 |
| 浆果 | 草莓 | 500g/盒 | ¥29.90 | 6 |
| 浆果 | 蓝莓 | 125g/盒 | ¥18.80 | 9 |
| 浆果 | 树莓 | 125g/盒 | ¥25.90 | 5 |
| 浆果 | 葡萄 | 1kg/盒 | ¥35.90 | 11 |
| 柑橘类 | 橙子 | 1kg/袋 | ¥15.90 | 16 |
| 柑橘类 | 柠檬 | 500g/袋 | ¥9.90 | 14 |
| 柑橘类 | 柚子 | 1个装 | ¥13.90 | 7 |
| 柑橘类 | 砂糖橘 | 1kg/袋 | ¥22.90 | 13 |
| 苹果与梨 | 红富士 | 1kg/袋 | ¥19.90 | 20 |
| 苹果与梨 | 青苹果 | 1kg/袋 | ¥21.90 | 12 |
| 苹果与梨 | 雪梨 | 1kg/袋 | ¥17.90 | 15 |
| 苹果与梨 | 香梨 | 1kg/袋 | ¥24.90 | 10 |
| 时令精选 | 西瓜 | 1个装 | ¥39.90 | 4 |
| 时令精选 | 哈密瓜 | 1个装 | ¥32.90 | 5 |
| 时令精选 | 猕猴桃 | 6个/盒 | ¥26.90 | 8 |
| 时令精选 | 车厘子 | 500g/盒 | ¥69.90 | 3 |

Backend restart restores this complete seed catalog and initial stock and discards all carts and orders. This behavior is intentional and visible in the README.

## Frontend Structure

`dashboard-ui` remains React/Vite and separates responsibilities into focused components:

- `ProductFilters` owns the visitor's filter and sort controls.
- `ProductGrid` lays out the filtered catalog and its empty state.
- `ProductCard` displays illustration, name, category, package, price, stock, and add action.
- `CartPanel` renders the backend cart, quantity controls, removal actions, totals, and checkout entry.
- `CheckoutDialog` collects delivery and payment fields and submits checkout.
- `OrderSuccessDialog` renders the immutable successful-order response.

API access and cart-session recovery live outside visual components in a focused client module or hook. The browser keeps catalog, active filters, expanded backend cart, request states, and the most recent successful order in React state. Only `cartId` persists in `localStorage`.

## Catalog Filtering

The frontend loads all products once and applies filters locally:

- Keyword matching checks product name and category display name after trimming input and comparing case-insensitively.
- Category is single-select, with `全部` applying no category restriction.
- Minimum and maximum prices apply to the price of one fixed package and include boundary values.
- `仅看有货` retains only products whose stock is greater than zero.
- Sort choices are curated default order, price ascending, and price descending. Equal prices preserve catalog order.
- Active filters combine with logical AND.
- No results produce a dedicated empty state with a one-click clear-filters action.

Invalid or blank price bounds are treated as unset. If both valid bounds exist and minimum exceeds maximum, the UI displays a validation hint and does not apply that invalid range until corrected.

## Shopping and Checkout Interaction

On first load, the frontend requests the catalog and tries to restore the saved cart ID. It fetches that cart when present; an absent or invalid ID results in creation of a new cart. Catalog and cart failures have explicit retry states and never substitute mock success data.

Adding, replacing a quantity, or removing an item always calls the backend and replaces local cart state with the returned representation. Mutation controls are disabled while their request is pending to prevent duplicate operations. Product cards show `已售罄` at zero stock and disable their add action; low stock is displayed as `仅剩 N 份`.

Checkout requires recipient, mobile, address, and payment method. The frontend validates required fields and accepts an 11-digit mainland China mobile number before submission; the backend repeats the same essential validation. The submit button displays a pending state and cannot be activated twice.

After successful simulated payment, the cart becomes empty and an order-success dialog shows:

- `支付成功` status.
- Order number.
- Product names, packages, quantities, unit prices, and line totals.
- Total amount.
- Recipient, mobile, and address.
- Selected payment method.

Closing the confirmation returns to the catalog. No order-history navigation is offered.

## Responsive Visual Design

The desktop store uses the approved three-column layout: full filters on the left, product grid in the center, and a persistent cart on the right. On smaller screens, filters collapse into a compact control and the cart opens as a drawer from a sticky bottom entry.

The approved visual direction is a lively family-oriented illustration style: warm pink-orange and bright yellow accents, rounded cards, friendly typography, and a consistent bundled emoji/vector-like fruit language. It must not depend on an external image service. Focus indicators, semantic labels, sufficient contrast, keyboard-operable dialogs, and reduced-motion-friendly transitions are required.

## Testing

### Backend unit tests

Tests cover catalog output, cart creation and lookup, item replacement and removal, invalid quantities, backend total calculation, insufficient stock, checkout validation, successful stock deduction, cart clearing, immutable order snapshots, and concurrent attempts against limited inventory. Failure tests assert that checkout never partially deducts stock.

Existing health, unknown-path, method, graceful-server, and JSON response behavior remains covered.

### Frontend unit and component tests

Tests cover combined filters, inclusive price boundaries, stable price sorting, clear-filters behavior, currency formatting, form validation, API error mapping, cart restoration, invalid-cart recovery, item mutations, pending controls, mobile cart drawer, checkout submission, and the complete order-success presentation.

### Helm and browser verification

Existing `helm lint`, `helm template`, rollout, Gateway, HTTPRoute, health, and HTTP checks continue to pass. End-to-end browser verification performs this user path through Higress:

1. Load the store and filter the catalog.
2. Add multiple fruits and adjust a quantity.
3. Open checkout and enter delivery details.
4. Select one simulated payment method and submit once.
5. Verify paid status, order contents, total, and delivery information.
6. Verify the cart is empty and purchased stock has decreased.

## Deployment and Documentation

No new Helm release, namespace, route, registry, or top-level directory is introduced. The existing Dockerfiles and Helm charts package the changed application code. Deployment continues to use the component Makefiles and root workflow, including image rebuild, Helm upgrade, forced rollout for fixed local `:dev` tags, and readiness checks.

The README is updated to describe the store workflow, simulated payment limitations, PostgreSQL persistence, restart behavior, and how to run tests and verify one purchase through the existing local URLs.

## Completion Criteria

The work is complete when:

- The catalog contains exactly the specified 20 products and all approved filters work together.
- Anonymous cart operations are backend-authoritative and recover cleanly after an invalid stored cart ID.
- Checkout validates input, prevents overselling, atomically deducts stock, clears the cart, and returns a paid-order snapshot.
- Desktop and mobile layouts expose the approved filter, product, cart, checkout, and success flows.
- No real payment, login, order history, new namespace, or unrelated deployment topology is introduced.
- Frontend, backend, Helm, Kubernetes, Higress, and full browser-flow verification pass.
