// ─── Product Sync Service ───────────────────────────────────────────────────
// Core orchestration logic for adding and deleting products.
// Coordinates between Zoho Inventory, MongoDB, and S3.

import {
  ZohoItem,
  buildProductFromGroup,
  skuMatchesTarget,
  log,
  logError,
  ImageMeta,
} from '../utils/helpers';
import * as skuRepo from '../db/sku.repository';
import * as productRepo from '../db/product.repository';
import * as zohoInventory from '../zoho/inventory';
import * as imageService from '../s3/image.service';

// ─── Stock Enrichment ───────────────────────────────────────────────────────

/**
 * The Zoho list endpoint (/items) does NOT return stock fields at the top level.
 * Stock data lives inside the `locations` array on each item.
 * We fetch each item individually and sum stock across all locations.
 */
async function enrichItemsWithStock(items: ZohoItem[]): Promise<ZohoItem[]> {
  const enriched: ZohoItem[] = [];

  for (const item of items) {
    try {
      const fullItem: any = await zohoInventory.getItem(String(item.item_id));
      if (fullItem) {
        // Extract stock from locations array
        const locations: any[] = fullItem.locations ?? [];
        let totalStock = 0;

        for (const loc of locations) {
          totalStock += Number(
            loc.location_actual_available_stock ??
            loc.location_available_stock ??
            loc.location_stock_on_hand ?? 0
          );
        }

        // Set stock on the item so buildVariant picks it up
        fullItem.actual_available_stock = totalStock;
        fullItem.available_stock = totalStock;
        fullItem.stock_on_hand = totalStock;

        enriched.push({ ...item, ...fullItem });
        log('📊', `Stock for ${item.sku ?? item.item_id}: ${totalStock}`);
      } else {
        enriched.push(item);
      }
    } catch (err: any) {
      logError('⚠️', `Failed to fetch stock for item ${item.item_id}`, err);
      enriched.push(item);
    }
  }

  return enriched;
}

// ─── ADD PRODUCT ────────────────────────────────────────────────────────────

export interface AddProductResult {
  success: boolean;
  message: string;
  product?: {
    zoho_item_id: string;
    name: string;
    sku: string;
    has_variants: boolean;
    variant_count: number;
  };
  statusCode: number;
}

/**
 * Add a SKU to the database and sync the corresponding product from Zoho.
 *
 * Flow:
 *  1. Add SKU to `skus` collection (fails if duplicate)
 *  2. Fetch all items from Zoho and find matching items by SKU
 *  3. Download & upload images to S3
 *  4. Build product document and upsert into `products` collection
 */
export async function addProduct(sku: string): Promise<AddProductResult> {
  const trimmedSku = sku.trim();

  if (!trimmedSku || trimmedSku.length < 2) {
    return {
      success: false,
      message: 'SKU must be at least 2 characters',
      statusCode: 400,
    };
  }

  // ── 1. Add SKU to collection ──────────────────────────────────
  const inserted = await skuRepo.addSku(trimmedSku);
  if (!inserted) {
    return {
      success: false,
      message: `SKU ${trimmedSku} already exists`,
      statusCode: 409,
    };
  }

  log('📥', `SKU ${trimmedSku} added to collection, starting product sync...`);

  try {
    // ── 2. Fetch items from Zoho and find matches ─────────────────
    const allItems = await zohoInventory.getAllItems();

    const matchingItems = allItems.filter((item) =>
      skuMatchesTarget(item.sku, trimmedSku),
    );

    if (matchingItems.length === 0) {
      log('⚠️', `No items found in Zoho matching SKU ${trimmedSku}`);
      return {
        success: true,
        message: `SKU ${trimmedSku} added to database but no matching product found in Zoho. It will sync when the product becomes available.`,
        statusCode: 200,
      };
    }

    log('📦', `Found ${matchingItems.length} Zoho items matching SKU ${trimmedSku}`);

    // ── 3. Determine if this is a variant group ───────────────────
    const firstItem = matchingItems[0];
    const isVariant = !!firstItem.group_id;

    let productItems: ZohoItem[];
    let productId: string;
    let groupName: string;

    if (isVariant) {
      // Fetch all siblings in the group
      const allSiblings = allItems.filter(
        (i) => i.group_id === firstItem.group_id,
      );
      productId = firstItem.group_id!;
      groupName = firstItem.group_name ?? firstItem.name;

      // Only include variants whose base SKU exists in the skus collection
      productItems = [];
      for (const sibling of allSiblings) {
        const baseSku = (sibling.sku ?? '').split('-')[0].trim();
        if (baseSku && await skuRepo.skuExists(baseSku)) {
          productItems.push(sibling);
        }
      }

      if (productItems.length === 0) productItems = matchingItems;
      log('🗂️', `Variant group ${productId}: ${productItems.length} of ${allSiblings.length} siblings have active SKUs`);
    } else {
      productItems = [firstItem];
      productId = firstItem.item_id;
      groupName = firstItem.name;
    }

    // ── 4. Enrich with stock data (list endpoint doesn't include it) ─
    productItems = await enrichItemsWithStock(productItems);

    // ── 5. Build product document ─────────────────────────────────
    const productData = buildProductFromGroup(
      productId,
      groupName,
      productItems,
      isVariant,
    );

    // ── 5. Sync images to S3 ──────────────────────────────────────
    const existingProduct = await productRepo.findProductByZohoId(productId);

    if (isVariant) {
      for (let i = 0; i < productItems.length; i++) {
        const item = productItems[i];
        const variantIdx = productData.variants.findIndex(
          (v) => v.zoho_item_id === String(item.item_id),
        );
        if (variantIdx === -1) continue;

        const existingVariant = (existingProduct as any)?.variants?.find(
          (v: any) => v.zoho_item_id === String(item.item_id),
        );

        try {
          const imageMeta = await syncItemImage(
            item,
            existingVariant?.image ?? null,
          );
          productData.variants[variantIdx].image = imageMeta;
        } catch (imgErr: any) {
          logError('⚠️', `Image sync failed for variant ${item.item_id}`, imgErr);
          productData.variants[variantIdx].image = existingVariant?.image ?? null;
        }
      }

      // Set product-level image from first active variant with an image
      const firstActiveVariant = productData.variants.find(
        (v) => v.is_active && v.image,
      );
      productData.image = firstActiveVariant?.image ?? null;
    } else {
      try {
        const imageMeta = await syncItemImage(
          firstItem,
          (existingProduct as any)?.image ?? null,
        );
        productData.image = imageMeta;
        if (productData.variants[0]) {
          productData.variants[0].image = imageMeta;
        }
      } catch (imgErr: any) {
        logError('⚠️', `Image sync failed for ${firstItem.item_id}`, imgErr);
        productData.image = (existingProduct as any)?.image ?? null;
      }
    }

    // ── 6. Upsert into products collection ────────────────────────
    await productRepo.upsertProduct(productData);

    log('✅', `Product ${productId} (${productData.name}) synced successfully`);

    return {
      success: true,
      message: `SKU ${trimmedSku} added and product synced`,
      product: {
        zoho_item_id: productData.zoho_item_id,
        name: productData.name,
        sku: productData.sku,
        has_variants: productData.has_variants,
        variant_count: productData.variants.length,
      },
      statusCode: 200,
    };
  } catch (err: any) {
    logError('💥', `Failed to sync product for SKU ${trimmedSku}`, err);

    // SKU was added but sync failed — it stays in the SKU collection
    // so a future retry or full sync can pick it up
    return {
      success: false,
      message: `SKU ${trimmedSku} added to database but product sync failed: ${err.message}`,
      statusCode: 500,
    };
  }
}

// ─── DELETE PRODUCT ─────────────────────────────────────────────────────────

export interface DeleteProductResult {
  success: boolean;
  message: string;
  statusCode: number;
}

/**
 * Delete a SKU from the database and remove the corresponding product.
 *
 * For variant products: only deletes the entire product if NO other
 * variant SKUs remain in the `skus` collection. Otherwise, keeps
 * the product intact and only removes the SKU entry.
 *
 * Flow:
 *  1. Check if SKU exists in `skus` collection
 *  2. Find the product in `products` collection by SKU
 *  3. Check if sibling variant SKUs still exist in `skus` collection
 *  4. If no siblings remain → delete images from S3 + delete product
 *  5. Remove SKU from `skus` collection
 */
export async function deleteProduct(sku: string): Promise<DeleteProductResult> {
  const trimmedSku = sku.trim();

  if (!trimmedSku) {
    return {
      success: false,
      message: 'SKU is required',
      statusCode: 400,
    };
  }

  // ── 1. Check if SKU exists ────────────────────────────────────
  const exists = await skuRepo.skuExists(trimmedSku);
  if (!exists) {
    return {
      success: false,
      message: `SKU ${trimmedSku} not found`,
      statusCode: 404,
    };
  }

  log('🗑️', `Deleting SKU ${trimmedSku}...`);

  try {
    // ── 2. Find product in DB ─────────────────────────────────────
    const product = await productRepo.findProductBySku(trimmedSku);

    if (product) {
      const variants: any[] = product.variants ?? [];
      const matchingVariant = variants.find((v: any) => {
        const base = (v.sku ?? '').split('-')[0].trim();
        return base === trimmedSku || v.sku === trimmedSku;
      });

      if (variants.length > 1 && matchingVariant) {
        // ── Multi-variant: remove only this variant ─────────────────
        // Delete only this variant's S3 image
        if (matchingVariant.image?.image_s3_key) {
          log('🗑️', `Deleting image for variant ${matchingVariant.zoho_item_id}...`);
          await imageService.deleteImage(matchingVariant.image.image_s3_key);
        }

        // Remove variant from product document
        await productRepo.removeVariantBySku(product._id, trimmedSku);
        log('✅', `Variant ${trimmedSku} removed from product ${product.zoho_item_id}`);
      } else {
        // ── Single variant or last variant: delete entire product ────
        const s3Keys = collectS3Keys(product);
        if (s3Keys.length > 0) {
          log('🗑️', `Deleting ${s3Keys.length} images from S3...`);
          await Promise.allSettled(
            s3Keys.map((key) => imageService.deleteImage(key)),
          );
        }

        await productRepo.deleteProductById(product._id);
        log('✅', `Product ${product.zoho_item_id} deleted from database`);
      }
    } else {
      log('⚠️', `No product found for SKU ${trimmedSku} — removing SKU only`);
    }

    // ── 3. Remove SKU from collection ─────────────────────────────
    await skuRepo.deleteSku(trimmedSku);

    return {
      success: true,
      message: `SKU ${trimmedSku} deleted and product updated`,
      statusCode: 200,
    };
  } catch (err: any) {
    logError('💥', `Failed to delete product for SKU ${trimmedSku}`, err);
    return {
      success: false,
      message: `Failed to delete SKU ${trimmedSku}: ${err.message}`,
      statusCode: 500,
    };
  }
}

// ─── UPDATE PRODUCT ─────────────────────────────────────────────────────────

export interface UpdateProductResult {
  success: boolean;
  message: string;
  product?: {
    zoho_item_id: string;
    name: string;
    sku: string;
    has_variants: boolean;
    variant_count: number;
  };
  statusCode: number;
}

/**
 * Re-sync an existing SKU's product data from Zoho.
 * Refreshes product details, stock, price, and images without
 * touching the `skus` collection.
 *
 * Flow:
 *  1. Verify SKU exists in `skus` collection
 *  2. Fetch all items from Zoho and find matching items by SKU
 *  3. Re-download & upload images to S3
 *  4. Build product document and upsert into `products` collection
 */
export async function updateProduct(sku: string): Promise<UpdateProductResult> {
  const trimmedSku = sku.trim();

  if (!trimmedSku) {
    return {
      success: false,
      message: 'SKU is required',
      statusCode: 400,
    };
  }

  // ── 1. Verify SKU exists ──────────────────────────────────────
  const exists = await skuRepo.skuExists(trimmedSku);
  if (!exists) {
    return {
      success: false,
      message: `SKU ${trimmedSku} not found in database`,
      statusCode: 404,
    };
  }

  log('🔄', `Updating product for SKU ${trimmedSku}...`);

  try {
    // ── 2. Fetch items from Zoho and find matches ─────────────────
    const allItems = await zohoInventory.getAllItems();

    const matchingItems = allItems.filter((item) =>
      skuMatchesTarget(item.sku, trimmedSku),
    );

    if (matchingItems.length === 0) {
      log('⚠️', `No items found in Zoho matching SKU ${trimmedSku}`);
      return {
        success: false,
        message: `No matching product found in Zoho for SKU ${trimmedSku}`,
        statusCode: 404,
      };
    }

    log('📦', `Found ${matchingItems.length} Zoho items matching SKU ${trimmedSku}`);

    // ── 3. Determine if this is a variant group ───────────────────
    const firstItem = matchingItems[0];
    const isVariant = !!firstItem.group_id;

    let productItems: ZohoItem[];
    let productId: string;
    let groupName: string;

    if (isVariant) {
      const allSiblings = allItems.filter(
        (i) => i.group_id === firstItem.group_id,
      );
      productId = firstItem.group_id!;
      groupName = firstItem.group_name ?? firstItem.name;

      // Only include variants whose base SKU exists in the skus collection
      productItems = [];
      for (const sibling of allSiblings) {
        const baseSku = (sibling.sku ?? '').split('-')[0].trim();
        if (baseSku && await skuRepo.skuExists(baseSku)) {
          productItems.push(sibling);
        }
      }

      if (productItems.length === 0) productItems = matchingItems;
      log('🗂️', `Variant group ${productId}: ${productItems.length} of ${allSiblings.length} siblings have active SKUs`);
    } else {
      productItems = [firstItem];
      productId = firstItem.item_id;
      groupName = firstItem.name;
    }

    // ── 4. Enrich with stock data (list endpoint doesn't include it) ─
    productItems = await enrichItemsWithStock(productItems);

    // ── 5. Build product document ─────────────────────────────────
    const productData = buildProductFromGroup(
      productId,
      groupName,
      productItems,
      isVariant,
    );

    // ── 5. Sync images to S3 ──────────────────────────────────────
    const existingProduct = await productRepo.findProductByZohoId(productId);

    if (isVariant) {
      for (let i = 0; i < productItems.length; i++) {
        const item = productItems[i];
        const variantIdx = productData.variants.findIndex(
          (v) => v.zoho_item_id === String(item.item_id),
        );
        if (variantIdx === -1) continue;

        const existingVariant = (existingProduct as any)?.variants?.find(
          (v: any) => v.zoho_item_id === String(item.item_id),
        );

        try {
          const imageMeta = await syncItemImage(
            item,
            existingVariant?.image ?? null,
          );
          productData.variants[variantIdx].image = imageMeta;
        } catch (imgErr: any) {
          logError('⚠️', `Image sync failed for variant ${item.item_id}`, imgErr);
          productData.variants[variantIdx].image = existingVariant?.image ?? null;
        }
      }

      const firstActiveVariant = productData.variants.find(
        (v) => v.is_active && v.image,
      );
      productData.image = firstActiveVariant?.image ?? null;
    } else {
      try {
        const imageMeta = await syncItemImage(
          firstItem,
          (existingProduct as any)?.image ?? null,
        );
        productData.image = imageMeta;
        if (productData.variants[0]) {
          productData.variants[0].image = imageMeta;
        }
      } catch (imgErr: any) {
        logError('⚠️', `Image sync failed for ${firstItem.item_id}`, imgErr);
        productData.image = (existingProduct as any)?.image ?? null;
      }
    }

    // ── 6. Upsert into products collection ────────────────────────
    await productRepo.upsertProduct(productData);

    log('✅', `Product ${productId} (${productData.name}) updated successfully`);

    return {
      success: true,
      message: `Product for SKU ${trimmedSku} updated`,
      product: {
        zoho_item_id: productData.zoho_item_id,
        name: productData.name,
        sku: productData.sku,
        has_variants: productData.has_variants,
        variant_count: productData.variants.length,
      },
      statusCode: 200,
    };
  } catch (err: any) {
    logError('💥', `Failed to update product for SKU ${trimmedSku}`, err);
    return {
      success: false,
      message: `Failed to update SKU ${trimmedSku}: ${err.message}`,
      statusCode: 500,
    };
  }
}

// ─── Private Helpers ────────────────────────────────────────────────────────

/**
 * Sync an individual item's image from Zoho to S3.
 */
async function syncItemImage(
  item: ZohoItem,
  existingImage: ImageMeta | null,
): Promise<ImageMeta | null> {
  if (!item.image_document_id && !item.image_name) {
    return null;
  }

  const imageMeta = await zohoInventory.getItemImageMeta(String(item.item_id));
  if (!imageMeta) return null;

  return imageService.syncImageForItem(
    String(item.item_id),
    item.image_name,
    existingImage,
    imageMeta.imageUrl,
    imageMeta.zohoToken,
  );
}

/**
 * Collect all S3 keys from a product document (product image + variant images).
 */
function collectS3Keys(product: any): string[] {
  const keys: string[] = [];
  if (product?.image?.image_s3_key) keys.push(product.image.image_s3_key);
  for (const v of product?.variants ?? []) {
    if (v?.image?.image_s3_key) keys.push(v.image.image_s3_key);
  }
  return [...new Set(keys)];
}
