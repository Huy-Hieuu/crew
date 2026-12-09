// Ajv (JSON Schema draft 2020-12) validators for the contract schemas, compiled once per process.
import { readFileSync } from 'node:fs'
import { Ajv2020 } from 'ajv/dist/2020.js'
import type { ErrorObject, ValidateFunction } from 'ajv'
import { default as addFormats } from 'ajv-formats'
import type {
  Artifact,
  Bot,
  Crew,
  Event,
  ModelCall,
  NewTask,
  Run,
  RunEventReport,
  Task,
} from './generated/contracts.ts'

export const SCHEMA_BASE = 'https://crew.invalid/contracts/'

const schemaFiles = [
  'crew.schema.json',
  'bot.schema.json',
  'task.schema.json',
  'run.schema.json',
  'event.schema.json',
  'artifact.schema.json',
  'model-call.schema.json',
  'run-event-report.schema.json',
]

/** A validation outcome: the typed value, or readable messages such as `/state must be equal to one of the allowed values: queued, running`. */
export type ValidationResult<T> = { ok: true; value: T } | { ok: false; errors: string[] }

export type Validator<T> = (value: unknown) => ValidationResult<T>

const ajv = new Ajv2020({ allErrors: true, strict: true })
addFormats.default(ajv)
for (const file of schemaFiles) {
  ajv.addSchema(JSON.parse(readFileSync(new URL(`../schemas/${file}`, import.meta.url), 'utf8')) as object)
}

function compiled(ref: string): ValidateFunction {
  const validate = ajv.getSchema(SCHEMA_BASE + ref)
  if (!validate) throw new Error(`contract schema not found: ${ref}`)
  return validate
}

function describe(error: ErrorObject): string {
  const where = error.instancePath === '' ? '/' : error.instancePath
  const params = error.params as Record<string, unknown>
  if (error.keyword === 'additionalProperties')
    return `${where} has unknown property "${String(params.additionalProperty)}"`
  if (error.keyword === 'enum') return `${where} ${error.message}: ${(params.allowedValues as unknown[]).join(', ')}`
  if (error.keyword === 'const') return `${where} must be ${JSON.stringify(params.allowedValue)}`
  return `${where} ${error.message ?? 'is invalid'}`
}

/** Turns Ajv errors into unique, readable lines, in the order Ajv reported them. */
export function formatErrors(errors: readonly ErrorObject[] | null | undefined): string[] {
  return [...new Set((errors ?? []).map(describe))]
}

function validator<T>(ref: string): Validator<T> {
  const validate = compiled(ref)
  return (value) =>
    validate(value) ? { ok: true, value: value as T } : { ok: false, errors: formatErrors(validate.errors) }
}

export const validateCrew: Validator<Crew> = validator('crew.schema.json')
export const validateBot: Validator<Bot> = validator('bot.schema.json')
export const validateTask: Validator<Task> = validator('task.schema.json')
export const validateRun: Validator<Run> = validator('run.schema.json')
export const validateEvent: Validator<Event> = validator('event.schema.json')
export const validateArtifact: Validator<Artifact> = validator('artifact.schema.json')
export const validateModelCall: Validator<ModelCall> = validator('model-call.schema.json')
export const validateRunEventReport: Validator<RunEventReport> = validator('run-event-report.schema.json')
export const validateNewTask: Validator<NewTask> = validator('task.schema.json#/$defs/new_task')
