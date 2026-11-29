import { z } from 'zod';
export const BASIC_RESEARCH_POLICY = 'research-json-v1';
export interface ResearchParagraph {
  id: string;
  text: string;
}
interface Schema {
  $ref?: string;
  type?: string | string[];
  anyOf?: Schema[];
  oneOf?: Schema[];
  const?: unknown;
  enum?: unknown[];
  required?: string[];
  properties?: Record<string, Schema>;
  items?: Schema;
}
// JSON Schema is data, never executable validation code.
/** Strip content quotas/regular expressions from generation contracts; retain field and type definitions. */
export function basicJsonSchema<T>(value: T): T {
  if (Array.isArray(value)) return value.map(basicJsonSchema) as T;
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(
    Object.entries(value)
      .filter(
        ([key]) =>
          ![
            'minLength',
            'maxLength',
            'pattern',
            'minItems',
            'maxItems',
            'minimum',
            'maximum',
          ].includes(key),
      )
      .map(([key, v]) => [key, basicJsonSchema(v)]),
  ) as T;
}
export function checkJsonShape(
  value: unknown,
  schema: Schema,
  root = schema,
  path = '$',
): void {
  if (schema.$ref) {
    const resolved = schema.$ref
      .split('/')
      .slice(1)
      .reduce<unknown>(
        (n, k) =>
          n && typeof n === 'object'
            ? (n as Record<string, unknown>)[k]
            : undefined,
        root,
      );
    if (!resolved) throw Error('JSON契约引用不可用');
    return checkJsonShape(value, resolved as Schema, root, path);
  }
  if (schema.anyOf || schema.oneOf) {
    for (const branch of schema.anyOf ?? schema.oneOf ?? []) {
      try {
        checkJsonShape(value, branch, root, path);
        return;
      } catch {
        /* Try the next structural alternative. */
      }
    }
    throw Error(`${path}: JSON字段类型不匹配`);
  }
  const types = Array.isArray(schema.type) ? schema.type : [schema.type];
  const type =
    value === null ? 'null' : Array.isArray(value) ? 'array' : typeof value;
  if (
    schema.type &&
    !types.includes(type) &&
    !(
      types.includes('integer') &&
      typeof value === 'number' &&
      Number.isInteger(value)
    )
  )
    throw Error(`${path}: JSON字段类型不匹配，应为${types.join('/')}`);
  if (typeof value === 'number' && !Number.isFinite(value))
    throw Error(`${path}: JSON数字无效`);
  if (schema.const !== undefined && value !== schema.const)
    throw Error(`${path}: JSON契约常量不匹配`);
  if (schema.enum && !schema.enum.includes(value))
    throw Error(`${path}: JSON枚举值不匹配`);
  if (type === 'object') {
    const obj = value as Record<string, unknown>;
    for (const key of schema.required ?? [])
      if (!(key in obj)) throw Error(`${path}.${key}: JSON缺少必要字段`);
    for (const [key, child] of Object.entries(schema.properties ?? {}))
      if (key in obj)
        checkJsonShape(obj[key], child as Schema, root, `${path}.${key}`);
  }
  if (type === 'array' && schema.items)
    (value as unknown[]).forEach((v, i) =>
      checkJsonShape(v, schema.items!, root, `${path}[${i}]`),
    );
}
/** A located quotation is a source pointer, NOT certification of the summary's accuracy. */
export function locateResearchReferences<T>(
  value: T,
  paragraphs: ResearchParagraph[],
): T {
  const source = new Map(paragraphs.map((p) => [p.id, p.text]));
  function visit(v: unknown): unknown {
    if (Array.isArray(v)) return v.map(visit);
    if (!v || typeof v !== 'object') return v;
    const obj = v as Record<string, unknown>;
    const copy = Object.fromEntries(
      Object.entries(obj).map(([key, child]) => [key, visit(child)]),
    );
    if (typeof obj.paragraphId === 'string' && typeof obj.quote === 'string')
      copy.locationStatus =
        obj.quote.length && source.get(obj.paragraphId)?.includes(obj.quote)
          ? 'AVAILABLE'
          : 'UNAVAILABLE';
    return copy;
  }
  return visit(value) as T;
}
export function checkResearchJson<S extends z.ZodType>(
  value: unknown,
  schema: S,
  paragraphs: ResearchParagraph[],
): z.output<S> {
  checkJsonShape(value, basicJsonSchema(z.toJSONSchema(schema)) as Schema);
  return locateResearchReferences(
    structuredClone(value) as z.output<S>,
    paragraphs,
  );
}
