// ─── Product Repository ─────────────────────────────────────────────────────
// CRUD operations on the `products` collection in MongoDB.

import { Collection, WithId, Document } from 'mongodb';
import { getDb } from './connection';
import { ProductDoc } from '../utils/helpers';

const COLLECTION_NAME = 'products';

async function getCollection(): Promise<Collection<Document>> {
  const db = await getDb();
  return db.collection(COLLECTION_NAME);
}

/**
 * Upsert a product document by `zoho_item_id`.
 * If the product exists, it is updated; otherwise it is inserted.
 */
export async function upsertProduct(product: ProductDoc): Promise<void> {
  const col = await getCollection();

  await col.updateOne(
    { zoho_item_id: product.zoho_item_id },
    { $set: { ...product, updatedAt: new Date() } },
    { upsert: true },
  );
}

/**
 * Find a product by its `zoho_item_id`.
 */
export async function findProductByZohoId(
  zohoItemId: string,
): Promise<WithId<Document> | null> {
  const col = await getCollection();
  return col.findOne({ zoho_item_id: zohoItemId });
}

/**
 * Find a product by any variant's SKU or the product-level SKU.
 * Handles variant SKUs like "1001-A" by checking the base prefix.
 */
export async function findProductBySku(
  sku: string,
): Promise<WithId<Document> | null> {
  const col = await getCollection();
  const trimmed = sku.trim();

  // Try exact match on product-level SKU
  let product = await col.findOne({ sku: trimmed });
  if (product) return product;

  // Try exact match on variant SKU
  product = await col.findOne({ 'variants.sku': trimmed });
  if (product) return product;

  // Try base prefix match (e.g., "1001" matches "1001-A", "1001-B")
  const regexPattern = `^${trimmed}(-.*)?$`;
  product = await col.findOne({
    $or: [
      { sku: { $regex: regexPattern } },
      { 'variants.sku': { $regex: regexPattern } },
    ],
  });

  return product;
}

/**
 * Delete a product by its MongoDB `_id`.
 */
export async function deleteProductById(id: any): Promise<boolean> {
  const col = await getCollection();
  const result = await col.deleteOne({ _id: id });
  return result.deletedCount > 0;
}

/**
 * Delete a product by its `zoho_item_id`.
 */
export async function deleteProductByZohoId(
  zohoItemId: string,
): Promise<boolean> {
  const col = await getCollection();
  const result = await col.deleteOne({ zoho_item_id: zohoItemId });
  return result.deletedCount > 0;
}

/**
 * Remove a specific variant from a product by SKU.
 * Also updates product-level stock, price, and image to reflect remaining variants.
 * Returns true if a variant was removed.
 */
export async function removeVariantBySku(
  productId: any,
  sku: string,
): Promise<boolean> {
  const col = await getCollection();
  const trimmed = sku.trim();

  // Pull the variant whose base SKU matches
  const result = await col.updateOne(
    { _id: productId },
    {
      $pull: {
        variants: {
          $or: [
            { sku: trimmed },
            { sku: { $regex: `^${trimmed}(-.*)?$` } },
          ],
        },
      } as any,
    },
  );

  if (result.modifiedCount === 0) return false;

  // Recalculate product-level fields from remaining variants
  const product = await col.findOne({ _id: productId });
  if (!product) return true;

  const variants: any[] = product.variants ?? [];

  if (variants.length === 0) {
    // No variants left — delete the product entirely
    await col.deleteOne({ _id: productId });
    return true;
  }

  const activeVariants = variants.filter((v: any) => v.is_active);
  const totalStock = activeVariants.reduce((s: number, v: any) => s + (v.stock ?? 0), 0);
  const primary = activeVariants[0] ?? variants[0];
  const firstWithImage = activeVariants.find((v: any) => v.image) ?? variants.find((v: any) => v.image);
  const isSingleVariant = variants.length === 1;

  await col.updateOne(
    { _id: productId },
    {
      $set: {
        stock: totalStock,
        price: primary.price ?? product.price,
        image: firstWithImage?.image ?? null,
        has_variants: !isSingleVariant,
        // When only one variant left, use its name/sku instead of the group name
        ...(isSingleVariant ? {
          name: primary.name,
          sku: primary.sku,
        } : {}),
        updatedAt: new Date(),
      },
    },
  );

  return true;
}
