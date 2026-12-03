import { useEffect, useRef, useState } from 'react';
import { checkAccess } from '../api/client';
import { buildJob, cleanupComplete, createRun, deleteRun, observeRun, validNamespace } from '../api/gpuTest';
import { Fixture, Observation, Run } from '../api/types';

const storageKey = 'configiq-gpu-test/run-v1';
const unavailable = (message: string): Observation => ({ state: 'Observation unavailable', message, logs: {} });

export function useGpuTest(fixture: Fixture) {
  const [namespace, setNamespace] = useState(fixture.namespace);
  const [permission, setPermission] = useState({ namespace: '', allowed: false, message: 'Checking permissions…' });
  const [run, setRun] = useState<Run>();
  const [ready, setReady] = useState(false);
  const [busy, setBusy] = useState(false);
  const [observation, setObservation] = useState<Observation>();
  const [cleanup, setCleanup] = useState(false);
  const [epoch, setEpoch] = useState(0);
  const inFlight = useRef(false);
  const mounted = useRef(true);

  const persist = (next: Run) => {
    // Never submit unless retry identity survives a reload. Contains no credentials.
    localStorage.setItem(storageKey, JSON.stringify(next));
    if (mounted.current) setRun(next);
  };

  useEffect(() => {
    mounted.current = true;
    try {
      const value = localStorage.getItem(storageKey);
      if (value) {
        const saved: Run = JSON.parse(value);
        if (saved.desired?.kind !== 'Job' || saved.desired?.metadata?.name !== 'configiq-gpu-smoke' ||
            !validNamespace(saved.desired.metadata.namespace) || !saved.desired.metadata.annotations?.['configiq-gpu-test/run-id']) {
          throw new Error('Invalid saved run. Inspect browser storage before proceeding.');
        }
        setRun(saved);
        setNamespace(saved.desired.metadata.namespace);
        if (saved.deleted) setObservation({ state: 'Deleted', message: 'Previous cleanup confirmed.', logs: {}, terminal: true });
      }
      setReady(true);
    } catch (e) { setObservation(unavailable(String(e))); }
    return () => { mounted.current = false; };
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    let current = true;
    setPermission({ namespace, allowed: false, message: 'Checking permissions…' });
    if (!validNamespace(namespace)) {
      setPermission({ namespace, allowed: false, message: 'Invalid namespace.' });
      return () => { current = false; controller.abort(); };
    }
    checkAccess(namespace, controller.signal).then(() => {
      if (current) setPermission({ namespace, allowed: true, message: 'Required namespace permissions allowed.' });
    }).catch(e => {
      if (current) setPermission({ namespace, allowed: false, message: String(e) });
    });
    return () => { current = false; controller.abort(); };
  }, [namespace, epoch]);

  useEffect(() => {
    if (!run?.uid || run.deleted || busy) return;
    const controller = new AbortController();
    let current = true;
    let timer: ReturnType<typeof setTimeout>;
    const deadline = Date.now() + (cleanup ? 60000 : 240000);
    const poll = async () => {
      try {
        if (cleanup) {
          if (await cleanupComplete(run, controller.signal)) {
            if (current) {
              persist({ ...run, deleted: true });
              setCleanup(false);
              setObservation(old => ({ state: 'Deleted', message: 'Job and owned Pods are absent.', logs: old?.logs || {}, terminal: true }));
            }
            return;
          }
        } else {
          const next = await observeRun(run, controller.signal);
          if (!current) return;
          setObservation(next);
          if (next.terminal) return;
        }
        if (!current) return;
        if (Date.now() >= deadline) {
          setObservation(old => ({ ...unavailable('Observation timed out. The cluster Job is NOT cancelled. Refresh observation or use explicit cleanup.'), logs: old?.logs || {} }));
          return;
        }
        timer = setTimeout(poll, 2000);
      } catch (e) {
        if (current) setObservation(old => ({ ...unavailable(String(e)), logs: old?.logs || {} }));
      }
    };
    void poll();
    return () => { current = false; controller.abort(); clearTimeout(timer); };
  }, [run, busy, cleanup, epoch]);

  const allowed = ready && permission.namespace === namespace && permission.allowed;
  const perform = async (action: () => Promise<void>) => {
    if (inFlight.current || !allowed) return;
    inFlight.current = true;
    setBusy(true);
    try { await action(); }
    catch (e) { if (mounted.current) setObservation(unavailable(String(e))); }
    finally { inFlight.current = false; if (mounted.current) setBusy(false); }
  };
  const start = () => perform(async () => {
    if (run?.deleted) throw new Error('Choose New run after cleanup.');
    const current = run || { desired: buildJob(namespace, crypto.randomUUID(), fixture) };
    persist(current);
    const job = await createRun(current, persist);
    if (mounted.current) setObservation({ state: 'Created', message: `Independent GET confirmed UID ${job.metadata.uid}.`, logs: {}, job });
  });
  const remove = () => perform(async () => {
    if (!run?.uid) return;
    await deleteRun(run);
    if (mounted.current) {
      setCleanup(true);
      setObservation(old => ({ state: 'Created', message: 'Deletion requested; waiting for Job and owned Pods to disappear.', logs: old?.logs || {} }));
    }
  });
  const newRun = () => {
    if (!run?.deleted || inFlight.current) return;
    try {
      localStorage.removeItem(storageKey);
      setRun(undefined); setObservation(undefined); setCleanup(false);
    } catch (e) { setObservation(unavailable(String(e))); }
  };
  return {
    namespace, setNamespace, run, busy, observation, permission,
    canRun: allowed && fixture.approved && namespace === fixture.namespace && !busy && !run?.uid && !run?.deleted,
    canClean: allowed && !!run?.uid && !run.deleted && !busy,
    start, remove, newRun, refresh: () => setEpoch(e => e + 1),
  };
}
