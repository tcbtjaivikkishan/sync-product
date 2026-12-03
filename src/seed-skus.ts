// ─── Seed Script ────────────────────────────────────────────────────────────
// Migrates the old sku-whitelist.json entries into the MongoDB `skus` collection.
//
// Usage: npx ts-node src/seed-skus.ts

import * as dotenv from 'dotenv';
import * as path from 'path';

dotenv.config({ path: path.resolve(__dirname, '..', '.env') });

import { getDb, closeDb } from './db/connection';
import { ensureSkuIndexes } from './db/sku.repository';

// These are the SKUs from the old config/sku-whitelist.json
const LEGACY_SKUS = [
  '1001', '1002', '1003', '1004', '1005', '1006', '1007', '1008', '1009',
  '1011', '1012', '1013', '1014', '1015', '1016', '1017', '1018', '1019',
  '1020', '1021', '1022', '1023', '1024', '1025', '1026', '1027', '1028',
  '1029', '1030', '1031', '1032', '1033', '1034', '1035', '1036', '1037',
  '1038', '1039', '1040', '1041', '1042', '1043', '1044', '1045', '1046',
  '1047', '1049', '1050', '1051', '1052', '1053', '1054', '1055', '1056',
  '1057', '1058', '1059', '1060', '1061', '1062', '1063', '1064', '1065',
  '1066', '1067', '1068', '1069', '1070',
];

async function main() {
  console.log(`\n${'═'.repeat(50)}`);
  console.log(`  Seeding ${LEGACY_SKUS.length} SKUs into MongoDB`);
  console.log(`${'═'.repeat(50)}\n`);

  const db = await getDb();
  await ensureSkuIndexes();

  const collection = db.collection('skus');
  const now = new Date();

  let inserted = 0;
  let skipped = 0;

  for (const sku of LEGACY_SKUS) {
    try {
      await collection.insertOne({ sku, createdAt: now });
      inserted++;
      console.log(`  ✅ ${sku}`);
    } catch (err: any) {
      if (err?.code === 11000) {
        skipped++;
        console.log(`  ⏭️  ${sku} (already exists)`);
      } else {
        throw err;
      }
    }
  }

  console.log(`\n${'─'.repeat(50)}`);
  console.log(`  Done! Inserted: ${inserted}, Skipped: ${skipped}`);
  console.log(`${'─'.repeat(50)}\n`);

  await closeDb();
  process.exit(0);
}

main().catch((err) => {
  console.error('💥 Seed failed:', err);
  process.exit(1);
});
