// ─── Zoho OAuth Token Management ────────────────────────────────────────────
// Lightweight standalone implementation for Lambda use.
// Refreshes the access token using client credentials + refresh token,
// caches it in-memory with expiry tracking.

import axios from 'axios';

interface TokenCache {
  accessToken: string;
  expiresAt: number; // epoch ms
}

let tokenCache: TokenCache | null = null;

// Refresh 2 minutes before actual expiry to avoid edge-case failures
const EXPIRY_BUFFER_MS = 2 * 60 * 1000;

/**
 * Get a valid Zoho access token for the Inventory API scope.
 * Automatically refreshes if expired or not yet obtained.
 */
export async function getZohoAccessToken(): Promise<string> {
  if (tokenCache && Date.now() < tokenCache.expiresAt) {
    return tokenCache.accessToken;
  }

  const clientId = requireEnv('ZOHO_CLIENT_ID');
  const clientSecret = requireEnv('ZOHO_CLIENT_SECRET');
  const refreshToken = requireEnv('ZOHO_REFRESH_TOKEN');

  console.log('🔑 [Zoho Auth] Refreshing access token...');

  const params = new URLSearchParams({
    refresh_token: refreshToken,
    client_id: clientId,
    client_secret: clientSecret,
    grant_type: 'refresh_token',
  });

  const response = await axios.post(
    'https://accounts.zoho.in/oauth/v2/token',
    params.toString(),
    {
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      timeout: 15_000,
    },
  );

  const data = response.data;

  if (!data.access_token) {
    throw new Error(
      `Zoho OAuth refresh failed: ${JSON.stringify(data)}`,
    );
  }

  const expiresIn = (data.expires_in ?? 3600) * 1000; // convert to ms

  tokenCache = {
    accessToken: data.access_token,
    expiresAt: Date.now() + expiresIn - EXPIRY_BUFFER_MS,
  };

  console.log('✅ [Zoho Auth] Access token refreshed');
  return tokenCache.accessToken;
}

/**
 * Clear the cached token (useful for retry after 401).
 */
export function clearTokenCache(): void {
  tokenCache = null;
}

function requireEnv(key: string): string {
  const value = process.env[key];
  if (!value) {
    throw new Error(`Missing required environment variable: ${key}`);
  }
  return value;
}
