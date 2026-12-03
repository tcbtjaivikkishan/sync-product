// ─── SKU Repository ─────────────────────────────────────────────────────────
// CRUD operations on the `skus` collection in MongoDB.

import { Collection } from 'mongodb';
import { getDb } from './connection';

export interface SkuDocument {
  sku: string;
  createdAt: Date;
}

const COLLECTION_NAME = 'skus';

async function getCollection(): Promise<Collection<SkuDocument>> {
  const db = await getDb();
  return db.collection<SkuDocument>(COLLECTION_NAME);
}

/**
 * Ensure a unique index on the `sku` field.
 * Called once at startup / cold start.
 */
export async function ensureSkuIndexes(): Promise<void> {
  const col = await getCollection();
  await col.createIndex({ sku: 1 }, { unique: true });
}

/**
 * Add a new SKU. Returns `true` if inserted, `false` if it already exists.
 */
export async function addSku(sku: string): Promise<boolean> {
  const col = await getCollection();

  try {
    await col.insertOne({
      sku: sku.trim(),
      createdAt: new Date(),
    });
    return true;
  } catch (err: any) {
    // Duplicate key error (code 11000) means the SKU already exists
    if (err?.code === 11000) {
      return false;
    }
    throw err;
  }
}

/**
 * Delete a SKU. Returns `true` if deleted, `false` if not found.
 */
export async function deleteSku(sku: string): Promise<boolean> {
  const col = await getCollection();
  const result = await col.deleteOne({ sku: sku.trim() });
  return result.deletedCount > 0;
}

/**
 * Check if a SKU exists in the collection.
 */
export async function skuExists(sku: string): Promise<boolean> {
  const col = await getCollection();
  const doc = await col.findOne({ sku: sku.trim() }, { projection: { _id: 1 } });
  return doc !== null;
}

/**
 * Get all SKUs as a string array.
 */
export async function getAllSkus(): Promise<string[]> {
  const col = await getCollection();
  const docs = await col.find({}, { projection: { sku: 1, _id: 0 } }).toArray();
  return docs.map((d) => d.sku);
}
