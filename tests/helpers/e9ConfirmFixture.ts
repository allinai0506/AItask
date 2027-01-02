import assert from 'node:assert/strict';

// Connected single-amount fixtures must go through the same read and confirmation as the UI.
export async function confirmFixtureAmount(origin: string, headers: HeadersInit, requestId: string, amount: string) {
  const root = origin + '/api/e9-workbench/workflows/301';
  const detail = await fetch(root + '/detail', { headers });
  const { revision } = await detail.json();
  const post = async (ticket?: string) => {
    const response = await fetch(root + '/mapping-proof', {
      method: 'POST', headers,
      body: JSON.stringify({ revisionToken: revision.revisionToken, requestId, expected: { amount }, ticket }),
    });
    const body = await response.json();
    assert.equal(response.status, 200, JSON.stringify(body));
    return body;
  };
  const preview = await post();
  assert.ok(preview.ticket);
  assert.equal((await post(preview.ticket)).confirmed, true);
}
