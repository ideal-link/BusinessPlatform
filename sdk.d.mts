/** Node.js server SDK. The host authenticates userId and chooses the tenant. */
export interface Ref {
  id: string;
  name: string;
}
export interface OrganizationLink extends Ref {
  kind: 'group' | 'affiliated';
  anchor: string;
}
export interface Unit {
  type: 'text' | 'integer' | 'minutes' | 'day';
  label: string;
  meaning?: string;
  unit?: string;
  max?: number;
  allowed?: string[];
  retired?: boolean;
}
type Inputs = { write: string[]; required?: string[] };
export interface Definition {
  key: string;
  version: number;
  label: string;
  fields: Record<string, Unit>;
  actions: Record<string, Inputs & { label: string }>;
}
export interface Grant {
  read: string[];
  actions: string[];
  /** Required for independent arrays. Payment extensions need explicit writes. */
  write?: string[];
  enabled?: boolean;
}
export interface Binding extends Ref {
  definition: string;
  owner: { post: string; duty?: string };
  company: Grant;
  departments: Record<string, Grant>;
  posts: Record<string, Grant & { duty?: string }>;
}
export interface Organization {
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
export interface PaymentCommand extends Command {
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
  array: Ref & { definition: string; version: number };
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
  grain: 'actions' | 'current';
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
export interface Client {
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
  baseArrays(): {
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
  operate(command: PaymentCommand): Promise<Receipt>;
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
export interface Database {
  forActor(identity: { userId: string; postId: string }): Client;
  previewOrganization(next: Organization): Promise<{
    version: number;
    changes: {
      definition: string;
      from: number | null;
      to: number;
      fields: string[];
      actions: string[];
      arrays: string[];
    }[];
  }>;
  publishOrganization(next: Organization): Promise<number>;
  close(): Promise<void>;
}
export function openDatabase(options: {
  directory: string;
  tenant: string;
  organization: Organization;
}): Promise<Database>;
