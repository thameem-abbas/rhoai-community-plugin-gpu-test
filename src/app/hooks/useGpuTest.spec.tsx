import { act, renderHook, waitFor } from '@testing-library/react';
import fixture from '../fixture.json';
import { checkAccess } from '../api/client';
import { buildJob, createRun, observeRun } from '../api/gpuTest';
import { useGpuTest } from './useGpuTest';

jest.mock('../api/client', () => ({ checkAccess: jest.fn() }));
jest.mock('../api/gpuTest', () => ({
  ...jest.requireActual('../api/gpuTest'), createRun: jest.fn(), observeRun: jest.fn(),
}));
const access = jest.mocked(checkAccess);
const create = jest.mocked(createRun);
const configured = { ...fixture, approved: true };
beforeEach(() => { localStorage.clear(); jest.clearAllMocks(); access.mockResolvedValue(); });

test('stale namespace permission result cannot enable Run', async () => {
  let resolveOld!: () => void;
  access.mockImplementationOnce(() => new Promise(resolve => { resolveOld = resolve; }));
  access.mockRejectedValueOnce(new Error('Denied in new namespace'));
  const { result } = renderHook(() => useGpuTest(configured));
  act(() => result.current.setNamespace('other'));
  await waitFor(() => expect(result.current.permission.message).toContain('Denied'));
  await act(async () => resolveOld());
  expect(result.current.canRun).toBe(false);
  expect(result.current.permission.namespace).toBe('other');
});

test('denied access never invokes create', async () => {
  access.mockRejectedValue(new Error('Denied'));
  const { result } = renderHook(() => useGpuTest(configured));
  await waitFor(() => expect(result.current.permission.message).toContain('Denied'));
  await act(async () => { await result.current.start(); });
  expect(create).not.toHaveBeenCalled();
});

test('double click is locked synchronously and identity persists before POST', async () => {
  let rejectCreate!: (e: Error) => void;
  create.mockImplementation(() => new Promise((_, reject) => { rejectCreate = reject; }));
  const { result } = renderHook(() => useGpuTest(configured));
  await waitFor(() => expect(result.current.canRun).toBe(true));
  act(() => { void result.current.start(); void result.current.start(); });
  expect(create).toHaveBeenCalledTimes(1);
  expect(localStorage.length).toBe(1);
  await act(async () => rejectCreate(new Error('Response lost')));
  expect(result.current.run?.desired.metadata.annotations?.['configiq-gpu-test/run-id']).toBeTruthy();
});

test('reload observes saved UID without create; reads do not overlap and unmount aborts', async () => {
  jest.useFakeTimers();
  const saved = { desired: buildJob(fixture.namespace, 'saved-run', configured), uid: 'saved-uid' };
  localStorage.setItem('configiq-gpu-test/run-v1', JSON.stringify(saved));
  let finish!: (v: Awaited<ReturnType<typeof observeRun>>) => void;
  jest.mocked(observeRun).mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  const { unmount } = renderHook(() => useGpuTest(configured));
  await act(async () => { await jest.advanceTimersByTimeAsync(10000); });
  expect(observeRun).toHaveBeenCalledTimes(1);
  expect(create).not.toHaveBeenCalled();
  const signal = jest.mocked(observeRun).mock.calls[0][1]!;
  unmount();
  expect(signal.aborted).toBe(true);
  await act(async () => { finish({ state: 'Queued/Pending', message: 'Pending', logs: {} }); });
  await act(async () => { await jest.advanceTimersByTimeAsync(10000); });
  expect(observeRun).toHaveBeenCalledTimes(1);
  jest.useRealTimers();
});

test('observation deadline stops reads without cancelling the Job', async () => {
  jest.useFakeTimers();
  localStorage.setItem('configiq-gpu-test/run-v1', JSON.stringify({
    desired: buildJob(fixture.namespace, 'saved-run', configured), uid: 'saved-uid',
  }));
  jest.mocked(observeRun).mockResolvedValue({ state: 'Queued/Pending', message: 'Pending', logs: {} });
  const { result, unmount } = renderHook(() => useGpuTest(configured));
  await act(async () => { await jest.advanceTimersByTimeAsync(242000); });
  expect(result.current.observation?.message).toContain('NOT cancelled');
  const calls = jest.mocked(observeRun).mock.calls.length;
  await act(async () => { await jest.advanceTimersByTimeAsync(10000); });
  expect(observeRun).toHaveBeenCalledTimes(calls);
  expect(create).not.toHaveBeenCalled();
  unmount();
  jest.useRealTimers();
});
