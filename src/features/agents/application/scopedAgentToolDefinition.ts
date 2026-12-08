import { z } from 'zod';
import type { AgentScope } from '@/features/canvas/agent/domain/agentModel';
import type { ChatCatalogEntry } from '@/features/canvas/application/chatModelCatalog';
import type { KnowledgeModelPort } from '@/features/knowledge/domain/organize';

export interface ScopedAgentToolContext {
  signal?: AbortSignal;
  projectId: string;
  runId: string;
  expectedRevision?: number;
  selectedTurnModel?: ChatCatalogEntry;
  knowledgeModel?: KnowledgeModelPort;
}
export type ScopedToolRisk = 'read' | 'edit' | 'paid' | 'destructive';
export interface ScopedAgentTool {
  name: string;
  description: string;
  scope: AgentScope;
  schema: z.ZodType;
  risk: ScopedToolRisk | ((input: unknown) => ScopedToolRisk);
  execute(input: unknown, context: ScopedAgentToolContext): Promise<unknown>;
}

export function defineScopedAgentTool<S extends z.ZodType>(definition: {
  name: string; description: string; scope: AgentScope; schema: S;
  risk: ScopedToolRisk | ((input: z.output<S>) => ScopedToolRisk);
  execute(input: z.output<S>, context: ScopedAgentToolContext): Promise<unknown>;
}): ScopedAgentTool {
  return {
    ...definition,
    risk: typeof definition.risk === 'function'
      ? (input: unknown) => {
          const risk = definition.risk;
          return typeof risk === 'function' ? risk(definition.schema.parse(input)) : risk;
        }
      : definition.risk,
    execute: (input, context) => definition.execute(definition.schema.parse(input), context),
  };
}
export class RunContext<TContext = unknown> {
  readonly context: TContext;

  constructor(context?: TContext) {
    this.context = context as TContext;
  }
}

export interface ToolInvokeDetails {
  toolCall?: {
    type?: 'function_call';
    callId?: string;
    name?: string;
    namespace?: string;
    arguments?: string;
  };
  signal?: AbortSignal;
}

export type ToolApprovalPredicate<TContext = any, TInput = any> =
  | boolean
  | ((runContext: RunContext<TContext>, input: TInput, callId?: string) => boolean | Promise<boolean>);

export interface FunctionTool<TContext = any, TInput = any> {
  readonly type: 'function';
  readonly name: string;
  readonly namespace?: string;
  readonly namespaceDescription?: string;
  readonly description: string;
  readonly parameters: Record<string, unknown>;
  readonly strict: boolean;
  readonly providerData?: Record<string, unknown>;
  readonly needsApproval: ToolApprovalPredicate<TContext, TInput>;
  invoke(runContext: RunContext<TContext>, rawArguments: string, details?: ToolInvokeDetails): Promise<unknown>;
}

type InferToolInput<TSchema> = TSchema extends z.ZodType<infer TOut> ? TOut : any;

export interface ToolOptions<TContext = any, TSchema = Record<string, unknown>> {
  name: string;
  description: string;
  parameters: TSchema;
  strict?: boolean;
  providerData?: Record<string, unknown>;
  needsApproval?: ToolApprovalPredicate<TContext, InferToolInput<TSchema>>;
  execute: (
    input: InferToolInput<TSchema>,
    runContext?: RunContext<TContext>,
    details?: ToolInvokeDetails,
  ) => unknown | Promise<unknown>;
}

function isZodSchema(value: unknown): value is z.ZodType {
  return Boolean(
    value
      && typeof value === 'object'
      && ('_zod' in (value as Record<string, unknown>) || typeof (value as { safeParse?: unknown }).safeParse === 'function'),
  );
}

function enforceStrictJsonSchemaNode(node: unknown): unknown {
  if (!node || typeof node !== 'object') return node;
  if (Array.isArray(node)) return node.map(enforceStrictJsonSchemaNode);
  const record = { ...(node as Record<string, unknown>) };
  delete record.$schema;
  if (record.type === 'object') {
    if (record.additionalProperties === undefined) {
      record.additionalProperties = false;
    }
    if (record.properties && typeof record.properties === 'object' && !Array.isArray(record.properties)) {
      const nextProps: Record<string, unknown> = {};
      for (const [key, propValue] of Object.entries(record.properties as Record<string, unknown>)) {
        nextProps[key] = enforceStrictJsonSchemaNode(propValue);
      }
      record.properties = nextProps;
    }
  }
  if (record.items !== undefined) {
    record.items = enforceStrictJsonSchemaNode(record.items);
  }
  for (const branchKey of ['anyOf', 'oneOf', 'allOf'] as const) {
    if (Array.isArray(record[branchKey])) {
      record[branchKey] = (record[branchKey] as unknown[]).map(enforceStrictJsonSchemaNode);
    }
  }
  return record;
}

function normalizeToolParametersSchema(schema: unknown, strict: boolean): Record<string, unknown> {
  if (isZodSchema(schema)) {
    const raw = z.toJSONSchema(schema) as Record<string, unknown>;
    const cleaned = { ...raw };
    delete cleaned.$schema;
    return (strict ? enforceStrictJsonSchemaNode(cleaned) : cleaned) as Record<string, unknown>;
  }
  if (schema && typeof schema === 'object' && !Array.isArray(schema)) {
    const copy = { ...(schema as Record<string, unknown>) };
    delete copy.$schema;
    return copy;
  }
  return { type: 'object', properties: {}, additionalProperties: false };
}

export function parseRawToolArguments(rawArguments: string): unknown {
  if (!rawArguments || !rawArguments.trim()) return {};
  return JSON.parse(rawArguments);
}

export function tool<TContext = any, TSchema = Record<string, unknown>>(
  options: ToolOptions<TContext, TSchema>,
): FunctionTool<TContext, InferToolInput<TSchema>> {
  const strict = options.strict ?? true;
  const jsonParameters = normalizeToolParametersSchema(options.parameters, strict);
  const zodValidator = isZodSchema(options.parameters) ? options.parameters : null;

  return {
    type: 'function',
    name: options.name,
    description: options.description,
    parameters: jsonParameters,
    strict,
    providerData: options.providerData,
    needsApproval: options.needsApproval ?? false,
    async invoke(runContext: RunContext<TContext>, rawArguments: string, details?: ToolInvokeDetails): Promise<unknown> {
      const decoded = parseRawToolArguments(rawArguments);
      const validated = zodValidator ? zodValidator.parse(decoded) : decoded;
      return await options.execute(validated as InferToolInput<TSchema>, runContext, details);
    },
  };
}
