# Phase 1 manual journey checklist

Run this once after `docker compose up --build` to confirm the exit gate: **"the full journey works locally and tests pass"**.
Frontend: `http://localhost:${FRONTEND_PORT}` (default 5173). Demo accounts: the `SEED_*` values in your `.env`.

Tick each box. Anything that does not behave as written is a bug: note the step and the request id shown in the error.

## 1. Browse and search (no login)
- [ ] **Shop** shows products with prices in ₹ and "In stock" / "Only N left".
- [ ] Search `running` shows running shoes. Search `runn` also works (word prefix).
- [ ] Choose category **Electronics**: it also shows phones and audio. Sort by price both ways.
- [ ] Set min `1000` and max `3000`: only products in that range appear. **Clear filters** resets.
- [ ] Open a product: description, stock and **Add to cart** work.
- [ ] "Limited Edition Football (Last Units)" shows "Only 2 left".

## 2. Guest cart
- [ ] Add 2 products as a guest. The header cart badge shows the item count.
- [ ] Reload the page: the cart is still there.
- [ ] Change a quantity and remove an item. Totals update. Quantity cannot exceed 10.
- [ ] Apply coupon `WELCOME10` (needs ₹999+): the discount appears. Remove it.
- [ ] Click **Sign in to check out**.

## 3. Account
- [ ] **Create account** with a new email (password: 10+ characters, a letter and a number). A weak password is refused with a clear message.
- [ ] Your guest cart is still there after signing in (it was merged).
- [ ] **Account -> Addresses**: add an address (it becomes the default), add a second, set it as default, edit and delete one.
- [ ] Reload: you are still signed in. **Sign out** works, and **Orders** is no longer in the menu.
- [ ] Sign in with the **wrong password** 6 times: you are told to wait.

## 4. Checkout and payment
- [ ] **Proceed to checkout**: pick an address, review the totals (they match the cart).
- [ ] **Place order**: you land on the order page with status **Awaiting payment** and a 10 minute countdown.
- [ ] Double-click **Place order** quickly on a new cart: only **one** order appears in **Orders**.
- [ ] On the order page choose **Simulate a failed payment**: status becomes **Payment failed**, and your cart is still full.
- [ ] Check out again and choose **Pay (success)**: status becomes **Paid**, and the cart is now empty.
- [ ] While an order is awaiting payment, add another product to the cart, then pay: only the paid items leave the cart.
- [ ] The product's stock went down by the quantity bought.

## 5. Order lifecycle (customer)
- [ ] An unpaid order: **Cancel order** works, and its stock returns to the shop.
- [ ] A paid order: **Cancel order** works while it is paid or packed, and the payment shows **refunded**.
- [ ] Leave an order unpaid for the countdown (or use `RESERVATION_TTL_SECONDS=30` in `.env`): it is cancelled by itself.

## 6. Admin (sign in as the seeded admin)
- [ ] The **Admin** menu appears. A customer cannot open `/admin` (shows "Admins only").
- [ ] **Orders**: open a paid order. Buttons offer **Mark as packed**, then **shipped**, then **delivered**. There is no way to mark an order paid.
- [ ] **Products**: change a price, hide a product (it disappears from the shop), create a new product with opening stock.
- [ ] **Inventory**: adjust stock with a reason. Removing more than is available is refused.
- [ ] **Coupons**: create a coupon, disable it.
- [ ] **Audit log**: the price change, stock change, coupon change and order status changes are listed with who did them.
- [ ] **Notifications**: events for the orders show as **sent** after a few seconds.

## 7. Returns
- [ ] As the customer, open a **delivered** order: **Return this order** with a reason.
- [ ] As admin: **Approve return**, **Mark return received**, **Refund and restock**.
- [ ] Customer order page shows the return and **Refunded**. Product stock goes up only after the refund step.
- [ ] A second order: admin rejects the return (a reason is required); the order stays rejected.

## 8. Attack labs (also automated, see `backend/test/labs.int.test.ts`)
- [ ] **Double checkout:** repeat a checkout request with the same `Idempotency-Key` (Swagger UI at `/docs`): the same order comes back.
- [ ] **Last-item race:** `npm run test:int -- labs` passes (15 buyers, one unit, one winner).
- [ ] **Invalid status jump:** in Swagger, `POST /admin/orders/{id}/status` with `shipped` on an unpaid order returns **409**.

## 9. Health and failure
- [ ] `/api/v1/health/ready` is `ready`. `docker compose stop redis`: the shop still works (slower), login still works, readiness reports Redis down.
- [ ] `docker compose stop postgres`: readiness fails with 503. After `start`, everything recovers on its own.
