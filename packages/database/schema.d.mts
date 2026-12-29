export type Scalar = string | number;
export type Values = Record<string, Scalar | null>;
export type Field = {
  type: 'text' | 'integer' | 'datetime' | 'enum';
  required?: boolean;
  max?: number;
  values?: readonly string[];
};
export type ModelReporting = {
  key: string;
  label: string;
  /** One logical event per row, projected only when its timestamp is present. */
  arrays: Record<
    string,
    {
      label: string;
      at: string;
      /** At creation this denotes the addressee. On first transition it restricts the actor. */
      subject?: string;
      units: Record<
        string,
        {
          column: string;
          label: string;
          unit?: string;
          present?: boolean;
          labels?: Record<string, string>;
          inverse?: string;
        }
      >;
    }
  >;
};
export type Revision = {
  reporting?: ModelReporting;
  version: number;
  /** Stable old field key -> new field key. Types and values are preserved. */
  rename?: Record<string, string>;
  add?: Record<string, Field>;
  /** Constant applied only to the new column on existing rows. */
  backfill?: Record<string, Scalar>;
  indexes?: readonly { fields: readonly string[]; unique?: boolean }[];
};
export type ModelClassification =
  | { kind: 'business' }
  | { kind: 'private'; reason: string }
  | { kind: 'mixed'; reportingFields: readonly string[]; privateFields: readonly string[] };
export type Model = {
  name: string;
  classification: ModelClassification;
  versions: readonly Revision[];
};
export type Registration = { owner: string; model: Model };
export type SchemaOptions = { models: Registration[]; mode: 'verify' | 'apply' };
export type ModelRow = Values & {
  id: string;
  created_by: string;
  created_post: string;
  created_at: string;
  updated_at: string;
};
export interface Repository {
  create(values: Values): Promise<ModelRow>;
  list(where: Values, page?: { limit?: number; offset?: number }): Promise<ModelRow[]>;
  update(id: string, where: Values, values: Values): Promise<boolean>;
}
export type FieldOptions = { required?: boolean };
export const field: {
  text(options?: FieldOptions & { max?: number }): Field;
  integer(options?: FieldOptions): Field;
  datetime(options?: FieldOptions): Field;
  enum(values: readonly string[], options?: FieldOptions): Field;
};
export function defineModel<const M extends Model>(definition: M): M;
export type SchemaTarget = { tenant: string } & (
  | { directory: string; postgresUrl?: never }
  | { postgresUrl: string; directory?: never }
);
export type SchemaCommand = 'check' | 'diff' | 'generate' | 'status' | 'migrate';
export function manageSchemas(
  command: SchemaCommand,
  models: Registration[],
  target: SchemaTarget,
): Promise<unknown>;
