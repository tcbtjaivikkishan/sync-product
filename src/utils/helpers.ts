// ─── Shared utility functions ───────────────────────────────────────────────
// Ported from the NestJS product-sync.service.ts for standalone Lambda use.

export interface ZohoItem {
  item_id: string;
  group_id?: string;
  group_name?: string;
  name: string;
  description?: string;
  sku?: string;
  status: 'active' | 'inactive';
  rate: number;
  stock_on_hand?: number;
  available_stock?: number;
  actual_available_stock?: number;
  category_id?: string;
  category_name?: string;
  brand?: string;
  manufacturer?: string;
  hsn_or_sac?: string;
  product_type?: string;
  item_type?: string;
  track_inventory?: boolean;
  is_taxable?: boolean;

  weight?: number | string;
  weight_unit?: string;
  length?: number | string;
  width?: number | string;
  height?: number | string;
  dimension_unit?: string;
  dimensions_with_unit?: string;
  weight_with_unit?: string;

  image_name?: string;
  image_type?: string;
  image_document_id?: string;

  attribute_name1?: string;
  attribute_name2?: string;
  attribute_name3?: string;
  attribute_option_name1?: string;
  attribute_option_name2?: string;
  attribute_option_name3?: string;
}

export interface ImageMeta {
  image_url: string;
  image_s3_key: string;
  image_hash: string;
  image_name: string;
  image_last_synced_at: Date;
}

export interface ProductVariantDoc {
  zoho_item_id: string;
  sku: string;
  name: string;
  price: number;
  stock: number;
  attributes: Record<string, string>;
  weight: number;
  weight_unit: string;
  dimensions_with_unit: string;
  weight_with_unit: string;
  image: ImageMeta | null;
  is_active: boolean;
}

export interface ProductDoc {
  zoho_item_id: string;
  zoho_group_id: string;
  name: string;
  description: string;
  sku: string;
  category_id: string;
  category_name: string;
  brand: string;
  manufacturer: string;
  price: number;
  stock: number;
  weight: number;
  weight_unit: string;
  dimensions_with_unit: string;
  zoho_image_document_id: string;
  image: ImageMeta | null;
  has_variants: boolean;
  variant_attribute_names: string[];
  variants: ProductVariantDoc[];
  is_active: boolean;
}

// ─── Numeric Helpers ────────────────────────────────────────────────────────

export function toNum(value: any): number {
  const n = Number(value);
  return isNaN(n) ? 0 : n;
}

// ─── Attribute Extraction ───────────────────────────────────────────────────

export function extractAttributes(item: ZohoItem): Record<string, string> {
  const attrs: Record<string, string> = {};
  const axes = [
    ['attribute_name1', 'attribute_option_name1'],
    ['attribute_name2', 'attribute_option_name2'],
    ['attribute_name3', 'attribute_option_name3'],
  ] as const;

  for (const [nameKey, valueKey] of axes) {
    const name = item[nameKey];
    const value = item[valueKey];
    if (name && value) {
      attrs[name] = value;
    }
  }
  return attrs;
}

export function extractAttributeNames(items: ZohoItem[]): string[] {
  const names = new Set<string>();
  for (const item of items) {
    if (item.attribute_name1) names.add(item.attribute_name1);
    if (item.attribute_name2) names.add(item.attribute_name2);
    if (item.attribute_name3) names.add(item.attribute_name3);
  }
  return [...names];
}

// ─── Variant / Product Builders ─────────────────────────────────────────────

export function buildVariant(item: ZohoItem): ProductVariantDoc {
  return {
    zoho_item_id: String(item.item_id),
    sku: item.sku ?? '',
    name: item.name,
    price: toNum(item.rate),
    stock: toNum(
      item.actual_available_stock ?? item.available_stock ?? item.stock_on_hand,
    ),
    attributes: extractAttributes(item),
    weight: toNum(item.weight),
    weight_unit: item.weight_unit ?? 'kg',
    dimensions_with_unit: item.dimensions_with_unit ?? '',
    weight_with_unit: item.weight_with_unit ?? '',
    image: null,
    is_active: item.status === 'active',
  };
}

export function buildProductFromGroup(
  groupId: string,
  groupName: string,
  items: ZohoItem[],
  isVariant: boolean,
): ProductDoc {
  const activeItems = items.filter((i) => i.status === 'active');
  const primary = activeItems[0] ?? items[0];
  const variants = items.map(buildVariant);

  const totalStock = variants
    .filter((v) => v.is_active)
    .reduce((s, v) => s + v.stock, 0);

  return {
    zoho_item_id: groupId,
    zoho_group_id: isVariant ? groupId : '',
    name: isVariant ? groupName : primary.name,
    description:
      items.find((i) => i.description?.trim())?.description ??
      primary.description ??
      '',
    sku: primary.sku ?? '',
    category_id: primary.category_id ?? '',
    category_name: primary.category_name ?? '',
    brand: primary.brand ?? '',
    manufacturer: primary.manufacturer ?? '',
    price: toNum(primary.rate),
    stock: totalStock,
    weight: toNum(primary.weight),
    weight_unit: primary.weight_unit ?? 'kg',
    dimensions_with_unit: primary.dimensions_with_unit ?? '',
    zoho_image_document_id: primary.image_document_id ?? '',
    image: null,
    has_variants: isVariant,
    variant_attribute_names: isVariant ? extractAttributeNames(items) : [],
    variants: isVariant ? variants : [buildVariant(primary)],
    is_active: activeItems.length > 0,
  };
}

// ─── SKU Match Helpers ──────────────────────────────────────────────────────

/**
 * Check if a given SKU matches a target SKU.
 * Handles variant SKUs like "1001-A" by checking the base prefix.
 */
export function skuMatchesTarget(
  itemSku: string | undefined,
  targetSku: string,
): boolean {
  if (!itemSku) return false;
  const trimmed = itemSku.trim();
  const target = targetSku.trim();

  // Exact match
  if (trimmed === target) return true;

  // Variant match: item SKU "1001-A" matches target "1001"
  const base = trimmed.split('-')[0].trim();
  if (base === target) return true;

  return false;
}

// ─── Logging ────────────────────────────────────────────────────────────────

export function log(emoji: string, message: string): void {
  console.log(`${emoji} [ProductSync] ${message}`);
}

export function logError(emoji: string, message: string, err?: any): void {
  console.error(
    `${emoji} [ProductSync] ${message}`,
    err?.message ?? err ?? '',
  );
}
