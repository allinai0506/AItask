/**
 * Test helper for building real R22 optimistic concurrency preconditions
 * from live server `/api/e9-workbench/workflows/:workflowId/detail` responses.
 * Never bypasses or weakens server-side version checks.
 */

export type E9DraftRevisionPayload = {
  expectAbsent?: boolean;
  revisionToken?: string;
  processVersion?: string;
  processContentHash?: string;
  processRevisionSeq?: number;
  mappingVersion?: string;
  mappingContentHash?: string;
  mappingRevisionSeq?: number;
  ruleVersion?: string;
  ruleContentHash?: string;
  ruleRevisionSeq?: number;
  dependencyGraphHash?: string;
};

export type E9FreezeExpectedConfig = {
  workflowId: string;
  revisionToken: string;
  processVersion: string;
  processContentHash?: string;
  processRevisionSeq?: number;
  mappingVersion?: string;
  mappingContentHash?: string;
  mappingRevisionSeq?: number;
  ruleVersion?: string;
  ruleContentHash?: string;
  ruleRevisionSeq?: number;
  configFingerprint: string;
  validationRunId: string;
  testCaseSetFingerprint: string;
  dependencyGraphHash?: string;
};

export function buildExpectedRevisionFromDetail(
  detail: any,
  scope: 'mapping' | 'rules' | 'both' = 'both',
): E9DraftRevisionPayload {
  const rev = detail?.revision;
  if (!rev) return { expectAbsent: true };
  if (scope === 'mapping') {
    if (!rev.mappingVersion && !rev.mappingContentHash) return { expectAbsent: true };
    return {
      revisionToken: rev.revisionToken,
      processVersion: rev.processVersion,
      processContentHash: rev.processContentHash,
      processRevisionSeq: rev.processRevisionSeq,
      mappingVersion: rev.mappingVersion,
      mappingContentHash: rev.mappingContentHash,
      mappingRevisionSeq: rev.mappingRevisionSeq,
      dependencyGraphHash: rev.dependencyGraphHash,
    };
  }
  if (scope === 'rules') {
    if (!rev.ruleVersion && !rev.ruleContentHash) return { expectAbsent: true };
    return {
      revisionToken: rev.revisionToken,
      processVersion: rev.processVersion,
      processContentHash: rev.processContentHash,
      processRevisionSeq: rev.processRevisionSeq,
      ruleVersion: rev.ruleVersion,
      ruleContentHash: rev.ruleContentHash,
      ruleRevisionSeq: rev.ruleRevisionSeq,
      dependencyGraphHash: rev.dependencyGraphHash,
    };
  }
  if (!rev.processVersion && !rev.mappingVersion && !rev.ruleVersion) {
    return { expectAbsent: true };
  }
  return {
    revisionToken: rev.revisionToken,
    processVersion: rev.processVersion,
    processContentHash: rev.processContentHash,
    processRevisionSeq: rev.processRevisionSeq,
    mappingVersion: rev.mappingVersion,
    mappingContentHash: rev.mappingContentHash,
    mappingRevisionSeq: rev.mappingRevisionSeq,
    ruleVersion: rev.ruleVersion,
    ruleContentHash: rev.ruleContentHash,
    ruleRevisionSeq: rev.ruleRevisionSeq,
    dependencyGraphHash: rev.dependencyGraphHash,
  };
}

export function buildExpectedFreezeConfigFromDetail(detail: any): E9FreezeExpectedConfig {
  const rev = detail?.revision || {};
  const wfId = String(detail?.inventory?.workflowId ?? detail?.workflow?.workflowId ?? detail?.workflow?.workflow_id ?? rev.workflowId ?? '');
  return {
    workflowId: wfId,
    revisionToken: String(rev.revisionToken || ''),
    processVersion: String(rev.processVersion || ''),
    processContentHash: rev.processContentHash,
    processRevisionSeq: rev.processRevisionSeq,
    mappingVersion: rev.mappingVersion,
    mappingContentHash: rev.mappingContentHash,
    mappingRevisionSeq: rev.mappingRevisionSeq,
    ruleVersion: rev.ruleVersion,
    ruleContentHash: rev.ruleContentHash,
    ruleRevisionSeq: rev.ruleRevisionSeq,
    configFingerprint: String(rev.configFingerprint || detail?.currentFingerprint || detail?.latestValidation?.configFingerprint || ''),
    validationRunId: String(detail?.latestValidation?.id ?? detail?.latestValidation?.runId ?? ''),
    testCaseSetFingerprint: String(detail?.testCaseSetFingerprint ?? detail?.latestValidation?.casesHash ?? ''),
    dependencyGraphHash: rev.dependencyGraphHash,
  };
}

export async function fetchWorkflowDetail(
  baseUrl: string,
  workflowId: string,
  headers: Record<string, string>,
): Promise<any> {
  const res = await fetch(`${baseUrl}/api/e9-workbench/workflows/${encodeURIComponent(workflowId)}/detail`, {
    headers,
  });
  if (!res.ok) {
    const txt = await res.text().catch(() => '');
    throw new Error(`fetchWorkflowDetail(${workflowId}) failed: ${res.status} ${txt}`);
  }
  return res.json();
}

export async function fetchExpectedRevision(
  baseUrl: string,
  workflowId: string,
  headers: Record<string, string>,
  scope: 'mapping' | 'rules' | 'both' = 'both',
): Promise<E9DraftRevisionPayload> {
  const detail = await fetchWorkflowDetail(baseUrl, workflowId, headers);
  return buildExpectedRevisionFromDetail(detail, scope);
}

export async function fetchExpectedConfigurations(
  baseUrl: string,
  workflowIds: string[],
  headers: Record<string, string>,
): Promise<E9FreezeExpectedConfig[]> {
  const out: E9FreezeExpectedConfig[] = [];
  for (const wfId of workflowIds) {
    const detail = await fetchWorkflowDetail(baseUrl, wfId, headers);
    out.push(buildExpectedFreezeConfigFromDetail(detail));
  }
  return out;
}
