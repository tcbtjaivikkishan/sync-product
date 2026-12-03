// ─── MongoDB Connection ─────────────────────────────────────────────────────
// Caches the MongoClient across warm Lambda invocations to avoid
// reconnecting on every request.

import { MongoClient, Db } from 'mongodb';

let cachedClient: MongoClient | null = null;
let cachedDb: Db | null = null;

/**
 * Returns a cached MongoDB `Db` instance. On the first call (cold start),
 * it connects using `MONGO_URI` from environment variables.
 */
export async function getDb(): Promise<Db> {
  if (cachedDb) return cachedDb;

  const uri = process.env.MONGO_URI;
  if (!uri) {
    throw new Error('MONGO_URI environment variable is not set');
  }

  const client = new MongoClient(uri, {
    maxPoolSize: 5,
    minPoolSize: 1,
    maxIdleTimeMS: 60_000,
    connectTimeoutMS: 10_000,
    serverSelectionTimeoutMS: 10_000,
  });

  await client.connect();

  cachedClient = client;
  cachedDb = client.db(); // uses the database name from the URI

  console.log('✅ [MongoDB] Connected');
  return cachedDb;
}

/**
 * Close the cached connection (useful for graceful shutdown / testing).
 */
export async function closeDb(): Promise<void> {
  if (cachedClient) {
    await cachedClient.close();
    cachedClient = null;
    cachedDb = null;
    console.log('🔌 [MongoDB] Disconnected');
  }
}
