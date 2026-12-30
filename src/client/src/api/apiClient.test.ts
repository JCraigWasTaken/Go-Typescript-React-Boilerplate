import { describe, expect, test } from 'vitest';
import apiClient from './apiClient';

describe('apiClient', () => {
  test('uses the /api base URL and includes credentials', async () => {
    let capturedRequest: Request | undefined;
    const fetchMock = async (request: Request) => {
      capturedRequest = request;
      return new Response(JSON.stringify({ status: 'OK' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    };

    const { data, error } = await apiClient.GET('/common/health', {
      fetch: fetchMock,
    });

    expect(error).toBeUndefined();
    expect(data).toEqual({ status: 'OK' });
    expect(capturedRequest?.url).toBe(
      new URL('/api/common/health', globalThis.location.origin).href
    );
    expect(capturedRequest?.credentials).toBe('include');
  });
});
