/** Demo catalog. Prices are in rupees here for readability and converted to paise when seeded. */

export interface SeedCategory {
  slug: string;
  name: string;
  parent?: string;
}

export interface SeedProduct {
  sku: string;
  name: string;
  description: string;
  category: string;
  rupees: number;
  stock: number;
}

export const SEED_CATEGORIES: readonly SeedCategory[] = [
  { slug: 'electronics', name: 'Electronics' },
  { slug: 'mobiles', name: 'Mobiles', parent: 'electronics' },
  { slug: 'audio', name: 'Audio', parent: 'electronics' },
  { slug: 'fashion', name: 'Fashion' },
  { slug: 'footwear', name: 'Footwear', parent: 'fashion' },
  { slug: 'mens-wear', name: "Men's Wear", parent: 'fashion' },
  { slug: 'home-kitchen', name: 'Home & Kitchen' },
  { slug: 'books', name: 'Books' },
  { slug: 'sports', name: 'Sports & Fitness' },
];

export const SEED_PRODUCTS: readonly SeedProduct[] = [
  { sku: 'MOB-NOVA-128', name: 'Nova X1 Smartphone 128GB', description: '6.5 inch AMOLED display, 50MP camera, 5000mAh battery, 5G ready.', category: 'mobiles', rupees: 18999, stock: 40 },
  { sku: 'MOB-NOVA-256', name: 'Nova X1 Pro Smartphone 256GB', description: '6.7 inch AMOLED 120Hz display, 108MP camera, fast charging.', category: 'mobiles', rupees: 27999, stock: 25 },
  { sku: 'MOB-LITE-64', name: 'Lite A5 Smartphone 64GB', description: 'Budget friendly phone with a 6.1 inch display and all day battery.', category: 'mobiles', rupees: 8499, stock: 60 },
  { sku: 'AUD-BUDS-01', name: 'AirPulse Wireless Earbuds', description: 'Bluetooth 5.3 earbuds with noise cancellation and 24 hour battery case.', category: 'audio', rupees: 2499, stock: 100 },
  { sku: 'AUD-HEAD-02', name: 'StudioMax Over-Ear Headphones', description: 'Comfortable over-ear headphones with deep bass and a detachable cable.', category: 'audio', rupees: 3999, stock: 35 },
  { sku: 'AUD-SPK-03', name: 'BoomBox Portable Bluetooth Speaker', description: 'Waterproof speaker with 12 hour playtime and powerful sound.', category: 'audio', rupees: 1799, stock: 70 },
  { sku: 'ELE-LAP-15', name: 'Zenith 15 Laptop i5 16GB 512GB', description: '15.6 inch full HD laptop with a fast SSD, backlit keyboard and 8 hour battery.', category: 'electronics', rupees: 52999, stock: 12 },
  { sku: 'ELE-WATCH-1', name: 'FitBand Smart Watch', description: 'Heart rate, sleep and step tracking with a bright always-on display.', category: 'electronics', rupees: 3299, stock: 50 },
  { sku: 'ELE-CHRG-20', name: '20W Fast Charger with Cable', description: 'Compact USB-C fast charger with a 1 metre braided cable.', category: 'electronics', rupees: 699, stock: 200 },
  { sku: 'FTW-RUN-01', name: 'SwiftRun Running Shoes', description: 'Lightweight breathable running shoes with cushioned sole for daily runs.', category: 'footwear', rupees: 2999, stock: 45 },
  { sku: 'FTW-RUN-02', name: 'TrailBlazer Trail Running Shoes', description: 'Grippy outsole and reinforced toe for rough trails.', category: 'footwear', rupees: 3799, stock: 20 },
  { sku: 'FTW-CAS-03', name: 'Urban Canvas Sneakers', description: 'Everyday canvas sneakers in a classic low-top style.', category: 'footwear', rupees: 1499, stock: 80 },
  { sku: 'FTW-SND-04', name: 'ComfortStride Sandals', description: 'Soft footbed sandals with adjustable straps.', category: 'footwear', rupees: 899, stock: 90 },
  { sku: 'MEN-TEE-01', name: 'Essential Cotton T-Shirt', description: '100 percent cotton round neck t-shirt, regular fit.', category: 'mens-wear', rupees: 499, stock: 300 },
  { sku: 'MEN-JNS-02', name: 'Classic Slim Fit Jeans', description: 'Stretch denim jeans with a slim fit and five pockets.', category: 'mens-wear', rupees: 1599, stock: 75 },
  { sku: 'MEN-JKT-03', name: 'Windcheater Jacket', description: 'Water resistant lightweight jacket with a packable hood.', category: 'mens-wear', rupees: 2299, stock: 30 },
  { sku: 'HOM-KET-01', name: 'SteelPro Electric Kettle 1.8L', description: 'Stainless steel kettle with auto shut-off and boil-dry protection.', category: 'home-kitchen', rupees: 1199, stock: 65 },
  { sku: 'HOM-MIX-02', name: 'PowerBlend Mixer Grinder 750W', description: 'Three jars, three speeds, sturdy motor for Indian cooking.', category: 'home-kitchen', rupees: 3499, stock: 28 },
  { sku: 'HOM-PAN-03', name: 'NonStick Cookware Set 3 Piece', description: 'Induction friendly non-stick frying pan, tawa and kadhai.', category: 'home-kitchen', rupees: 2599, stock: 40 },
  { sku: 'HOM-BOT-04', name: 'Insulated Steel Water Bottle 1L', description: 'Keeps drinks cold for 24 hours or hot for 12 hours.', category: 'home-kitchen', rupees: 799, stock: 150 },
  { sku: 'BOK-GO-01', name: 'Learning Go Programming', description: 'A practical guide to building reliable software with Go.', category: 'books', rupees: 649, stock: 120 },
  { sku: 'BOK-SQL-02', name: 'PostgreSQL in Practice', description: 'Schema design, indexing and query tuning explained with real examples.', category: 'books', rupees: 749, stock: 90 },
  { sku: 'BOK-SRE-03', name: 'Reliable Systems Handbook', description: 'Monitoring, incident response and capacity planning for modern services.', category: 'books', rupees: 899, stock: 60 },
  { sku: 'BOK-NOV-04', name: 'The River Garden (Novel)', description: 'A heartwarming novel about family, memory and a small town by the river.', category: 'books', rupees: 349, stock: 200 },
  { sku: 'SPT-YOG-01', name: 'GripFlex Yoga Mat 6mm', description: 'Anti-slip yoga mat with carrying strap.', category: 'sports', rupees: 899, stock: 110 },
  { sku: 'SPT-DMB-02', name: 'Adjustable Dumbbell Set 20kg', description: 'Adjustable plates and a secure collar for home workouts.', category: 'sports', rupees: 3299, stock: 18 },
  { sku: 'SPT-BAT-03', name: 'ProStrike Cricket Bat', description: 'Kashmir willow bat with a comfortable grip.', category: 'sports', rupees: 1899, stock: 22 },
  { sku: 'SPT-BOT-04', name: 'Skipping Rope Speed Jump', description: 'Adjustable speed rope with ball bearings.', category: 'sports', rupees: 299, stock: 250 },
  { sku: 'SPT-LAST-05', name: 'Limited Edition Football (Last Units)', description: 'Signed collector football. Only a few left, ideal for testing last-item protection.', category: 'sports', rupees: 4999, stock: 2 },
];

export const SEED_COUPONS = [
  { code: 'WELCOME10', description: '10% off, up to ₹500, on orders above ₹999', type: 'percent', value: 10, maxDiscountPaise: 50_000, minOrderPaise: 99_900, usageLimit: null, perUserLimit: 1 },
  { code: 'FLAT200', description: '₹200 off orders above ₹1,500', type: 'fixed', value: 20_000, maxDiscountPaise: null, minOrderPaise: 150_000, usageLimit: 1_000, perUserLimit: 3 },
] as const;
