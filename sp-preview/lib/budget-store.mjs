import { getStore } from '@netlify/blobs';

export function createPreviewBudgetStore(fetch = globalThis.fetch) {
  const options = { name: 'dana-preview-attempts', consistency: 'strong' };
  const reader = getStore({ ...options, fetch });

  return {
    getWithMetadata: (...args) => reader.getWithMetadata(...args),
    async set(key, value, condition) {
      // The pinned SDK treats most conditional HTTP errors as modified:true.
      // Observe the conditional PUT, which can follow an unconditional PUT
      // used to obtain a signed URL. Keep the observation local to this write.
      let status;
      const writer = getStore({ ...options, fetch: async (input, init) => {
        const response = await fetch(input, init);
        if ((init?.method ?? input?.method ?? 'GET').toUpperCase() === 'PUT') {
          const headers = new Headers(init?.headers ?? input?.headers);
          if (headers.get('if-none-match') === '*' || headers.has('if-match')) {
            status = response.redirected ? undefined : response.status;
          }
        }
        return response;
      } });
      const result = await writer.set(key, value, condition);
      // Let the SDK finish its own transport retries before judging the final
      // response. Only a documented precondition failure permits another CAS.
      if (status === 200 && result.modified === true) return result;
      if (status === 412 && result.modified === false) return result;
      throw new Error('Preview budget write was not acknowledged.');
    },
  };
}
