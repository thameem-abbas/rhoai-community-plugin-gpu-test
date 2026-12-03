import React from 'react';
import { Alert, Button, Title } from '@patternfly/react-core';
import CommunityBanner from './components/CommunityBanner';
import fixture from './fixture.json';
import { useGpuTest } from './hooks/useGpuTest';
import './gpuTest.css';

const App: React.FC = () => {
  const test = useGpuTest(fixture);
  return <div className="community-plugin-layout">
    <CommunityBanner />
    <main className="gpu-test">
      <Title headingLevel="h1">Single-GPU computation test</Title>
      <p>Create one bounded Kubernetes Job through your dashboard session.</p>
      {!fixture.approved && <Alert variant="warning" isInline title="Fixture awaiting cluster verification">
        Run is disabled until the image, whole-GPU resource, driver, SCC and direct-scheduling policy are verified.
      </Alert>}
      <label htmlFor="namespace">Workload namespace</label>
      <input id="namespace" value={test.namespace} disabled={!!test.run || test.busy}
        onChange={e => test.setNamespace(e.target.value)} />
      <p role="status">{test.permission.namespace === test.namespace ? test.permission.message : 'Checking permissions…'}</p>
      <dl>
        <dt>Allocation</dt><dd>{fixture.unit} ({fixture.resourceKey}: 1), {fixture.scheduling} scheduling</dd>
        <dt>Image</dt><dd><code>{fixture.image}</code></dd>
        <dt>Bounds</dt><dd>180-second active deadline; no ordinary retries; finished Job TTL 600 seconds.</dd>
      </dl>
      <div className="gpu-test-actions">
        <Button isDisabled={!test.canRun} onClick={() => void test.start()}>{test.run ? 'Recover / retry same run' : 'Run'}</Button>
        <Button variant="secondary" isDisabled={!test.canClean} onClick={() => void test.remove()}>Cancel / clean up</Button>
        <Button variant="secondary" isDisabled={test.busy} onClick={test.refresh}>Refresh observation / permissions</Button>
        {test.run?.deleted && <Button variant="secondary" onClick={test.newRun}>New run</Button>}
      </div>
      <p>Run performs a server dry-run before creation. Validation does not prove Pod admission or GPU availability.</p>
      <p>Closing this page or an observation timeout does not cancel the Job. Use cleanup to cancel; suspended Jobs have no queue-wait bound.</p>
      {test.run && <p>Tracked run: <code>{test.run.desired.metadata.namespace}/{test.run.desired.metadata.name}</code><br />
        UID: <code>{test.run.uid || 'not yet confirmed — recover this same run'}</code></p>}
      {test.observation && <section aria-live="polite">
        <Title headingLevel="h2">{test.observation.state}</Title>
        <pre>{test.observation.message}</pre>
        {Object.entries(test.observation.logs).map(([pod, log]) => <div key={pod}><h3>{pod}</h3><pre>{log}</pre></div>)}
      </section>}
      {test.run && <details><summary>Frozen desired manifest</summary><pre>{JSON.stringify(test.run.desired, null, 2)}</pre></details>}
      {test.observation?.job && <details><summary>Observed Job and owned Pods (includes admission changes)</summary>
        <pre>{JSON.stringify({ job: test.observation.job, pods: test.observation.pods }, null, 2)}</pre>
      </details>}
    </main>
  </div>;
};
export default App;
