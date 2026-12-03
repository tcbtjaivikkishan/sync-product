// ─── Lambda Handler ─────────────────────────────────────────────────────────
// Entry point for the AWS Lambda function.
// Routes POST /add, POST /delete, and POST /update requests.

import { ensureSkuIndexes } from './db/sku.repository';
import { addProduct, deleteProduct, updateProduct } from './sync/product-sync.service';

// ─── Types ──────────────────────────────────────────────────────────────────

interface LambdaEvent {
  httpMethod?: string;
  requestContext?: {
    http?: {
      method?: string;
      path?: string;
    };
    routeKey?: string;
  };
  path?: string;
  rawPath?: string;
  body?: string | null;
  headers?: Record<string, string | undefined>;
  isBase64Encoded?: boolean;
}

interface LambdaResponse {
  statusCode: number;
  headers: Record<string, string>;
  body: string;
}

// ─── Helpers ────────────────────────────────────────────────────────────────

const CORS_HEADERS = {
  'Content-Type': 'application/json',
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'Content-Type, x-api-key',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

function jsonResponse(statusCode: number, body: any): LambdaResponse {
  return {
    statusCode,
    headers: CORS_HEADERS,
    body: JSON.stringify(body),
  };
}

function parseBody(event: LambdaEvent): any {
  if (!event.body) return {};

  try {
    const raw = event.isBase64Encoded
      ? Buffer.from(event.body, 'base64').toString('utf-8')
      : event.body;
    return JSON.parse(raw);
  } catch {
    return {};
  }
}

function getPath(event: LambdaEvent): string {
  // Support both API Gateway v1 (REST) and v2 (HTTP) formats
  return (
    event.rawPath ??
    event.path ??
    event.requestContext?.http?.path ??
    ''
  ).toLowerCase();
}

function getMethod(event: LambdaEvent): string {
  return (
    event.httpMethod ??
    event.requestContext?.http?.method ??
    ''
  ).toUpperCase();
}

function getHeader(event: LambdaEvent, key: string): string | undefined {
  if (!event.headers) return undefined;
  // Headers might be lowercase or original case
  return event.headers[key] ?? event.headers[key.toLowerCase()];
}

// ─── Auth ───────────────────────────────────────────────────────────────────

function validateApiKey(event: LambdaEvent): boolean {
  const expectedKey = process.env.API_KEY;
  if (!expectedKey) {
    console.warn('⚠️  API_KEY not set — all requests will be rejected');
    return false;
  }

  const providedKey = getHeader(event, 'x-api-key');
  return providedKey === expectedKey;
}

// ─── Index Initialization ───────────────────────────────────────────────────

let indexesEnsured = false;

async function ensureIndexes(): Promise<void> {
  if (indexesEnsured) return;
  await ensureSkuIndexes();
  indexesEnsured = true;
}

// ─── Main Handler ───────────────────────────────────────────────────────────

export async function handler(event: LambdaEvent): Promise<LambdaResponse> {
  const method = getMethod(event);
  const path = getPath(event);

  console.log(`📨 ${method} ${path}`);

  // ── CORS preflight ────────────────────────────────────────────
  if (method === 'OPTIONS') {
    return jsonResponse(200, { message: 'OK' });
  }

  // ── Only POST allowed ─────────────────────────────────────────
  if (method !== 'POST') {
    return jsonResponse(405, {
      success: false,
      message: `Method ${method} not allowed. Use POST.`,
    });
  }

  // ── Auth ──────────────────────────────────────────────────────
  if (!validateApiKey(event)) {
    return jsonResponse(401, {
      success: false,
      message: 'Unauthorized — invalid or missing x-api-key header',
    });
  }

  // ── Ensure DB indexes (once per cold start) ───────────────────
  await ensureIndexes();

  // ── Parse body ────────────────────────────────────────────────
  const body = parseBody(event);
  const sku = body?.sku;

  if (!sku || typeof sku !== 'string') {
    return jsonResponse(400, {
      success: false,
      message: 'Missing or invalid "sku" field in request body',
    });
  }

  // ── Route ─────────────────────────────────────────────────────
  if (path.endsWith('/add')) {
    const result = await addProduct(sku);
    return jsonResponse(result.statusCode, {
      success: result.success,
      message: result.message,
      ...(result.product ? { product: result.product } : {}),
    });
  }

  if (path.endsWith('/delete')) {
    const result = await deleteProduct(sku);
    return jsonResponse(result.statusCode, {
      success: result.success,
      message: result.message,
    });
  }

  if (path.endsWith('/update')) {
    const result = await updateProduct(sku);
    return jsonResponse(result.statusCode, {
      success: result.success,
      message: result.message,
      ...(result.product ? { product: result.product } : {}),
    });
  }

  // ── Unknown path ──────────────────────────────────────────────
  return jsonResponse(404, {
    success: false,
    message: `Unknown endpoint: ${path}. Available: POST /add, POST /delete, POST /update`,
  });
}
