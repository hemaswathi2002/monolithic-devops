import { z } from 'zod';

export const MAX_QUANTITY_PER_ITEM = 10;
export const MAX_DISTINCT_ITEMS = 50;

const Quantity = z.int().min(1).max(MAX_QUANTITY_PER_ITEM);

export const AddItemBodySchema = z.object({ productId: z.uuid(), quantity: Quantity.default(1) });
export const SetQuantityBodySchema = z.object({ quantity: Quantity });
export const ItemParamsSchema = z.object({ productId: z.uuid() });
export const CouponBodySchema = z.object({ code: z.string().trim().min(1).max(32) });
export const MergeBodySchema = z.object({ guestToken: z.string().min(20).max(200) });

export const CartLineSchema = z.object({
  productId: z.uuid(),
  sku: z.string(),
  slug: z.string(),
  name: z.string(),
  imageUrl: z.string().nullable(),
  /** Live price in paise. */
  unitPricePaise: z.int(),
  quantity: z.int(),
  lineTotalPaise: z.int(),
  /** Units that can be bought right now. */
  available: z.int(),
  /** ok | insufficient_stock | out_of_stock | unavailable (product removed or inactive) */
  status: z.enum(['ok', 'insufficient_stock', 'out_of_stock', 'unavailable']),
});

export const CartViewSchema = z
  .object({
    items: z.array(CartLineSchema),
    itemCount: z.int(),
    subtotalPaise: z.int(),
    discountPaise: z.int(),
    totalPaise: z.int(),
    coupon: z.object({ code: z.string(), discountPaise: z.int(), error: z.string().nullable() }).nullable(),
    /** False when the cart is empty or a line cannot be bought as is. */
    canCheckout: z.boolean(),
    /** Present only when this request created a new guest cart. Send it back as X-Cart-Token. */
    guestToken: z.string().optional(),
  })
  .meta({ id: 'Cart' });

export const WishlistItemSchema = z
  .object({
    productId: z.uuid(),
    slug: z.string(),
    name: z.string(),
    imageUrl: z.string().nullable(),
    pricePaise: z.int(),
    inStock: z.boolean(),
    addedAt: z.string(),
  })
  .meta({ id: 'WishlistItem' });

export type CartView = z.infer<typeof CartViewSchema>;
export type CartLine = z.infer<typeof CartLineSchema>;
export type WishlistItem = z.infer<typeof WishlistItemSchema>;
