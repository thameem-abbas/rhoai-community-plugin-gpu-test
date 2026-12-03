import { ApiError, request } from './client';
import { Fixture, Job, Observation, Pod, Run } from './types';

const runAnnotation = 'configiq-gpu-test/run-id';
const managed = { 'app.kubernetes.io/managed-by': 'configiq-gpu-test' };
export const jobName = 'configiq-gpu-smoke';
export const validNamespace = (s: string) => s.length <= 63 && /^[a-z0-9]([-a-z0-9]*[a-z0-9])?$/.test(s);

export function buildJob(namespace: string, runId: string, fixture: Fixture): Job {
  if (!validNamespace(namespace) || namespace !== fixture.namespace) throw new Error('Select the approved workload namespace.');
  if (!fixture.approved || fixture.scheduling !== 'direct' || fixture.resourceKey !== 'nvidia.com/gpu' || fixture.unit !== 'one physical GPU') {
    throw new Error('Fixture requires verified NVIDIA whole-GPU direct scheduling; queue and DRA adapters are not configured.');
  }
  if (!/@sha256:[a-f0-9]{64}$/.test(fixture.image)) throw new Error('Compute image must be digest-pinned.');
  if (!runId) throw new Error('Run identity is required.');
  return {
    apiVersion: 'batch/v1', kind: 'Job',
    metadata: { name: jobName, namespace, labels: managed, annotations: { [runAnnotation]: runId } },
    spec: {
      completions: 1, parallelism: 1, backoffLimit: 0, activeDeadlineSeconds: 180, ttlSecondsAfterFinished: 600,
      template: { metadata: { labels: managed }, spec: {
        restartPolicy: 'Never', automountServiceAccountToken: false,
        securityContext: { runAsNonRoot: true, seccompProfile: { type: 'RuntimeDefault' } },
        nodeSelector: fixture.nodeSelector, tolerations: fixture.tolerations,
        ...(fixture.runtimeClassName ? { runtimeClassName: fixture.runtimeClassName } : {}),
        ...(fixture.imagePullSecrets.length ? { imagePullSecrets: fixture.imagePullSecrets } : {}),
        containers: [{ name: 'vectoradd', image: fixture.image,
          securityContext: { allowPrivilegeEscalation: false, capabilities: { drop: ['ALL'] } },
          resources: {
            requests: { cpu: '100m', memory: '128Mi', [fixture.resourceKey]: 1 },
            limits: { cpu: '1', memory: '512Mi', [fixture.resourceKey]: 1 },
          },
        }],
      } },
    },
  };
}

const collection = (ns: string) => `/apis/batch/v1/namespaces/${encodeURIComponent(ns)}/jobs`;
const named = (run: Run) => `${collection(run.desired.metadata.namespace)}/${encodeURIComponent(run.desired.metadata.name)}`;

function assertJob(value: Job, run: Run): void {
  if (value?.apiVersion !== 'batch/v1' || value?.kind !== 'Job' || !value.metadata?.uid || !value.spec?.template ||
      value.metadata.name !== run.desired.metadata.name || value.metadata.namespace !== run.desired.metadata.namespace) {
    throw new ApiError(0, 'InvalidResponse', 'Expected the named Job with a UID.');
  }
}

// Admission may add fields; it must not change requested fields. Kubernetes quantities
// may round-trip numeric extended resource counts as strings.
export function containsDesired(actual: unknown, desired: unknown): boolean {
  if (desired !== null && typeof desired === 'object') {
    if (actual === null || typeof actual !== 'object') return false;
    if (Array.isArray(desired)) return Array.isArray(actual) && desired.every((v, i) => containsDesired(actual[i], v));
    return Object.entries(desired).every(([k, v]) => containsDesired((actual as Record<string, unknown>)[k], v));
  }
  return actual === desired || (typeof desired === 'number' && actual === String(desired));
}

export function assertMatching(job: Job, run: Run): void {
  assertJob(job, run);
  if ((run.uid && job.metadata.uid !== run.uid) ||
      job.metadata.annotations?.[runAnnotation] !== run.desired.metadata.annotations?.[runAnnotation] ||
      !containsDesired(job.spec, run.desired.spec)) {
    throw new ApiError(409, 'Conflict', 'The named Job belongs to another run or its desired specification changed. No write performed.');
  }
}

export async function getJob(run: Run, signal?: AbortSignal): Promise<Job | undefined> {
  try {
    const job = await request<Job>(named(run), { signal });
    assertJob(job, run);
    return job;
  } catch (e) {
    if (e instanceof ApiError && e.code === 404) return undefined;
    throw e;
  }
}

// A recovered POST is observed, never replaced. Persist `run` BEFORE invoking this.
export async function createRun(run: Run, persist: (run: Run) => void): Promise<Job> {
  const existing = await getJob(run);
  if (existing) { assertMatching(existing, run); persist({ ...run, uid: existing.metadata.uid }); return existing; }
  if (run.uid || run.deleted) throw new Error('Tracked Job is no longer present. Confirm cleanup and explicitly start a new run.');
  const validated = await request<Job>(`${collection(run.desired.metadata.namespace)}?dryRun=All`, { method: 'POST', body: run.desired });
  if (validated.kind !== 'Job' || validated.metadata?.name !== run.desired.metadata.name) throw new Error('Invalid dry-run response.');
  let created: Job;
  try {
    created = await request<Job>(collection(run.desired.metadata.namespace), { method: 'POST', body: run.desired });
  } catch (e) {
    // Only conflicts and ambiguous transport/server failures are recoverable here.
    if (e instanceof ApiError && e.code > 0 && e.code < 500 && e.code !== 409) throw e;
    const recovered = await getJob(run);
    if (!recovered) throw e;
    assertMatching(recovered, run);
    created = recovered;
  }
  assertJob(created, run);
  const tracked = { ...run, uid: created.metadata.uid };
  persist(tracked);
  assertMatching(created, tracked);
  const confirmed = await getJob(tracked);
  if (!confirmed) throw new Error('Creation returned a UID, but independent GET found no Job.');
  assertMatching(confirmed, tracked);
  return confirmed;
}

export async function ownedPods(run: Run, job?: Job, signal?: AbortSignal): Promise<Pod[]> {
  if (!run.uid) throw new Error('Cannot identify owned Pods without Job UID.');
  const selector = job?.spec.selector;
  if (selector?.matchExpressions?.length) throw new Error('Unsupported Job selector expressions.');
  const labels = selector?.matchLabels || { 'batch.kubernetes.io/controller-uid': run.uid };
  const query = new URLSearchParams({ labelSelector: Object.entries(labels).map(([k, v]) => `${k}=${v}`).join(',') });
  const response = await request<{ items: Pod[] }>(`/api/v1/namespaces/${encodeURIComponent(run.desired.metadata.namespace)}/pods?${query}`, { signal });
  if (!Array.isArray(response.items)) throw new Error('Invalid Pod list.');
  return response.items.filter(pod => pod.metadata?.ownerReferences?.some(owner => owner.kind === 'Job' && owner.uid === run.uid && owner.controller === true));
}

export async function observeRun(run: Run, signal?: AbortSignal): Promise<Observation> {
  const job = await getJob(run, signal);
  if (!job) return { state: 'Observation unavailable', message: 'Job no longer present (possibly TTL cleanup). Success cannot be inferred.', logs: {}, terminal: true };
  assertMatching(job, run);
  const pods = await ownedPods(run, job, signal);
  const logs: Record<string, string> = {};
  let logError = '';
  for (const pod of pods) {
    const container = pod.status?.containerStatuses?.find(c => c.name === 'vectoradd');
    if (!container?.state.terminated) continue;
    const query = new URLSearchParams({ container: 'vectoradd', tailLines: '100', limitBytes: '16384' });
    try {
      logs[pod.metadata.name] = await request<string>(`/api/v1/namespaces/${encodeURIComponent(run.desired.metadata.namespace)}/pods/${encodeURIComponent(pod.metadata.name)}/log?${query}`, { text: true, signal });
    } catch (e) { logError = String(e); }
  }
  const conditions = job.status?.conditions || [];
  const failed = conditions.find(c => c.type === 'Failed' && c.status === 'True');
  const complete = conditions.some(c => c.type === 'Complete' && c.status === 'True');
  const diagnostics = pods.flatMap(p => [
    ...(p.status?.conditions || []).filter(c => c.status !== 'True').map(c => `${c.reason || c.type}: ${c.message || ''}`),
    ...(p.status?.containerStatuses || []).map(c => c.state.waiting || c.state.terminated).filter(Boolean).map(s => `${s?.reason || ''}: ${s?.message || ''}`),
  ]).filter(s => s !== ': ').join('\n');
  const base = { job, pods, logs };
  if (failed) return { ...base, state: 'Failed', message: `${failed.reason || 'Failed'}: ${failed.message || diagnostics}`, terminal: true };
  if (complete) {
    const successful = pods.some(p => {
      const c = p.status?.containerStatuses?.find(s => s.name === 'vectoradd');
      const spec = p.spec.containers.find(s => s.name === 'vectoradd');
      return c?.state.terminated?.exitCode === 0 &&
        spec?.image === run.desired.spec.template.spec.containers[0].image &&
        Number(spec?.resources?.requests?.['nvidia.com/gpu']) === 1 &&
        Number(spec?.resources?.limits?.['nvidia.com/gpu']) === 1 &&
        logs[p.metadata.name]?.includes('Test PASSED');
    });
    return successful && !logError
      ? { ...base, state: 'Complete', message: 'Job Complete=True; owned vectoradd container exited 0 with one GPU unit and Test PASSED.', terminal: true }
      : { ...base, state: 'Observation unavailable', message: `Job is complete but GPU proof is incomplete. ${logError || 'Missing owned-container exit, GPU request, or Test PASSED output.'}`, terminal: true };
  }
  if (job.spec.suspend) return { ...base, state: 'Queued/Pending', message: 'Job suspended. Active deadline/TTL do not bound queue wait. Use cleanup to cancel.' };
  const running = pods.some(p => p.status?.containerStatuses?.some(c => c.name === 'vectoradd' && c.state.running));
  return { ...base, state: running ? 'Running' : 'Queued/Pending', message: diagnostics || (pods.length ? 'Waiting for computation and Job terminal condition.' : 'No owned Pod yet. Pod admission may have failed; inspect Job events.') };
}

export async function deleteRun(run: Run): Promise<void> {
  if (!run.uid) throw new Error('Recover the Job UID before cleanup.');
  // UID precondition is the write boundary, even if the name has been reused.
  try {
    await request(named(run), { method: 'DELETE', body: {
      apiVersion: 'v1', kind: 'DeleteOptions', propagationPolicy: 'Foreground', preconditions: { uid: run.uid },
    } });
  } catch (e) { if (!(e instanceof ApiError && e.code === 404)) throw e; }
}

export async function cleanupComplete(run: Run, signal?: AbortSignal): Promise<boolean> {
  const job = await getJob(run, signal);
  if (job && job.metadata.uid !== run.uid) throw new ApiError(409, 'Conflict', 'Job name was reused; replacement was not deleted.');
  const pods = await ownedPods(run, undefined, signal);
  return !job && pods.length === 0;
}
