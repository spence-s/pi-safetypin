import {z} from 'zod';

/**
 * Keeps selectors literal so policy editing never introduces shell evaluation or glob matching.
 */
function normalizeSequence(value: string, hasExecutable: boolean): string {
  const sequence = value.trim().replaceAll(/ +/gv, ' ');
  const words = sequence.split(' ');
  const isInvalid = [...value].some(character => (character.codePointAt(0) ?? 0) < 32 || character.codePointAt(0) === 127)
    || words.some((word, index) => word.length === 0 || [...word].some(character => !/\w/v.test(character)
      && !(hasExecutable && index === 0 ? '%+,-.:=@' : '%+,-./:=@').includes(character)));
  if (isInvalid || sequence.length === 0) {
    throw new TypeError('Use an executable name and optional literal arguments, separated by spaces; no shell syntax.');
  }

  return sequence;
}

export const permissionCommandSchema = z.string().transform(
  /**
   * Converts validation failures into field errors for both JSON loading and interactive editing.
   */
  (value, ctx) => {
    try {
      return normalizeSequence(value, true);
    } catch (error) {
      ctx.addIssue({code: 'custom', message: error instanceof Error ? error.message : String(error)});
      return z.NEVER;
    }
  },
);
const passthroughSchema = z.string().transform(
  /**
   * Exceptions may contain path arguments, but remain literal sequences rather than shell patterns.
   */
  (value, ctx) => {
    try {
      return normalizeSequence(value, false);
    } catch (error) {
      ctx.addIssue({code: 'custom', message: error instanceof Error ? error.message : String(error)});
      return z.NEVER;
    }
  },
);
const argumentSchema = passthroughSchema.refine(value => !value.includes(' '), 'Each argument must be one literal word.');
const optionsSchema = z.record(
  z.string().regex(/^(?:-[0-9A-Za-z]|--[0-9A-Za-z][\-0-9A-Za-z]*)$/v, 'Use a short or long option name.'),
  z.strictObject({takesValue: z.boolean()}),
);
const argumentMatchSchema = z.strictObject({
  arguments: z.array(argumentSchema).min(1).optional(),
  options: optionsSchema.refine(value => Object.keys(value).length > 0, 'Specify at least one option.').optional(),
}).refine(value => value.arguments !== undefined || value.options !== undefined, 'Specify arguments or options.');
export const permissionActionSchema = z.enum(['allow', 'ask', 'deny', 'stage']);
export const permissionRuleSchema = z.strictObject({
  action: permissionActionSchema,
  command: permissionCommandSchema,
  arguments: z.array(argumentSchema).min(1).optional(),
  options: optionsSchema.optional(),
  passthrough: z.array(z.union([passthroughSchema, argumentMatchSchema], {error: 'Use literal argument sequences or objects with arguments/options; no shell syntax.'})).transform(
    /**
     * Keeps repeated exceptions from cluttering saved rules without discarding structured conditions.
     */
    entries => entries.filter((entry, index) => entries.findIndex(candidate => JSON.stringify(candidate) === JSON.stringify(entry)) === index),
  ).optional(),
}).superRefine(
  /**
   * One option must consume values consistently in the rule and its exceptions.
   */
  (rule, ctx) => {
    const options = new Map(Object.entries(rule.options ?? {}));
    for (const exception of rule.passthrough ?? []) {
      if (typeof exception === 'string') {
        continue;
      }

      for (const [name, option] of Object.entries(exception.options ?? {})) {
        if (options.has(name) && options.get(name)?.takesValue !== option.takesValue) {
          ctx.addIssue({code: 'custom', message: 'Conflicting takesValue for ' + name + '.'});
        }

        options.set(name, option);
      }
    }
  },
);

/**
 * Gives equivalent literal and structured selectors the same identity across scopes, checks, and settings.
 */
export function permissionSelector(rule: {command: string; arguments?: string[] | undefined}): string {
  return [rule.command, ...rule.arguments ?? []].join(' ');
}

export const permissionsSchema = z.strictObject({
  commands: z.array(permissionRuleSchema).refine(
    /**
     * Equal normalized selectors in one file would make the policy ambiguous.
     */
    rules => new Set(rules.map(rule => permissionSelector(rule))).size === rules.length,
    'Duplicate permission command. Use one rule per selector in each scope.',
  ).optional(),
});
export type PermissionAction = z.infer<typeof permissionActionSchema>;
export type PermissionRule = z.infer<typeof permissionRuleSchema>;
export type PermissionsConfig = z.infer<typeof permissionsSchema>;

/**
 * Preserves earlier denials while letting more local scopes replace other equal selectors.
 */
export function mergePermissionRules(...scopes: Array<PermissionsConfig | undefined>): PermissionRule[] {
  const rules = new Map<string, PermissionRule>();
  for (const scope of scopes) {
    for (const rule of scope?.commands ?? []) {
      const selector = permissionSelector(rule);
      if (rules.get(selector)?.action !== 'deny') {
        rules.set(selector, rule);
      }
    }
  }

  return rules.values().toArray();
}
