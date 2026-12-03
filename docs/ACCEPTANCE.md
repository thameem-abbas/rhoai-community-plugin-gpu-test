# Acceptance and evidence

## Preflight

Record the installed dashboard/operator versions and exact image digests outside
the public repository. Verify module federation dependency compatibility and the
registration contract. Confirm the real dashboard user, workload namespace, image
pull access, GPU driver/device plugin, physical-GPU resource semantics, scheduling
policy and restricted SCC behavior. Get authorization for deployment, registration,
rollout, the live Job and its cleanup.

## Browser procedure

1. Sign into the real dashboard. Open Community plugins → GPU test.
2. Confirm namespace and fixture. Required access reviews must all allow the user.
3. Open the browser Network panel. Do not export an unredacted HAR: it can contain
   session cookies and authorization headers.
4. Click **Run** once. Record the dry-run request and its response; verify it precedes
   the real create. Dry-run validation failure must stop creation.
5. Record the real Job POST's method/path/body and returned namespace/name/UID.
   The browser-facing status may be 200. Identify the independent GET with that UID.
   This establishes **API proof**. A Pending Job is not GPU proof.
6. Inspect the owned Pod's owner UID, admitted specification, GPU requests/limits,
   scheduling and vectoradd termination. Require exit 0, `Test PASSED`, and Job
   `Complete=True`. Save finite output before TTL expiry. This establishes **GPU proof**.
7. Repeat click/reload and confirm the same run is observed without a second Job.
8. Click **Cancel / clean up**. Verify the DELETE contains foreground propagation and
   the tracked UID precondition. Wait for **Deleted**: Job and owned Pods are absent.
9. Confirm no test GPU allocation remains. Choose **New run** only for a separately
   authorized repeat.

## Evidence handling

Retain only sanitized method/path, relevant resource fields, UIDs, status, finite
logs and timestamps. Never retain auth headers, cookies, tokens or credentials.
Host-specific origins/FQDNs and raw cluster output belong outside this public repo.
The ignored `evidence/` directory is for local work only; review before any publication.

Report API proof and GPU proof separately. Record unavailable GPUs, absent dashboard,
access denial, SCC/image incompatibility or observation failure as blockers, not passes.

## Local proof

The focused tests cover bounded manifests, access denial, namespace races, duplicate
click suppression, dry-run failure, HTTP 200 creation, independent UID confirmation,
409 and ambiguous POST recovery, completed-run revisit, owned-Pod filtering, finite
logs, terminal status interpretation and UID-precondition cleanup.

The chart must pass `helm lint` and `helm template`. Validate the frontend container
under a non-root arbitrary UID before cluster deployment. These checks do not prove
live host integration or GPU execution.
