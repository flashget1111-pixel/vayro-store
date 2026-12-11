# VAYRO — متجر تيشيرتات (المرحلة الأولى)

متجر إلكتروني عربي RTL كامل، شغّال فعلياً: واجهة متجر، سلة، طلب بالدفع عند الاستلام، مخزون بحركات، ولوحة تحكم إدارية.
المرحلة الأولى دي مبنية عشان تتشغّل وتتختبر، مش ماكيت.

> **اسم البراند:** `VAYRO` — بيتغيّر من مكان واحد: `BRAND_NAME` في `.env` (أو `src/config.js`).
> **بيانات المنتجات والأسعار والعملاء والطلبات الحالية تجريبية (Sample data)** وواضحة إنها تجريبية في الواجهة وفي لوحة التحكم.

---

## 1. التشغيل السريع

```bash
cp .env.example .env          # املا SESSION_SECRET و ADMIN_EMAIL و ADMIN_PASSWORD
npm ci
npm run reset                 # ينشئ قاعدة البيانات + بيانات تجريبية + حساب الأدمن
npm start                     # http://localhost:3000   |   لوحة التحكم: /admin
```

محتاج **Node.js 20+**. مفيش أي خدمة خارجية مطلوبة عشان تشغّل المشروع محلياً.

أوامر مفيدة:

| الأمر | وظيفته |
| --- | --- |
| `npm start` | تشغيل السيرفر |
| `npm run dev` | تشغيل مع إعادة التحميل التلقائي |
| `npm run migrate` | تطبيق ملفات الـ migration الجديدة فقط |
| `npm run seed` | إدخال البيانات التجريبية (لو الكتالوج فاضي) |
| `npm run reset` | مسح قاعدة البيانات وإعادة بنائها بالكامل (تطوير فقط) |
| `npm test` | اختبارات التدفقات الحقيقية (Node test runner) |
| `npm run images` | توليد صور المنتجات التجريبية (SVG) |

بيانات الدخول للوحة التحكم بتتحدد من `.env` وقت أول `seed` (`ADMIN_EMAIL` / `ADMIN_PASSWORD`)، والباسورد بيتخزن **مُشفّر بـ bcrypt** ومش موجود في الكود.

---

## 2. الـ Stack وليه

| الطبقة | الاختيار | السبب |
| --- | --- | --- |
| السيرفر | Node.js 22 + Express 4 | بسيط، مستقر، وكل حاجة فيه server-side. مفيش API منفصل مطلوب في المرحلة دي. |
| العرض | EJS + HTML من السيرفر | صفحات سريعة، SEO جاهز، وأقل نقاط فشل. مفيش hydration ولا build step. |
| قاعدة البيانات | SQLite (better-sqlite3) + WAL | ملف واحد، معاملات حقيقية، وقيود `CHECK` بتمنع المخزون السالب. كافية لمرحلة الإطلاق الأولى وبتتحول لـ PostgreSQL بعدين (تحت). |
| الستايل | CSS مكتوب بإيد + design tokens | هوية بصرية أصلية، وضع فاتح/غامق، RTL كامل، ومن غير قوالب جاهزة. |
| الأمان | helmet + CSP، CSRF لكل POST، bcrypt، rate limiting، zod | كل التحقق على السيرفر. |

البنية مقسومة: `routes` (HTTP) → `services` (منطق العمل والمعاملات) → `db` (SQL). مفيش SQL جوه الـ views ولا منطق عمل جوه الـ routes.

```
server.js               تشغيل + migrations
src/app.js              إعداد Express: security headers, sessions, CSRF, routes, error handler
src/config.js           كل الإعدادات والأسرار من البيئة (تفشل بسرعة في production لو ناقصة)
src/db/                 الاتصال، migrations، seed، بيانات تجريبية
src/services/           catalog, cart, coupons, shipping, checkout, orders, inventory, stats, audit, auth
src/routes/             storefront, cart, checkout, admin, admin-products
src/views/              صفحات المتجر + لوحة التحكم (EJS)
src/public/             CSS, JS, خطوط عربية محلية (woff2), صور المنتجات التجريبية
test/                   اختبارات التدفقات (browse → cart → checkout → admin)
scripts/                توليد الصور، سكربت الشاشات
```

---

## 3. إيه اللي شغّال فعلاً في المرحلة دي

**المتجر**
- صفحة رئيسية: أحدث المنتجات، الأكثر مبيعاً، العروض، تصنيفات، شريط شحن مجاني، نشرة بريدية (بتتخزن فعلاً في `newsletter_subscribers`).
- المتجر `/shop`: بحث بالاسم/الوصف/الكود، فلترة بالتصنيف والمقاس واللون والسعر والتوفر والخصم، ترتيب (أحدث/الأكثر مبيعاً/السعر)، ترقيم صفحات.
- صفحة المنتج: معرض صور، اختيار اللون ثم المقاس، المخزون الحقيقي لكل (لون × مقاس)، تعطيل المقاسات الخالصة، جدول مقاسات، منتجات مشابهة.
- السلة: إضافة/تعديل كمية/حذف، كوبونات، الاحتفاظ بالسلة بين الزيارات (sessions في قاعدة البيانات)، تنبيه لو المخزون اتغيّر.
- الدفع `/checkout`: بيانات التوصيل + المحافظة (بتحدد الشحن) + **الدفع عند الاستلام فقط**، تحقق كامل من المدخلات، وصفحة تأكيد برقم طلب.

**الطلب والمخزون**
- إنشاء الطلب وتخفيض المخزون **داخل معاملة واحدة** (`BEGIN IMMEDIATE`) مع `UPDATE ... WHERE stock >= ?` — آخر قطعة مستحيل تتباع لعميلين.
- كل حركة مخزون بتتسجل في `inventory_movements` (طلب / إلغاء / تعديل يدوي / بضاعة أول المدة).
- إلغاء أو رفض الطلب بيرجّع الكميات تلقائياً؛ إعادة تنشيطه بتخصمها تاني مع رفض العملية لو المخزون مش كافي.
- `delivered` بيعلّم الدفع كـ «مدفوع» تلقائياً (COD).

**لوحة التحكم** `/admin`
- دخول آمن (bcrypt، rate limit 8 محاولات/15 دقيقة لكل IP+بريد، تسجيل كل محاولة).
- نظرة عامة: مبيعات، عدد طلبات، متوسط الطلب، عملاء، مبيعات آخر ١٤ يوم، الأكثر مبيعاً، مخزون قارب يخلص، آخر العمليات.
- منتجات: إضافة/تعديل/أرشفة/حذف، رفع صور متعددة (JPG/PNG/WebP/AVIF بحد ٤ ميجا)، تعديل مخزون وسعر كل مقاس على حدة.
- طلبات: بحث برقم الطلب/الاسم/الموبايل، تفاصيل، تغيير الحالة، رقم تتبع، ملاحظات داخلية، فاتورة للطباعة.
- عملاء، كوبونات (إنشاء/إيقاف)، مخزون، سجل عمليات (audit log).

**الأمان**
- باسوردات مُشفّرة (bcrypt, cost 12) — لا أسرار ولا باسوردات في الكود.
- صلاحيات على السيرفر (`requireAdmin`) — مش إخفاء أزرار.
- CSRF token مربوط بالجلسة على كل POST، مع رفض 403.
- Rate limiting على الدخول والدفع وعمليات الإدارة.
- تحقق من كل المدخلات بـ zod + استعلامات مُعاملة (parameterized) + escaping في EJS.
- رفع ملفات: نوع MIME مسموح، حجم محدود، أسماء عشوائية، `nosniff`.
- Helmet + CSP (مفيش سكربت inline)، كوكيز `httpOnly` + `sameSite=lax` + `secure` في production.
- أخطاء المستخدم عامة؛ التفاصيل في اللوج بس.

**الواجهة**
- عربي RTL كامل، خطوط عربية محلية (Cairo + IBM Plex Sans Arabic) من غير CDN.
- وضع فاتح/غامق، متجاوب على الموبايل والتابلت، أزرار كبيرة، صور lazy.
- SEO: عناوين ووصف لكل صفحة، `sitemap.xml`، `robots.txt`، صفحة 404.

---

## 4. إيه اللي **مش** مبني في المرحلة دي (بصراحة)

| الحاجة | الحالة |
| --- | --- |
| الدفع بالكارت / المحافظ الإلكترونية | **مش مفعّل.** مفيش بوابة وهمية. الخيار ظاهر في صفحة الدفع معلّم «قريباً»، وطبقة الدفع مفصولة عشان Paymob أو غيره يتربط لاحقاً. |
| حسابات العملاء (تسجيل/دخول/مفضلة/عناوين محفوظة) | مش مبنية. كل طلب بينشئ/بيحدّث عميل برقم الموبايل. جداول `customers` و`addresses` جاهزة. |
| استعادة كلمة المرور / تفعيل الإيميل | مش مبنية (محتاجة مزود إيميل). |
| تقييمات العملاء | مش مبنية. عمداً مفيش آراء وهمية على الصفحة الرئيسية. |
| تعدد اللغات (إنجليزي) | مش مبني. النصوص في الـ views وممكن تتحول لملفات i18n. |
| تصدير Excel/PDF للتقارير، تعديل محتوى الصفحة من اللوحة، إدارة البانرات | مش مبني في المرحلة دي. |
| الدفع/الشحن الفعلي مع شركة شحن | مش مربوط. رقم التتبع بيتسجل يدوياً. |
| النسخ الاحتياطي التلقائي | مش مبني — SQLite ملف واحد، `sqlite3 .backup` كافي مؤقتاً (تحت). |

---

## 5. الاختبارات

```bash
npm test
```

١٣ اختبار على السيرفر الحقيقي (مش mocks) بيغطّوا: عرض المتجر والفلترة، إضافة/تعديل/حذف في السلة، رفض كمية أكبر من المخزون، رفض POST من غير CSRF، الكوبون الصالح والمنتهي، إنشاء طلب فعلي مع خصم المخزون وحركة المخزون، رفض رقم موبايل غلط، **منع بيع آخر قطعة لعميلين**، حماية لوحة التحكم + الـ rate limit، تغيير الحالة مع إرجاع المخزون، وتعديل المخزون مع audit log.

---

## 6. النشر (Production) — قبل الإطلاق

1. `NODE_ENV=production` + `SESSION_SECRET` عشوائي ٤٨ بايت + `APP_URL` بالدومين.
2. HTTPS إجباري (nginx/Caddy reverse proxy) و`TRUST_PROXY=1`.
3. باسورد أدمن قوي (١٢+ حرف) قبل أول `seed`، وبعدها غيّره من قاعدة البيانات.
4. نسخ احتياطي دوري: `sqlite3 data/store.db ".backup 'backup.db'"` كل يوم (cron) + نسخة خارج السيرفر.
5. لوج السيرفر (stdout) متجمّع، ومفيش `console.log` للأسرار.
6. **متحاولش تبيع قبل** ما تجرب الطلب الحقيقي، الشحن، والإلغاء.

### التحويل لـ PostgreSQL لاحقاً
كل SQL مكتوب في `src/db/migrations/*.sql` و`src/services/*` بأسلوب قريب من Postgres:
`INTEGER PRIMARY KEY` → `GENERATED ALWAYS AS IDENTITY`، `datetime('now')` → `now()`، والتاريخ كنص ISO.
نقطة التبديل محصورة في `src/db/index.js` (فتح الاتصال و`transaction`) + استبدال `better-sqlite3` بـ `pg`. الـ services مش هتتغير كتير.

---

## 7. ملاحظات

- كل الصور في `src/public/img/products` رسومات SVG مولّدة (`npm run images`) كبديل مؤقت للتصوير الحقيقي — تتغيّر من لوحة التحكم.
- النشرة البريدية بتخزن الإيميل بس؛ مفيش إرسال فعلي لحد ما مزود إيميل يتربط.
- أي بيانات ظاهرة دلوقتي (منتجات، أسعار، عملاء، طلبات) تجريبية ومكتوب عليها كده.

## Manual transfer payments (InstaPay / mobile wallet)

Checkout offers COD, InstaPay transfer and wallet transfer (Vodafone/Etisalat/Orange/WE Cash). This is a manual flow, not a payment provider: nothing is confirmed automatically.

- Destinations (InstaPay address, wallet number, account name) are set in Admin > إعدادات الدفع (`/admin/settings`). A method stays disabled at checkout until its destination and account name are filled. A saved order keeps the destination recorded at checkout.
- Customer enters sender name/number, optional reference and optional screenshot (JPG/PNG/WebP/AVIF, size-capped, stored in `data/transfer-proofs/` by default, accessible only to signed-in admins).
- Such orders start as `awaiting_transfer`. Stock is held. Only an admin can move them to confirmed or rejected; both are audited with admin and time. Rejection returns the stock.
- Card payment is still not built. A fresh database has no transfer destinations. The screenshots use temporary demo destinations. Set verified store-owned details before enabling transfer on a real shop.
- Tests: `npm test` runs 58 tests (13 flow, 5 transfer, 26 security, 14 two-factor).


## Security notes (what is tested and what is not)

`test/security.test.js` runs attacks against the real server: order-number/phone enumeration, order IDOR, tracking brute force, price/total/status tampering through hidden fields, quantity abuse, every admin route unauthenticated (routes are discovered from the router, so a new unguarded admin route fails the test), login brute force and account lockout, session fixation, disguised or oversize receipt uploads, private receipt storage, XSS in customer text and product descriptions, SQL injection strings, headers, error leakage, open redirect, mass assignment.

Behaviour worth knowing:
- Order numbers are random (`VY-XXXX-XXXX`). A customer needs the number AND the phone used on the order; failures look identical; limits are 10 failed lookups per IP and 5 per order number per 15 minutes.
- Admin login: 8 failures per IP+email per 15 minutes, plus an account lock after 10 failures from any IPs (the lock can be used to annoy the owner for 15 minutes; that is the trade-off).
- Uploads are checked by file content (JPG/PNG/WebP/AVIF only), 4 MB cap. Receipts are in `data/transfer-proofs/`, never served publicly.
- In production the session cookie is `__Host-` prefixed, Secure and HttpOnly; HSTS is on. This needs HTTPS and `TRUST_PROXY=1` behind a proxy.

Not covered: no external penetration test, no dependency/CVE monitoring beyond `npm audit` at build time, no malware scanning of uploads, no 2FA for admin, a single admin role, no WAF/DDoS protection, in-memory rate limits (reset on restart, per process), SQLite file and backups depend on server hygiene. Do not treat this as a security certification.


## Admin two-factor authentication (TOTP)

- Every admin must use an authenticator app (any RFC 6238 app). The password alone never opens an admin session: it only starts a 10-minute pending step.
- First login after the upgrade (or after a reset) forces enrolment: QR code or manual key, confirm with a first code, then 10 one-time recovery codes are shown once.
- Codes are accepted once per 30-second step (replay and older steps are refused), with one step of clock drift allowed.
- Wrong codes: 5 per pending login, 10 per IP per 15 minutes, and the account locks for 15 minutes after 10 failures from anywhere (recovery codes are locked too).
- The TOTP seed is encrypted at rest (AES-256-GCM, key derived from `SESSION_SECRET`, or `APP_ENCRYPTION_KEY` if set). Changing that key makes stored seeds unreadable: run the reset below for each admin. Recovery codes are stored hashed.
- Admin > الأمان shows remaining recovery codes and makes a new set (needs a current code).
- Lost phone and no recovery codes: on the server run `npm run admin:reset-2fa -- owner@example.com`; they must enrol again at next login.
- Not covered: no hardware keys/WebAuthn, no SMS, one account per person is up to you.

## Temporary preview

`PREVIEW_BANNER=1` adds a red demo banner and a noindex header. Use it only with a separate database holding sample data.
