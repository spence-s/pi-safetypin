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
export const permissionActionSchema = z.enum(['allow', 'ask', 'deny', 'stage']);
export const permissionRuleSchema = z.strictObject({
  action: permissionActionSchema,
  command: permissionCommandSchema,
  passthrough: z.array(passthroughSchema).transform(
    /**
     * Repeated exceptions have no effect and should not clutter the editor.
     */
    entries => [...new Set(entries)],
  ).optional(),
});
export const permissionsSchema = z.strictObject({
  commands: z.array(permissionRuleSchema).refine(
    /**
     * Equal normalized selectors in one file would make the policy ambiguous.
     */
    rules => new Set(rules.map(rule => rule.command)).size === rules.length,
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
      if (rules.get(rule.command)?.action !== 'deny') {
        rules.set(rule.command, rule);
      }
    }
  }

  return rules.values().toArray();
}
