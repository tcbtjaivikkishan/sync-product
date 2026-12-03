// ─── Zoho Inventory API Client ──────────────────────────────────────────────
// Standalone implementation for Lambda use.
// Mirrors the patterns from the NestJS ZohoInventoryService.

import axios from 'axios';
import { getZohoAccessToken, clearTokenCache } from './auth';
import { ZohoItem } from '../utils/helpers';

const BASE_URL = 'https://www.zohoapis.in/inventory/v1';
const MAX_RETRIES = 3;
const RETRY_BASE_MS = 2_000;

function getOrgId(): string {
  const orgId = process.env.ZOHO_ORG_ID;
  if (!orgId) throw new Error('ZOHO_ORG_ID environment variable is not set');
  return orgId;
}

/**
 * Make an authenticated request to Zoho Inventory API.
 * Handles token refresh on 401 and retries on transient errors.
 */
async function zohoRequest<T = any>(
  method: 'GET' | 'POST' | 'PUT' | 'DELETE',
  url: string,
  data?: any,
  extraConfig?: any,
): Promise<T> {
  let lastError: any;

  for (let attempt = 1; attempt <= MAX_RETRIES; attempt++) {
    try {
      const token = await getZohoAccessToken();

      const response = await axios({
        method,
        url,
        data,
        headers: {
          Authorization: `Zoho-oauthtoken ${token}`,
          'Content-Type': 'application/json',
        },
        timeout: 30_000,
        ...extraConfig,
      });

      return response.data;
    } catch (err: any) {
      lastError = err;
      const status: number = err?.response?.status ?? 0;

      // Auth error — clear token cache and retry once
      if ((status === 401 || status === 403) && attempt === 1) {
        console.warn(`⚠️ [Zoho] Auth error ${status}, refreshing token...`);
        clearTokenCache();
        continue;
      }

      // Non-retryable
      if (status === 400 || status === 404) {
        console.warn(`⛔ [Zoho] ${method} ${url} → ${status}, not retrying`);
        break;
      }

      // Rate limit or transient
      const isRateLimit = status === 429;
      const isTransient =
        err?.message?.includes('timeout') ||
        err?.message?.includes('ECONNRESET') ||
        err?.message?.includes('ETIMEDOUT');

      if ((isRateLimit || isTransient) && attempt < MAX_RETRIES) {
        const delay = RETRY_BASE_MS * attempt;
        console.warn(
          `⏳ [Zoho] ${method} ${url} attempt ${attempt}/${MAX_RETRIES} failed, retrying in ${delay}ms`,
        );
        await new Promise((r) => setTimeout(r, delay));
      } else {
        break;
      }
    }
  }

  throw lastError;
}

// ─── Public API ─────────────────────────────────────────────────────────────

/**
 * Fetch a single item by Zoho item ID.
 */
export async function getItem(itemId: string): Promise<ZohoItem | null> {
  try {
    const response = await zohoRequest(
      'GET',
      `${BASE_URL}/items/${itemId}?organization_id=${getOrgId()}`,
    );
    return response?.item ?? null;
  } catch (err: any) {
    if (err?.response?.status === 404) return null;
    throw err;
  }
}

/**
 * Fetch items page by page from Zoho Inventory.
 */
export async function getItems(
  page = 1,
  perPage = 200,
): Promise<{ items: ZohoItem[]; has_more_page: boolean }> {
  const response = await zohoRequest(
    'GET',
    `${BASE_URL}/items?organization_id=${getOrgId()}&page=${page}&per_page=${perPage}`,
  );

  return {
    items: response?.items ?? [],
    has_more_page: response?.page_context?.has_more_page ?? false,
  };
}

/**
 * Fetch ALL items from Zoho Inventory (paginating through all pages).
 */
export async function getAllItems(): Promise<ZohoItem[]> {
  const all: ZohoItem[] = [];
  let page = 1;

  while (true) {
    const { items, has_more_page } = await getItems(page, 200);
    all.push(...items);
    if (!has_more_page) break;
    page++;

    // Small delay to avoid hitting rate limits
    await new Promise((r) => setTimeout(r, 500));
  }

  console.log(`📦 [Zoho] Fetched ${all.length} total items`);
  return all;
}

/**
 * Get image metadata for a Zoho item. Returns the image URL and
 * an access token for downloading. Returns null if no image exists.
 */
export async function getItemImageMeta(
  itemId: string,
): Promise<{ imageUrl: string; zohoToken: string } | null> {
  const imageUrl = `${BASE_URL}/items/${itemId}/image?organization_id=${getOrgId()}`;

  try {
    // Probe the image endpoint (lightweight stream check)
    await zohoRequest('GET', imageUrl, undefined, {
      responseType: 'stream',
    });
  } catch (err: any) {
    const status = err?.response?.status;
    if (status === 400 || status === 404) {
      return null;
    }
    throw err;
  }

  const zohoToken = await getZohoAccessToken();

  return { imageUrl, zohoToken };
}
