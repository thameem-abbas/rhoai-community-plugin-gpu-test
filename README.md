# RHOAI GPU test community plugin

A static, federated React plugin that creates and observes a bounded one-GPU
Kubernetes Job through the dashboard's existing, user-authenticated `/api/k8s`
route. Remote: `configiqGpuTest`. Page: `/configiq-gpu-test`.

## Status

Local implementation and mocked lifecycle tests are available. **Live API proof
and GPU proof are not yet established.** The fixture ships with `approved: false`:
Run remains disabled until the target environment is verified. This is a community
plugin, not a supported RHOAI product component.

## Develop

Use Node.js 22 or newer:

```sh
npm ci
npm run typecheck
npm run lint
npm test -- --runInBand
npm run build
podman build -t localhost/rhoai-community-plugin-gpu-test:0.1.0 .
```

The scaffold is derived from
[`rh-ai-community-plugins/hello-world`](https://github.com/rh-ai-community-plugins/hello-world/tree/dc4ccf600673a715d30f7e28d7a19a8f42f2dffd).
Its Apache-2.0 license is retained. The BFF, sample pages and automatic publication
workflows are omitted. Shared React 18, PatternFly 6, router 7 and SDK 5 constraints
come from that starter; verify them against the installed dashboard before deployment.

## Configure the compute fixture

Review `src/app/fixture.json`, then rebuild. It is deliberately a single approved
namespace and a direct-scheduling NVIDIA whole-GPU fixture. Confirm:

- The namespace permits direct scheduling; no required queue or DRA mapping is bypassed.
- `nvidia.com/gpu: 1` means one physical GPU, with sharing disabled.
- Device plugin and driver are ready; amd64 image and CUDA 12.5 are compatible.
- Required node selector, tolerations and runtime class are correct.
- The digest-pinned sample pulls and executes under the namespace's restricted SCC.

The candidate is NVIDIA's documented
[`vectoradd-cuda12.5.0-ubuntu22.04`](https://docs.nvidia.com/datacenter/cloud-native/gpu-operator/latest/getting-started.html#cuda-vectoradd),
resolved to `sha256:7c7540bdf1f942d4fb6db97069fd6c289471b54ac29e3c7fcdf914cf77af7d41`.
The default entrypoint performs the computation; no command override is used.
Registry inspection is not proof of driver or SCC compatibility.

Only set `approved` to true after agreeing on the fixture and its test environment.
Do not solve an incompatible image by granting privileged or anyuid SCC.

## Install and private image pulls

Deployment commands require the cluster owner's authorization. Keep kubeconfigs,
credentials, cluster origins and local evidence outside this repository.
Use your environment's explicitly scoped cluster CLI for all commands.

1. Create `cp-configiq-gpu-test` for the frontend and `configiq-gpu-test` for the workload.
2. Provision a `kubernetes.io/dockerconfigjson` Secret named `quay-gpu-test-pull`
   in the **frontend namespace**, using a read-only Quay robot account. Supply it
   securely, not in Helm values, source control or command-line credential arguments.
3. After approval, build/push the image to
   `quay.io/rh-ee-thibrahi/rhoai-community-plugin-gpu-test`. Resolve its digest.
4. Render and review the chart before installing:

   ```sh
   helm lint chart
   helm template configiq-gpu-test chart --namespace cp-configiq-gpu-test \
     --set image.digest=sha256:REPLACE_WITH_PUSHED_DIGEST
   ```

   Deploy that reviewed output using your scoped CLI, or install with Helm using
   an explicitly selected kubeconfig/context. The chart creates only a Deployment
   and Service. It does not create Secrets, namespaces, RBAC or a BFF.
5. Verify the frontend serves `remoteEntry.js` on Service `configiq-gpu-test-ui:8080`.
6. Confirm the actual dashboard registration contract. For the newer fixed-ConfigMap
   contract, JSON **merge-patch** the existing
   `redhat-ods-community-plugins/community-plugins-config` ConfigMap with
   `deploy/registration-merge-patch.json`. This changes only `data.configiqGpuTest`.
   It is a patch body, not a complete ConfigMap to apply. Check for a conflicting
   existing entry first. Coordinate the version-specific reconciliation or dashboard
   rollout; preserve sibling registrations.

The dashboard loads JavaScript from the running Service and does not need Quay
credentials. The GPU workload has a separate image. If it is mirrored to a private
registry, provision a separate namespace-local pull secret and set the fixture's
`imagePullSecrets`. No registry credentials enter the browser.

## User permissions and behavior

The logged-in dashboard user requires, in the selected workload namespace:

| API group | Resource | Verbs |
| --- | --- | --- |
| batch | jobs | create, get, delete |
| core | pods | list |
| core | pods/log | get |

The plugin checks these with SelfSubjectAccessReview. It does not grant access.
The controller creates Pods; the user does not need Pod create or exec rights.
Project listing, node inventory and events are not required. Without events,
an absent Pod is reported as potentially blocked by admission, not diagnosed as
a particular SCC failure.

Run captures the namespace and desired manifest, stores its retry identity in
browser localStorage, checks for an existing named run, dry-runs, and creates it.
Creation is confirmed with an independent named GET and UID comparison.
Retries recover a matching Job; foreign objects are neither overwritten nor deleted.
One fixed name allows one extant test Job per namespace, not per-user isolation.
Kubernetes Jobs do not guarantee exactly-once execution, even with parallelism 1.

Observation is sequential, every two seconds, bounded to four minutes per refresh.
Each HTTP request has a 15-second timeout. Logs are finite (100 lines/16 KiB per Pod).
Success requires `Complete=True`, an owned vectoradd container exiting 0 with one
GPU resource unit, and `Test PASSED` output. Hardware semantics are verified during
fixture approval, not inferred from successful scheduling.

Closing the page or timing out **does not cancel the Job**. Use **Cancel / clean up**
to DELETE with foreground propagation and a UID precondition, then observe Job/Pod
disappearance. Active deadline is 180 seconds and finished-Job TTL is 600 seconds.
Suspension/queue wait is not bounded by these timers. A mutated suspended Job is
shown as queued and needs deliberate cleanup. Capture output before TTL expiry.

The saved identity survives reloads in the same browser origin. Do not clear browser
storage while a run is unresolved. If storage is unavailable, creation is blocked.
If a run is recovered in a different browser, manually investigate ownership before
cleanup; the plugin does not adopt an unknown run by name alone.

## Live acceptance

See [docs/ACCEPTANCE.md](docs/ACCEPTANCE.md) for the browser test and evidence checklist.
Dry-running a Job does not admit its future Pod, test image pull or allocate a GPU.
Local tests and manually CLI-created Jobs are not browser API proof.

## Rollback

When authorized, remove only `data.configiqGpuTest` from the community registration,
perform the approved reconciliation, and check dashboard health. Clean up the
tracked Job with its UID and wait for owned Pods to disappear. Remove this plugin's
Deployment/Service or Helm release. Preserve other registrations and workloads;
do not delete shared namespaces.
