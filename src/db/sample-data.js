'use strict';
/**
 * SAMPLE DATA - clearly fake, for development and demos only.
 * Product names, prices, stock, customers and orders below are placeholders.
 * Replace them from the admin dashboard before going live.
 */
const categories = [
  { slug: 'oversize', name: 'تيشيرتات أوفرسايز', description: 'قصّة واسعة، قطن تقيل، ساقطة على الكتف.', sort: 1 },
  { slug: 'classic', name: 'تيشيرتات كلاسيك', description: 'قصّة مضبوطة تنفع كل يوم.', sort: 2 },
  { slug: 'graphic', name: 'تيشيرتات مطبوعة', description: 'طبقات ورسومات محدودة العدد.', sort: 3 },
];

const colors = [
  { slug: 'black', name: 'أسود', hex: '#131313' },
  { slug: 'offwhite', name: 'أوف وايت', hex: '#EFE9DE' },
  { slug: 'white', name: 'أبيض', hex: '#FAFAF8' },
  { slug: 'grey', name: 'رمادي', hex: '#8C8E92' },
  { slug: 'navy', name: 'كحلي', hex: '#1D2643' },
  { slug: 'beige', name: 'بيج', hex: '#D8C6AB' },
  { slug: 'olive', name: 'أخضر زيتي', hex: '#4B5A3B' },
  { slug: 'sky', name: 'أزرق فاتح', hex: '#A8C3D7' },
];

const sizes = [
  { code: 'S', label: 'S', sort: 1, chest: '96 سم' },
  { code: 'M', label: 'M', sort: 2, chest: '102 سم' },
  { code: 'L', label: 'L', sort: 3, chest: '108 سم' },
  { code: 'XL', label: 'XL', sort: 4, chest: '114 سم' },
  { code: 'XXL', label: 'XXL', sort: 5, chest: '120 سم' },
];

const products = [
  {
    slug: 'oversize-satar', sku: 'VY-OVR-001', category: 'oversize',
    name: 'تيشيرت أوفرسايز «سَطر»', price: 49900, sale: 39900, featured: true,
    material: 'قطن مصري 100% - 240 جرام',
    description:
      'قصّة أوفرسايز واسعة من قطن مصري تقيل، طبعة «سَطر» على الصدر بخط عربي حديث.\nالكُمّ ساقط والطول مناسب مع بنطلون واسع أو جينز. الغسيل على ٣٠ درجة والمكواة من على الوش.',
    colors: ['black', 'offwhite'],
    stock: {
      black: { S: 8, M: 12, L: 9, XL: 5, XXL: 0 },
      offwhite: { S: 4, M: 7, L: 6, XL: 2, XXL: 3 },
    },
    design: { kind: 'wordmark', text: 'سَطر', ink: '#C6F24E' },
  },
  {
    slug: 'classic-cotton', sku: 'VY-CLS-002', category: 'classic',
    name: 'تيشيرت كلاسيك قطن مصري', price: 34900, sale: null, featured: false,
    material: 'قطن مصري 100% - 180 جرام',
    description:
      'التيشيرت الأساسي: قصّة مضبوطة، رقبة دائرية مقواة، قطن ناعم مايلمّش بعد الغسيل.\nمتوفر بالأبيض والكحلي، ومقاساته حقيقية فخد مقاسك المعتاد.',
    colors: ['white', 'navy'],
    stock: {
      white: { S: 15, M: 20, L: 18, XL: 10, XXL: 6 },
      navy: { S: 6, M: 9, L: 7, XL: 4, XXL: 2 },
    },
    design: { kind: 'chest', text: 'VAYRO', ink: '#1D2643' },
  },
  {
    slug: 'cairo-24', sku: 'VY-GRF-003', category: 'graphic',
    name: 'تيشيرت مطبوع «القاهرة ٢٤»', price: 44900, sale: null, featured: true,
    material: 'قطن مصري 100% - 200 جرام',
    description:
      'طبعة «القاهرة ٢٤» بحبر مائي على قطن متوسط الوزن، مرسومة بخطوط المدينة.\nإصدار محدود، مش هيتعاد طبعه بنفس اللون.',
    colors: ['black', 'navy'],
    stock: {
      black: { S: 3, M: 5, L: 4, XL: 1, XXL: 0 },
      navy: { S: 2, M: 4, L: 3, XL: 2, XXL: 1 },
    },
    design: { kind: 'cairo', text: '٢٤', ink: '#F0EAE0' },
  },
  {
    slug: 'oversize-mawga', sku: 'VY-OVR-004', category: 'oversize',
    name: 'تيشيرت أوفرسايز «موجة»', price: 52900, sale: null, featured: false,
    material: 'قطن مصري 100% - 260 جرام',
    description:
      'تيشيرت تقيل شوية بطبعة موجة على الظهر، مناسب للشتا وللطلعات.\nاللون البيج دافي والزيتي غامق، والاتنين بيقعدوا مع أي حاجة.',
    colors: ['beige', 'olive'],
    stock: {
      beige: { S: 5, M: 6, L: 4, XL: 2, XXL: 1 },
      olive: { S: 4, M: 8, L: 5, XL: 3, XXL: 2 },
    },
    design: { kind: 'wave', text: 'موجة', ink: '#1D2643' },
  },
  {
    slug: 'khat-arabi', sku: 'VY-GRF-005', category: 'graphic',
    name: 'تيشيرت «حبر» بخط عربي', price: 39900, sale: null, featured: true,
    material: 'قطن مصري 100% - 200 جرام',
    description:
      'كلمة «حبر» بخط عربي حر على الصدر، مطبوعة سيلك سكرين.\nالطبعة ناعمة على الوش ومش حاسس بيها من جوه.',
    colors: ['offwhite', 'black'],
    stock: {
      offwhite: { S: 7, M: 10, L: 8, XL: 5, XXL: 3 },
      black: { S: 5, M: 6, L: 4, XL: 2, XXL: 1 },
    },
    design: { kind: 'calligraphy', text: 'حبر', ink: '#131313' },
  },
  {
    slug: 'boxy-nagma', sku: 'VY-CLS-006', category: 'classic',
    name: 'تيشيرت بوكس فيت «نجمة»', price: 37900, sale: 29900, featured: false,
    material: 'قطن مصري 100% - 190 جرام',
    description:
      'بوكس فيت قصير شوية وواسع، بنجمة صغيرة على الصدر الشمال.\nمناسب لو بتحب القصّات القصيرة مع بنطلون واسع.',
    colors: ['navy', 'white'],
    stock: {
      navy: { S: 9, M: 11, L: 7, XL: 3, XXL: 2 },
      white: { S: 6, M: 8, L: 5, XL: 4, XXL: 1 },
    },
    design: { kind: 'star', text: 'VAYRO', ink: '#C6F24E' },
  },
  {
    slug: 'summer-light', sku: 'VY-CLS-007', category: 'classic',
    name: 'تيشيرت صيف خفيف', price: 32900, sale: null, featured: false,
    material: 'قطن مصري 100% - 150 جرام',
    description:
      'أخف تيشيرت عندنا، قطن رفيع بيتنفّس في عز الحر.\nاللون الأزرق الفاتح شفاف شوية، فخده على أساس كده.',
    colors: ['sky', 'white'],
    stock: {
      sky: { S: 10, M: 14, L: 9, XL: 6, XXL: 4 },
      white: { S: 12, M: 16, L: 12, XL: 8, XXL: 5 },
    },
    design: { kind: 'sun', text: 'صيف', ink: '#1D2643' },
  },
  {
    slug: 'oversize-nass', sku: 'VY-OVR-008', category: 'oversize',
    name: 'تيشيرت أوفرسايز «نص»', price: 45900, sale: null, featured: false,
    material: 'قطن مصري 100% - 240 جرام',
    description:
      'طبعة «نص» كبيرة على الظهر، وقصّة أوفرسايز واسعة.\nالرمادي مزيّن شوية، والأسود غامق وثابت بعد الغسيل.',
    colors: ['grey', 'black'],
    stock: {
      grey: { S: 4, M: 7, L: 5, XL: 3, XXL: 1 },
      black: { S: 6, M: 9, L: 6, XL: 4, XXL: 2 },
    },
    design: { kind: 'bigtext', text: 'نص', ink: '#EFE9DE' },
  },
];

const coupons = [
  { code: 'VAYRO10', type: 'percent', value: 10, min_subtotal: 50000, max_uses: 200, is_active: 1 },
  { code: 'WELCOME50', type: 'fixed', value: 5000, min_subtotal: 40000, max_uses: 500, is_active: 1 },
  { code: 'EXPIRED10', type: 'percent', value: 10, min_subtotal: 0, max_uses: 50, is_active: 1, ends_at: '2025-01-01T00:00:00.000Z' },
];

const shippingZones = [
  ['القاهرة', 4500, 2, 3], ['الجيزة', 5000, 2, 3], ['الإسكندرية', 5500, 2, 4],
  ['القليوبية', 5000, 2, 4], ['الدقهلية', 6000, 3, 4], ['الشرقية', 6000, 3, 4],
  ['الغربية', 6000, 3, 4], ['المنوفية', 6000, 3, 4], ['البحيرة', 6500, 3, 5],
  ['كفر الشيخ', 6500, 3, 5], ['دمياط', 6500, 3, 5], ['بورسعيد', 6500, 3, 5],
  ['الإسماعيلية', 6500, 3, 5], ['السويس', 6500, 3, 5], ['الفيوم', 7000, 3, 5],
  ['بني سويف', 7000, 3, 5], ['المنيا', 7500, 4, 6], ['أسيوط', 7500, 4, 6],
  ['سوهاج', 8000, 4, 6], ['قنا', 8500, 4, 7], ['الأقصر', 8500, 4, 7],
  ['أسوان', 9000, 5, 7], ['البحر الأحمر', 9000, 5, 7], ['الوادي الجديد', 9500, 5, 8],
  ['مطروح', 9000, 4, 7], ['شمال سيناء', 9500, 5, 8], ['جنوب سيناء', 9500, 5, 8],
];

const sampleCustomers = [
  { name: 'عميل تجريبي - أحمد', phone: '01000000001', email: 'sample1@example.com',
    governorate: 'القاهرة', city: 'مدينة نصر', street: 'شارع عباس العقاد', building: '١٢' },
  { name: 'عميل تجريبي - منى', phone: '01000000002', email: 'sample2@example.com',
    governorate: 'الجيزة', city: 'الدقي', street: 'شارع التحرير', building: '٤٥' },
  { name: 'عميل تجريبي - كريم', phone: '01000000003', email: null,
    governorate: 'الإسكندرية', city: 'سموحة', street: 'شارع فوزي معاذ', building: '٧' },
];

module.exports = { categories, colors, sizes, products, coupons, shippingZones, sampleCustomers };
