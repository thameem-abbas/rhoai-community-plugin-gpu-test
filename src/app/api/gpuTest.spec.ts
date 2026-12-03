import fixture from '../fixture.json';
import { ApiError, checkAccess, request } from './client';
import { buildJob, cleanupComplete, createRun, deleteRun, observeRun } from './gpuTest';
import { Job, Pod, Run } from './types';

const fetchMock = jest.fn();
const configured = { ...fixture, approved: true };
const desired = () => buildJob(fixture.namespace, 'run-1', configured);
const run = (): Run => ({ desired: desired() });
const persisted = (): Job => ({ ...desired(), metadata: { ...desired().metadata, uid: 'uid-1' },
  spec: { ...desired().spec, selector: { matchLabels: { 'batch.kubernetes.io/controller-uid': 'uid-1' } } } });
const response = (data: unknown, status = 200, type = 'application/json') => ({
  ok: status >= 200 && status < 300, status, statusText: 'Error',
  headers: { get: () => type }, text: async () => type.includes('json') ? JSON.stringify(data) : String(data),
});
const reply = (data: unknown, status = 200, type?: string) => fetchMock.mockResolvedValueOnce(response(data, status, type));
const absent = () => reply({ reason: 'NotFound' }, 404);
const pod = (): Pod => ({ metadata: { name: 'owned-pod', namespace: fixture.namespace,
  ownerReferences: [{ kind: 'Job', uid: 'uid-1', controller: true }] }, spec: desired().spec.template.spec,
  status: { phase: 'Succeeded', containerStatuses: [{ name: 'vectoradd', state: { terminated: { exitCode: 0 } } }] } });

beforeEach(() => { fetchMock.mockReset(); global.fetch = fetchMock; });

test('fixture rejects unapproved scheduling and pins one GPU with bounded non-root execution', () => {
  expect(() => buildJob(fixture.namespace, 'run', fixture)).toThrow('requires verified');
  expect(() => buildJob(fixture.namespace, 'run', { ...configured, scheduling: 'queue' })).toThrow();
  expect(() => buildJob('other', 'run', configured)).toThrow('approved workload');
  const job = desired();
  expect(job.spec).toMatchObject({ completions: 1, parallelism: 1, backoffLimit: 0, activeDeadlineSeconds: 180, ttlSecondsAfterFinished: 600 });
  expect(job.spec.template.spec).toMatchObject({ automountServiceAccountToken: false, securityContext: { runAsNonRoot: true } });
  expect(job.spec.template.spec.containers[0].resources).toMatchObject({ requests: { 'nvidia.com/gpu': 1 }, limits: { 'nvidia.com/gpu': 1 } });
});

test('permission denial blocks access and log review uses a subresource', async () => {
  fetchMock.mockResolvedValue(response({ status: { allowed: false, reason: 'denied' } }));
  await expect(checkAccess(fixture.namespace)).rejects.toMatchObject({ code: 403 });
  const bodies = fetchMock.mock.calls.map(call => JSON.parse(call[1].body));
  expect(bodies.some(b => b.spec.resourceAttributes.resource === 'pods' && b.spec.resourceAttributes.subresource === 'log')).toBe(true);
});

test('create validates original manifest and independently confirms returned UID, accepting HTTP 200', async () => {
  absent(); reply(persisted()); reply(persisted()); reply(persisted());
  const save = jest.fn();
  await expect(createRun(run(), save)).resolves.toMatchObject({ metadata: { uid: 'uid-1' } });
  expect(fetchMock.mock.calls.map(c => [c[0], c[1].method])).toEqual([
    [expect.stringContaining('/jobs/configiq-gpu-smoke'), 'GET'],
    [expect.stringContaining('/jobs?dryRun=All'), 'POST'],
    [expect.stringMatching(/\/jobs$/), 'POST'],
    [expect.stringContaining('/jobs/configiq-gpu-smoke'), 'GET'],
  ]);
  expect(JSON.parse(fetchMock.mock.calls[2][1].body).metadata.uid).toBeUndefined();
  expect(save).toHaveBeenCalledWith({ desired: desired(), uid: 'uid-1' });
});

test('failed dry-run never falls through to real POST', async () => {
  absent(); reply({ reason: 'Forbidden', message: 'quota' }, 403);
  await expect(createRun(run(), jest.fn())).rejects.toMatchObject({ code: 403 });
  expect(fetchMock).toHaveBeenCalledTimes(2);
});

test.each(['conflict', 'lost response'])('%s recovers same run without a new-name POST', async reason => {
  absent(); reply(persisted());
  if (reason === 'conflict') reply({ reason: 'AlreadyExists' }, 409);
  else fetchMock.mockRejectedValueOnce(new TypeError('Network failure'));
  reply(persisted()); reply(persisted());
  await expect(createRun(run(), jest.fn())).resolves.toMatchObject({ metadata: { uid: 'uid-1' } });
  expect(fetchMock.mock.calls.filter(c => c[1].method === 'POST' && !c[0].includes('dryRun'))).toHaveLength(1);
});

test('repeat/reload of completed matching run only observes; foreign conflict is never deleted', async () => {
  const job = persisted(); job.status = { conditions: [{ type: 'Complete', status: 'True' }] };
  reply(job);
  await createRun(run(), jest.fn());
  expect(fetchMock).toHaveBeenCalledTimes(1);
  job.metadata.annotations = { 'configiq-gpu-test/run-id': 'foreign' };
  reply(job);
  await expect(createRun(run(), jest.fn())).rejects.toMatchObject({ code: 409 });
  expect(fetchMock.mock.calls.every(c => c[1].method === 'GET')).toBe(true);
});

test('UID is retained for safe cleanup when admission changes requested fields', async () => {
  absent(); reply(persisted());
  const changed = persisted(); changed.spec.parallelism = 2; reply(changed);
  const save = jest.fn();
  await expect(createRun(run(), save)).rejects.toMatchObject({ code: 409 });
  expect(save).toHaveBeenCalledWith(expect.objectContaining({ uid: 'uid-1' }));
});

test('cleanup uses captured namespace, foreground deletion and UID precondition, and waits for Pods', async () => {
  const tracked = { ...run(), uid: 'uid-1' };
  reply({ kind: 'Status', status: 'Success' });
  await deleteRun(tracked);
  expect(fetchMock.mock.calls[0][0]).toContain(`/namespaces/${fixture.namespace}/jobs/`);
  expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toMatchObject({ propagationPolicy: 'Foreground', preconditions: { uid: 'uid-1' } });
  absent(); reply({ items: [pod()] });
  await expect(cleanupComplete(tracked)).resolves.toBe(false);
  absent(); reply({ items: [] });
  await expect(cleanupComplete(tracked)).resolves.toBe(true);
});

test('cleanup conflict cannot delete a replacement', async () => {
  reply({ reason: 'Conflict' }, 409);
  await expect(deleteRun({ ...run(), uid: 'old' })).rejects.toMatchObject({ code: 409 });
  expect(fetchMock).toHaveBeenCalledTimes(1);
});

test('GPU proof requires Job condition, owned exit 0, GPU request and finite sample logs', async () => {
  const job = persisted(); job.status = { conditions: [{ type: 'Complete', status: 'True' }] };
  reply(job); reply({ items: [pod()] }); reply('CUDA kernel launch\nTest PASSED', 200, 'text/plain');
  const observed = await observeRun({ ...run(), uid: 'uid-1' });
  expect(observed.state).toBe('Complete');
  expect(fetchMock.mock.calls[2][0]).toContain('tailLines=100&limitBytes=16384');
  expect(fetchMock.mock.calls[2][1].headers.Accept).toBe('text/plain');
});

test('foreign Pods, missing logs, and mere active allocation cannot establish success', async () => {
  const job = persisted(); job.status = { conditions: [{ type: 'Complete', status: 'True' }] };
  const foreign = pod(); foreign.metadata.ownerReferences![0].uid = 'foreign';
  reply(job); reply({ items: [foreign] });
  expect((await observeRun({ ...run(), uid: 'uid-1' })).state).toBe('Observation unavailable');
  reply(job); reply({ items: [pod()] }); reply({ reason: 'Forbidden' }, 403);
  expect((await observeRun({ ...run(), uid: 'uid-1' })).state).toBe('Observation unavailable');
  reply(persisted()); reply({ items: [] });
  expect((await observeRun({ ...run(), uid: 'uid-1' })).state).toBe('Queued/Pending');
});

test('failed and suspended Jobs are represented accurately', async () => {
  const job = persisted(); job.status = { conditions: [{ type: 'Failed', status: 'True', reason: 'DeadlineExceeded' }] };
  reply(job); reply({ items: [] });
  expect(await observeRun({ ...run(), uid: 'uid-1' })).toMatchObject({ state: 'Failed', message: expect.stringContaining('DeadlineExceeded') });
  job.status = {}; job.spec.suspend = true;
  reply(job); reply({ items: [] });
  expect(await observeRun({ ...run(), uid: 'uid-1' })).toMatchObject({ state: 'Queued/Pending', message: expect.stringContaining('queue wait') });
});

test.each([401, 403, 404, 409, 422])('preserves Kubernetes error %s', async code => {
  reply({ reason: 'TypedReason', message: 'details', details: { causes: [] } }, code);
  await expect(request('/test')).rejects.toMatchObject({ code, reason: 'TypedReason', details: { causes: [] } });
});

test('login HTML is not interpreted as successful JSON', async () => {
  reply('<html>login</html>', 200, 'text/html');
  await expect(request('/test')).rejects.toEqual(expect.any(ApiError));
});
