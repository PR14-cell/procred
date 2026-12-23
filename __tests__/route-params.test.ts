import { describe, expect, it } from 'vitest';
import { resolveRouteParamId } from '@/lib/http/route-params';

const providerId = '123e4567-e89b-12d3-a456-426614174000';

describe('resolveRouteParamId', () => {
  it('resolves a provider id from a direct route URL', async () => {
    const request = new Request(`http://localhost/api/v1/providers/${providerId}`);

    await expect(resolveRouteParamId(request)).resolves.toBe(providerId);
  });

  it.each(['locations', 'specialties'])('resolves a provider id from a nested %s route URL', async (route) => {
    const request = new Request(`http://localhost/api/v1/providers/${providerId}/${route}`);

    await expect(resolveRouteParamId(request, undefined, 1)).resolves.toBe(providerId);
  });

  it('prefers promise-based Next route params when provided', async () => {
    const request = new Request('http://localhost/api/v1/providers/ignored');

    await expect(
      resolveRouteParamId(request, { params: Promise.resolve({ id: providerId }) })
    ).resolves.toBe(providerId);
  });

  it('supports synchronous route params for direct handler callers', async () => {
    const request = new Request('http://localhost/api/v1/providers/ignored');

    await expect(resolveRouteParamId(request, { params: { id: providerId } })).resolves.toBe(providerId);
  });

  it('returns undefined for a URL that is not a provider id route', async () => {
    const request = new Request('http://localhost/api/v1/providers');

    await expect(resolveRouteParamId(request)).resolves.toBeUndefined();
  });
});
