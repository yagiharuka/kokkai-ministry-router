// Only for the direct preview runner and its tests. The public site keeps its
// own API URL and browser CORS checks.
import assert from 'node:assert/strict';

export const searchSiteOrigin = 'https://yagiharuka.github.io';
export const productionSearchApi = 'https://kokkai-ministry-router.haru620328.workers.dev/api';
export const previewSearchApi = 'https://ai-search-check-kokkai-ministry-router.haru620328.workers.dev/api';
export const previewSearchVersion = 12;

export function searchCodeForPreview(source) {
  const declaration = "const searchApi = '" + productionSearchApi + "';";
  const parts = source.split(declaration);
  assert.equal(parts.length, 2, 'Expected exactly one production search endpoint to replace');
  return parts.join("const searchApi = '" + previewSearchApi + "';");
}

export function searchPreviewTransport(send, { approvedModelCalls = 0 } = {}) {
  assert(Number.isInteger(approvedModelCalls) && approvedModelCalls >= 0 && approvedModelCalls <= 5);
  let usable = false, stopped = false, calls = 0;

  return async (url, options = {}) => {
    const statusRequest = url === previewSearchApi + '/status';
    const modelRequest = url === previewSearchApi + '/search-plan' || url === previewSearchApi + '/search-pairs';
    assert(statusRequest || modelRequest, 'Request must target the dedicated preview Worker');
    const method = options.method ?? 'GET';
    assert.equal(method, statusRequest ? 'GET' : 'POST');
    if (statusRequest) {
      assert(!options.body, 'The status check must be read-only');
      usable = false;
    } else {
      assert(usable && !stopped, 'Preview status is not ready for inference');
      assert(calls < approvedModelCalls, 'No approved model calls remaining');
      calls++;
    }

    const headers = new Headers({ Origin: searchSiteOrigin });
    if (modelRequest) headers.set('Content-Type', 'text/plain;charset=UTF-8');
    try {
      const response = await send(url, { ...options, headers, credentials: 'omit', redirect: 'error' });
      assert(!response.redirected && (!response.url || response.url === url), 'Unexpected preview redirect');
      assert.equal(response.headers.get('Access-Control-Allow-Origin'), searchSiteOrigin, 'Unexpected preview CORS origin');
      if (statusRequest) {
        assert(response.ok, 'Preview status is unavailable');
        const status = await response.clone().json();
        assert.equal(status.search_plan_version, previewSearchVersion, 'Unexpected preview search contract');
        assert.equal(status.paid_fallback, false, 'Paid fallback is enabled or unknown');
        usable = status.model_ready === true && status.can_analyze === true;
      } else if (response.status === 429) {
        // Avoid a second inference after a free quota or rate-limit error.
        stopped = true;
      }
      return response;
    } catch (error) {
      if (modelRequest) stopped = true;
      throw error;
    }
  };
}
