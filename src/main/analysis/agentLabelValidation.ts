import { createRequire } from 'node:module';
import type { AgentLabelBatch } from '../../shared/agentLabelTypes.js';

interface AjvError {
  instancePath: string;
  message?: string;
  params?: Record<string, unknown>;
}
interface AgentLabelSchemaValidator {
  (data: unknown): boolean;
  errors?: AjvError[] | null;
}
interface AgentLabelAjv {
  compile(schema: object): AgentLabelSchemaValidator;
}

const require = createRequire(import.meta.url);
const Ajv2020 = (require('ajv/dist/2020.js') as { default: new (options: object) => AgentLabelAjv }).default;
const agentLabelSchema = require('../../../schemas/agent-labels.v1.schema.json') as object;
const validateSchema = new Ajv2020({ allErrors: true, strict: false }).compile(agentLabelSchema);

const describeError = (error: AjvError): string => {
  const extra = typeof error.params?.additionalProperty === 'string' ? ` '${error.params.additionalProperty}'` : '';
  return `${error.instancePath || '/'} ${error.message ?? 'is invalid'}${extra}`;
};

export const validateAgentLabelBatch = (value: unknown): { ok: true; batch: AgentLabelBatch } | { ok: false; errors: string[] } => {
  if (validateSchema(value)) return { ok: true, batch: value as AgentLabelBatch };
  return { ok: false, errors: (validateSchema.errors ?? []).map(describeError) };
};
