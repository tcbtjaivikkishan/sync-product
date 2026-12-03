// ─── Product Sync CLI ───────────────────────────────────────────────────────
// Add or delete product SKUs via the sync service.
//
// Usage:
//   npx ts-node src/run.ts add <sku>
//   npx ts-node src/run.ts delete <sku>

import * as dotenv from 'dotenv';
import * as path from 'path';

dotenv.config({ path: path.resolve(__dirname, '..', '.env') });

import { handler } from './index';

async function main() {
  const [action, sku] = process.argv.slice(2);

  if (!action || !sku) {
    console.log('\n  Product Sync Service\n');
    console.log('  Usage:');
    console.log('    npx ts-node src/run.ts add <sku>');
    console.log('    npx ts-node src/run.ts update <sku>');
    console.log('    npx ts-node src/run.ts delete <sku>\n');
    console.log('  Examples:');
    console.log('    npx ts-node src/run.ts add 1071');
    console.log('    npx ts-node src/run.ts update 1071');
    console.log('    npx ts-node src/run.ts delete 1071\n');
    process.exit(1);
  }

  const endpoint = action === 'delete' ? '/delete' : action === 'update' ? '/update' : '/add';

  console.log(`\n${'═'.repeat(60)}`);
  console.log(`  POST ${endpoint}  ·  SKU: ${sku}`);
  console.log(`${'═'.repeat(60)}\n`);

  const event = {
    requestContext: {
      http: {
        method: 'POST',
        path: endpoint,
      },
    },
    rawPath: endpoint,
    headers: {
      'content-type': 'application/json',
      'x-api-key': process.env.API_KEY || '',
    },
    body: JSON.stringify({ sku }),
    isBase64Encoded: false,
  };

  try {
    const response = await handler(event);
    const body = JSON.parse(response.body);

    console.log(`\n${'─'.repeat(60)}`);
    console.log(`  Status  : ${response.statusCode}`);
    console.log(`  Result  : ${body.success ? '✅ Success' : '❌ Failed'}`);
    console.log(`  Message : ${body.message}`);

    if (body.product) {
      console.log(`\n  Product Details:`);
      console.log(`    Name     : ${body.product.name}`);
      console.log(`    Zoho ID  : ${body.product.zoho_item_id}`);
      console.log(`    SKU      : ${body.product.sku}`);
      console.log(`    Variants : ${body.product.variant_count}`);
    }

    console.log(`${'─'.repeat(60)}\n`);
  } catch (err) {
    console.error('\n💥 Execution failed:', err);
  }

  process.exit(0);
}

main();
