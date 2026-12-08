import { secretToken, type SecretRef } from '@/features/secrets/secretStore';

// A channel with the same display identity can point to another provider.
export const MEDIAKIT_SECRET_REF: SecretRef = { namespace: 'settings', id: 'mediakit-cloud-api-key' };
export const MEDIAKIT_CREDENTIAL_TOKEN = secretToken(MEDIAKIT_SECRET_REF);
