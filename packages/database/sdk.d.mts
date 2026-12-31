/** Node.js server SDK. The host authenticates userId and chooses the tenant. */
export interface Ref {
  id: string;
  name: string;
}
export interface OrganizationLink extends Ref {
  kind: 'group' | 'affiliated';
  anchor: string;
}
export type BaseKind = 'company' | 'department' | 'post' | 'user' | 'appointment';
export type BaseRule = {
  scope: 'self' | 'department' | 'subtree' | 'company' | 'none';
  read: string[];
};
export type BaseAccess = {
  company?: BaseRule;
  departments?: Record<string, BaseRule>;
  posts?: Record<string, BaseRule>;
};
export type OrgChange =
  | { op: 'department'; id: string; name: string; parent?: string }
  | { op: 'post'; id: string; name: string; department: string }
  | { op: 'user'; id: string; name: string }
  | { op: 'appoint' | 'leave'; user: string; post: string }
  | { op: 'rename'; kind: Exclude<BaseKind, 'appointment'>; id: string; name: string }
  | { op: 'remove'; kind: 'user' | 'department' | 'post'; id: string };
export type OrganizationCommand = {
  requestId: string;
  expectedVersion: number;
  reason: string;
  changes: OrgChange[];
};
export type AdminIdentity = { adminId: string; name: string } | { userId: string; postId: string };
export type OrganizationChange = {
  id: string;
  kind: BaseKind;
  action: string;
  before: Record<string, string> | null;
  after: Record<string, string> | null;
};
export type OrganizationEvent = OrganizationChange & {
  subject?: { user?: string; post?: string };
  version: number;
  at: string;
  operator: { name?: string; adminId?: string; user?: Ref; post?: Ref };
  requestId: string;
  reason: string;
};
export interface CatalogEntry {
  id: string;
  label: string;
  kind: 'base' | 'business' | 'module';
  report?: {
    key: string;
    label: string;
    access: ReportAccess;
    minimum: number;
    indicators: string[];
  };
  matter?: boolean;
  version: number;
  fields: Record<string, Unit>;
  scope?: BaseRule['scope'];
  writeFields: Record<string, Unit>;
  actions: Definition['actions'];
}
export interface Unit {
  target?: Exclude<BaseKind, 'appointment'>;
  type: 'text' | 'integer' | 'minutes' | 'day';
  label: string;
  meaning?: string;
  unit?: string;
  max?: number;
  allowed?: string[];
  labels?: Record<string, string>;
  inverse?: string;
  retired?: boolean;
}
type Inputs = { write: string[]; required?: string[] };
export type WorkflowStep = {
  label: string;
  from: string | null;
  to: string;
  write: string[];
  checks?: { left: string; op: 'lte' | 'gte' | 'eq'; right: string }[];
};
export type Workflow = Record<string, WorkflowStep>;
export interface Definition {
  kind?: 'matter';
  key: string;
  version: number;
  label: string;
  fields: Record<string, Unit>;
  actions: Record<string, Inputs & { label: string } & Partial<WorkflowStep>>;
}
export interface Grant {
  read: string[];
  actions: string[];
  /** Required for independent arrays. Payment extensions need explicit writes. */
  write?: string[];
  enabled?: boolean;
}
export interface Binding extends Ref {
  lineage?: Record<ResourceScope, number>;
  definition: string;
  owner: { post: string; duty?: string };
  company: Grant;
  departments: Record<string, Grant>;
  posts: Record<string, Grant & { duty?: string }>;
}
export interface Organization {
  organizationManagers?: string[];
  baseAccess?: Partial<Record<BaseKind, BaseAccess>>;
  version: number;
  company: Ref;
  organizationLinks?: OrganizationLink[];
  departments: (Ref & { parent?: string })[];
  posts: (Ref & { department: string; parent?: string })[];
  people: Ref[];
  appointments: { post: string; user: string; from: string; until?: string }[];
  functions?: (Ref & { department: string })[];
  postFunctions?: (Ref & { post: string; parent: string })[];
  duties?: (Ref & { parent: string })[];
  arrays: Binding[];
  factDefinitions?: Definition[];
  paymentExtension?: {
    version: number;
    fields: Record<string, Unit>;
    actions: Partial<Record<'apply' | 'approve' | 'review' | 'pay', Inputs>>;
  };
}
type Scalar = string | number | null;
type Values = Record<string, Scalar>;
export interface Command {
  arrayId: string;
  requestId: string;
  action: string;
  /** Omitted only for legacy version 1. */
  definitionVersion?: number;
  values: Record<string, string | number | { amount: number; unit: 'min' | 'h' }>;
}
export type PaymentCommand = MatterCommand;
export interface MatterCommand extends Command {
  number: string;
  expectedVersion: number;
}
export interface Receipt {
  arrayId: string;
  number: string | null;
  version: number | null;
  state: string | null;
  eventId: string;
}
export interface Address {
  company: Ref;
  departments: Ref[];
  post: Ref;
  duty?: Ref;
  policy: number;
  organizationLinks?: OrganizationLink[];
  array: Ref & { definition: string; version: number; lineage?: Record<ResourceScope, number> };
}
export interface Operation extends Receipt {
  address: Address;
  at: string;
  action: string;
  actionLabel: string;
  previousEvent: string | null;
  operator: Omit<Address, 'array' | 'organizationLinks'> & { user: Ref };
  changes: Record<string, { before: Scalar; after: Scalar }>;
}
type Pagination = { limit?: number; offset?: number };
type Page<T> = { rows: T[]; next: number | null };
type Filter = { field: string } & (
  | { op: 'missing' | 'present' }
  | { op: 'eq' | 'ne' | 'gt' | 'gte' | 'lt' | 'lte'; value: string | number }
);
export type Source = (
  | { arrayId: string; arrayIds?: never }
  | { arrayIds: string[]; arrayId?: never }
) & {
  grain: 'actions' | 'current' | 'original';
  where?: Filter[];
};
type Measure = { op: 'count'; field?: string } | { op: 'sum' | 'min' | 'max'; field: string };
export type Plan = Pagination & {
  sources: (Source & { measures: Record<string, Measure> })[];
  groupBy?: string[];
  calculate?: ({ as: string; left: string } & (
    | { op: 'scale'; right: number }
    | { op: 'add' | 'sub' | 'div'; right: string }
  ))[];
};
export type Query = Pagination &
  Partial<
    Record<
      | 'arrayId'
      | 'number'
      | 'eventId'
      | 'from'
      | 'until'
      | 'company'
      | 'ownerDepartment'
      | 'ownerPost'
      | 'operatorDepartment'
      | 'operatorPost'
      | 'user'
      | 'action',
      string
    >
  > & { ownerPath?: string[]; operatorPath?: string[] };
export type ModuleHistoryQuery = Pagination & { arrayId: string; recordId: string };
export type ModuleAction = {
  eventId: string;
  version: number;
  action: 'create' | 'update';
  at: string;
  modelVersion: number;
  operator: { company: Ref; department: Ref; post: Ref; user: Ref; policy: number } | null;
  changes: Record<
    string,
    { before: string | number | null; after: string | number | null; initial: boolean }
  >;
};
export interface Client {
  transaction<T>(owner: string, work: TransactionWork<T>): Promise<T>;
  moduleHistory(query: ModuleHistoryQuery): Promise<Page<ModuleAction>>;
  model(owner: string, model: import('./schema.mjs').Model): import('./schema.mjs').Repository;
  directory(): {
    company: Ref;
    organizationLinks?: OrganizationLink[];
    department: Ref;
    post: Ref;
    user: Ref;
    duties: Ref[];
    policy: number;
    ancestors: Ref[];
  };
  unitHistory(
    arrayId: string,
    key: string,
    beforePolicy?: number,
  ): Promise<
    Page<{
      policyVersion: number;
      definition: string;
      definitionVersion: number;
      key: string;
      field: Unit | null;
      requiredFor: string[];
    }>
  >;
  catalog(): Promise<CatalogEntry[]>;
  baseArrays(): {
    scope: BaseRule['scope'];
    key: string;
    label: string;
    policy: number;
    fields: Record<string, { type: string; label: string }>;
    rows: Values[];
  }[];
  arrayDirectory(policyVersion?: number): Promise<
    {
      address: Address;
      label: string;
      independent: boolean;
      fields: Record<string, Unit>;
      writeFields: Record<string, Unit>;
      actions: Definition['actions'];
    }[]
  >;
  recordFact(command: Command): Promise<Receipt>;
  operate(command: MatterCommand): Promise<Receipt>;
  getMatter(
    arrayId: string,
    number: string,
    version?: number,
  ): Promise<Receipt & { address: Address; values: Values }>;
  paymentTotals(arrayId: string): Promise<{
    currency: string;
    count: number;
    requested_cents: number;
    approved_cents: number;
    paid_cents: number;
  }>;
  listOperations(query?: Query): Promise<Page<Operation>>;
  queryRows(
    plan: Pagination & Source & { select: string[] },
  ): Promise<Page<Values & { $event: string }>>;
  combine(plan: Plan): Promise<Page<Values> & { units: Record<string, string> }>;
}
export type RequestIds = Readonly<{ requestId: string; traceId: string }>;
export type PostPrincipal = Readonly<{ userId: string; postId: string }>;
export type AdminPrincipal = Readonly<{ adminId: string }>;
export type RequestContext = RequestIds &
  Readonly<{ tenantId: string; companyId: string }> &
  (AdminPrincipal | PostPrincipal);
export type ResourceScope = 'platform' | 'product' | 'enterprise';
export type ResourceGrant = { target: string; active: boolean; actions: string[]; extend: boolean };
export type ResourceRelease = {
  workflow?: Workflow;
  version: number;
  sourceVersion: number;
  lineage: Partial<Record<ResourceScope, number>>;
  label: string;
  fields: Record<string, Unit>;
  required: string[];
  local: string[];
  owner?: string;
  assignments?: Record<string, string>;
  readers?: string[];
};
export type ResourceItem = {
  key: string;
  active: boolean;
  own?: ResourceRelease;
  source?: ResourceRelease;
  actions: string[];
  extend: boolean;
  outgoing?: ResourceGrant | null;
  arrayId?: string;
};
export type ReportAccess = 'summary' | 'detail';
export type ReportPost = { post: string; scope: 'company' | 'department'; access: ReportAccess };
export type ReportLimit = { access: ReportAccess; minimum: number };
export type ReportGroup = {
  key: string;
  label: string;
  arrays: { label: string; fields: Record<string, Unit> }[];
  ceiling?: ReportLimit;
  own?: ReportLimit | { posts: ReportPost[] };
};
export type ResourceCatalog = {
  reports?: ReportGroup[];
  scope: ResourceScope;
  revision: number;
  items: ResourceItem[];
  paymentFields?: Record<string, Unit>;
  target?: string;
  targetName?: string;
  organizationVersion?: number;
  posts?: Organization['posts'];
  departments?: Organization['departments'];
  company?: Ref;
};
export type ResourceCommand = { key: string; requestId: string; revision: number } & (
  | {
      op: 'publish';
      workflow?: Workflow;
      label: string;
      sourceVersion: number;
      fields: Record<string, Unit>;
      required: string[];
      assignments?: Record<string, string>;
      readers?: string[];
      organizationVersion?: number;
    }
  | { op: 'reportAccess'; target: string; access: ReportAccess | 'none'; minimum: number }
  | { op: 'reportAccess'; organizationVersion: number; posts: ReportPost[] }
  | { op: 'grant'; target: string; actions: string[]; extend: boolean }
  | { op: 'revoke'; target: string }
);
export type PlatformEvent = {
  schemaVersion: 1;
  eventId: string;
  sequence: number;
  at: string;
  context: RequestContext;
  commandId: string;
  organizationVersion: number;
} & (
  | {
      type: 'organization.appointment.changed' | 'organization.changed' | 'configuration.published';
      data: {
        changes: Array<{
          kind: BaseKind;
          id: string;
          action: string;
          userId?: string;
          postId?: string;
        }>;
        definitions: string[];
      };
    }
  | {
      type: 'resource.publish' | 'resource.grant' | 'resource.revoke' | 'resource.reportAccess';
      data: { scope: ResourceScope; key: string; revision: number };
    }
  | {
      type: 'fact.recorded' | 'matter.operated';
      data: {
        arrayId: string;
        action: string;
        definitionVersion: number;
        fields: string[];
        version?: number;
      };
    }
);
export type EventQuery = { after?: number; limit?: number; traceId?: string };
export type EventAck = 'applied' | 'duplicate';
export type EventHandler = (event: PlatformEvent) => EventAck | Promise<EventAck>;
export interface EventSource {
  read(query?: EventQuery): Promise<Page<PlatformEvent>>;
  checkpoint(consumer: string): Promise<number>;
  consume(
    consumer: string,
    handler: EventHandler,
    limit?: number,
  ): Promise<{ count: number; position: number; hasMore: boolean }>;
}
export interface Database {
  readonly storage: Readonly<{ engine: 'sqlite' | 'postgres'; initialized: boolean }>;
  readonly resources: {
    catalog(scope: ResourceScope): Promise<ResourceCatalog>;
    execute(
      scope: ResourceScope,
      command: ResourceCommand,
      request?: RequestContext & AdminPrincipal,
    ): Promise<number>;
  };
  readonly events: EventSource;
  organization: {
    definitions(): Array<{ key: string; label: string; fields: Record<string, string> }>;
    snapshot(): Promise<Organization>;
    history(
      query?: Pagination & { kind?: BaseKind; id?: string },
    ): Promise<Page<OrganizationEvent>>;
    preview(
      operator: AdminIdentity,
      command: OrganizationCommand,
    ): ReturnType<Database['previewOrganization']>;
    execute(
      operator: AdminIdentity,
      command: OrganizationCommand,
      context?: RequestContext,
    ): Promise<number>;
  };
  forActor(identity: PostPrincipal, context?: RequestContext): Client;
  previewOrganization(next: Organization): Promise<{
    version: number;
    organizationChanges: OrganizationChange[];
    changes: {
      definition: string;
      from: number | null;
      to: number;
      fields: string[];
      actions: string[];
      arrays: string[];
    }[];
  }>;
  publishOrganization(next: Organization, context?: RequestContext): Promise<number>;
  close(): Promise<void>;
}
export function migrateSqlite(options: {
  filename: string;
  tenant: string;
  postgresUrl: string;
  modules?: import('./schema.mjs').Registration[];
}): Promise<Record<string, number>>;
export function openDatabase(
  options: (
    | { directory: string; postgresUrl?: never }
    | { postgresUrl: string; directory?: never; requireExisting?: boolean }
  ) & {
    tenant: string;
    organization: Organization;
    schemas?: import('./schema.mjs').SchemaOptions;
    resume?: boolean;
  },
): Promise<Database>;

export type TransactionWork<T> = (tx: {
  model(model: import('./schema.mjs').Model): import('./schema.mjs').Repository;
}) => Promise<T>;

export interface RegistryRepository {
  create(values: import('./schema.mjs').Values): Promise<string>;
  get(id: string): Promise<import('./schema.mjs').ModelRow>;
  update(
    id: string,
    where: import('./schema.mjs').Values,
    values: import('./schema.mjs').Values,
  ): Promise<void>;
}
export interface RegistryModels {
  model(definition: import('./schema.mjs').Model): RegistryRepository;
}
export type TenantGrant = { tenant: string; companyId: string; subjectKey: string };
export interface NewTenant {
  readonly tenant: string;
  readonly companyId: string;
  initOrganization(organization: Organization): Promise<void>;
}
export interface RegistryTransaction extends RegistryModels {
  /** Requires a trusted grant and a request ID. Initialize before returning. */
  createTenant(): Promise<NewTenant>;
}
export type RegistryCommand<I extends object> = { requestId: string; input: I };
export type RegistryWork<I extends object, T> = (tx: RegistryTransaction, input: I) => Promise<T>;
export interface RegistryClient extends RegistryModels {
  transaction<T>(work: (tx: RegistryModels) => Promise<T>): Promise<T>;
  transaction<I extends object, T>(command: RegistryCommand<I>, work: RegistryWork<I,T>): Promise<T>;
}
export interface TenantRegistry {
  bind(identity: { owner: string; accountId: string; tenantGrant?: TenantGrant }): RegistryClient;
  close(): Promise<void>;
}
export function openTenantRegistry(
  options: import('./schema.mjs').SchemaTarget & {
    models: Array<import('./schema.mjs').Registration & { principal: string; expiresAt?: string }>;
    tenantModels?: import('./schema.mjs').Registration[];
    mode?: 'verify' | 'apply';
  },
): Promise<TenantRegistry>;
