// Quick debug script to inspect the raw Zoho API response for an item
import * as dotenv from 'dotenv';
import * as path from 'path';
dotenv.config({ path: path.resolve(__dirname, '..', '.env') });

import * as zohoInventory from './zoho/inventory';

async function main() {
  const itemId = process.argv[2];
  if (!itemId) {
    console.log('Usage: npx ts-node src/debug-item.ts <item_id>');
    process.exit(1);
  }

  console.log(`\nFetching item ${itemId} from Zoho...\n`);

  const item = await zohoInventory.getItem(itemId);
  if (!item) {
    console.log('Item not found');
    process.exit(1);
  }

  // Print all stock-related fields
  const stockFields = [
    'stock_on_hand', 'available_stock', 'actual_available_stock',
    'available_for_sale_stock', 'committed_stock', 'initial_stock',
    'initial_stock_rate', 'reorder_level', 'quantity',
  ];

  console.log('── Stock Fields ──');
  for (const field of stockFields) {
    if ((item as any)[field] !== undefined) {
      console.log(`  ${field}: ${(item as any)[field]}`);
    }
  }

  // Check for warehouses array
  if ((item as any).warehouses) {
    console.log('\n── Warehouses ──');
    for (const wh of (item as any).warehouses) {
      console.log(`  ${wh.warehouse_name}:`);
      console.log(`    warehouse_stock_on_hand: ${wh.warehouse_stock_on_hand}`);
      console.log(`    warehouse_available_stock: ${wh.warehouse_available_stock}`);
      console.log(`    warehouse_actual_available_stock: ${wh.warehouse_actual_available_stock}`);
    }
  }

  // Print full item for reference
  console.log('\n── Full Item (all keys) ──');
  console.log(JSON.stringify(item, null, 2));

  process.exit(0);
}

main().catch((e) => { console.error(e); process.exit(1); });
