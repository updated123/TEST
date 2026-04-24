export type FactoryComputerCapabilitySnapshot = Readonly<Record<string, string | number | boolean | null>>;

export type FactoryComputerExecOptions = {
  readonly cwd?: string;
  readonly env?: Readonly<Record<string, string>>;
  readonly stdin?: string;
  readonly timeoutMs?: number;
  readonly onStarted?: (input: {
    readonly pid?: number;
    readonly startedAt: number;
    readonly command: string;
  }) => Promise<void> | void;
  readonly onStdout?: (chunk: string) => Promise<void> | void;
  readonly onStderr?: (chunk: string) => Promise<void> | void;
};

export type FactoryComputerExecResult = {
  readonly exitCode: number | null;
  readonly signal?: string | null;
  readonly stdout: string;
  readonly stderr: string;
};

export type FactoryComputerLeaseHandle = {
  readonly computerId: string;
  readonly machineId?: string;
  readonly remoteWorkspaceRoot?: string;
  readonly capabilitySnapshot?: FactoryComputerCapabilitySnapshot;
  readonly templateVersion?: string;
  readonly acquiredAt: number;
  readonly reconstructedAt?: number;
  readonly reconstructionCount?: number;
};

export type FactoryComputerLease = {
  readonly handle: FactoryComputerLeaseHandle;
  readonly exec: (
    command: string,
    opts?: FactoryComputerExecOptions,
  ) => Promise<FactoryComputerExecResult>;
  readonly upload: (localPath: string, remotePath: string) => Promise<void>;
  readonly download: (remotePath: string, localPath: string) => Promise<void>;
  readonly readFile: (remotePath: string) => Promise<string>;
  readonly writeFile: (remotePath: string, content: string) => Promise<void>;
  readonly probe: () => Promise<FactoryComputerCapabilitySnapshot>;
  readonly destroy: () => Promise<void>;
};

export type FactoryComputerAcquireInput = {
  readonly objectiveId: string;
};

export type FactoryComputerBackend = {
  readonly acquire: (input: FactoryComputerAcquireInput) => Promise<FactoryComputerLease>;
  readonly reconnect: (handle: FactoryComputerLeaseHandle) => Promise<FactoryComputerLease | undefined>;
};

export type FactoryWorkspaceIdentity = {
  readonly workspaceId: string;
  readonly objectiveId?: string;
  readonly taskId?: string;
  readonly candidateId?: string;
  readonly baseCommit?: string;
};

export type FactoryWorkspaceTransport = {
  readonly ensureWorkspace: (input: {
    readonly lease: FactoryComputerLease;
    readonly localWorkspacePath: string;
    readonly remoteWorkspacePath: string;
    readonly identity: FactoryWorkspaceIdentity;
  }) => Promise<void>;
  readonly collectArtifacts: (input: {
    readonly lease: FactoryComputerLease;
    readonly remoteWorkspacePath: string;
    readonly localWorkspacePath: string;
  }) => Promise<void>;
  readonly collectChanges: (input: {
    readonly lease: FactoryComputerLease;
    readonly remoteWorkspacePath: string;
    readonly localWorkspacePath: string;
    readonly identity: FactoryWorkspaceIdentity;
  }) => Promise<void>;
};

export type FactoryAuthProjectionFile = {
  readonly path: string;
  readonly content: string;
  readonly sensitive?: boolean;
};

export type FactoryAuthProjection = {
  readonly version: string;
  readonly env?: Readonly<Record<string, string>>;
  readonly postApplyCommands?: ReadonlyArray<string>;
  readonly files: ReadonlyArray<FactoryAuthProjectionFile>;
};

export type FactoryAuthProjector = {
  readonly project: () => Promise<FactoryAuthProjection>;
};

export class FactoryComputerExecutionUnavailableError extends Error {
  constructor(message?: string) {
    super(message ?? "factory computer execution is not available");
    this.name = "FactoryComputerExecutionUnavailableError";
  }
}

export class FactoryComputerAcquireError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "FactoryComputerAcquireError";
  }
}

export class FactoryComputerCapabilityError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "FactoryComputerCapabilityError";
  }
}

export class FactoryComputerSyncError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "FactoryComputerSyncError";
  }
}

export class FactoryComputerLeaseLostError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "FactoryComputerLeaseLostError";
  }
}

export class FactoryComputerReconstructionRequiredError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "FactoryComputerReconstructionRequiredError";
  }
}
