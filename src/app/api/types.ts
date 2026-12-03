export type Condition = { type: string; status: string; reason?: string; message?: string };
export type Metadata = {
  name: string; namespace: string; uid?: string;
  labels?: Record<string, string>; annotations?: Record<string, string>;
  deletionTimestamp?: string;
  ownerReferences?: { uid: string; kind: string; controller?: boolean }[];
};
export type Container = {
  name: string; image: string;
  resources: { requests: Record<string, string | number>; limits: Record<string, string | number> };
  securityContext: { allowPrivilegeEscalation: boolean; capabilities: { drop: string[] } };
};
export type PodSpec = {
  restartPolicy: string; automountServiceAccountToken: boolean;
  securityContext: { runAsNonRoot: boolean; seccompProfile: { type: string } };
  containers: Container[]; nodeSelector: Record<string, string>;
  tolerations: { key?: string; operator?: string; value?: string; effect?: string }[];
  runtimeClassName?: string; imagePullSecrets?: { name: string }[];
};
export type Job = {
  apiVersion: 'batch/v1'; kind: 'Job'; metadata: Metadata;
  spec: {
    completions: number; parallelism: number; backoffLimit: number;
    activeDeadlineSeconds: number; ttlSecondsAfterFinished: number; suspend?: boolean;
    selector?: { matchLabels?: Record<string, string>; matchExpressions?: unknown[] };
    template: { metadata: { labels: Record<string, string> }; spec: PodSpec };
  };
  status?: { conditions?: Condition[] };
};
export type Pod = {
  metadata: Metadata; spec: PodSpec;
  status?: {
    phase?: string; conditions?: Condition[];
    containerStatuses?: {
      name: string; state: {
        running?: object; waiting?: { reason?: string; message?: string };
        terminated?: { exitCode: number; reason?: string; message?: string };
      };
    }[];
  };
};
export type Fixture = {
  approved: boolean; namespace: string; image: string; resourceKey: string; unit: string;
  scheduling: string; nodeSelector: Record<string, string>; tolerations: PodSpec['tolerations'];
  runtimeClassName: string; imagePullSecrets: { name: string }[];
};
export type Run = { desired: Job; uid?: string; deleted?: boolean };
export type Observation = {
  state: 'Created' | 'Queued/Pending' | 'Running' | 'Complete' | 'Failed' | 'Observation unavailable' | 'Deleted';
  message: string; logs: Record<string, string>; job?: Job; pods?: Pod[]; terminal?: boolean;
};
