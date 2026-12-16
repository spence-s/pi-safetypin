import {basename} from 'node:path';
import {
  forEachChild,
  parse,
  type SyntaxNode,
  type Word,
  type WordPart,
} from 'unbash';
import {permissionSelector, type PermissionRule} from '../config/permissions.ts';

export const permissionParseLimit = 64 * 1024;

export type PermissionInvocation = {
  argv: string[];
  end: number;
  pos: number;
  selectors: string[];
};

/**
 * Accepts quoting but rejects expansions and globs whose runtime argv cannot be known.
 */
function isLiteralWord(word: Word): boolean {
  /**
   * Quoted strings can still contain executable substitutions and dynamic expansions.
   */
  const isLiteralPart = (part: WordPart): boolean => {
    if (['Literal', 'SingleQuoted', 'AnsiCQuoted'].includes(part.type)) {
      return true;
    }

    return part.type === 'DoubleQuoted' || part.type === 'LocaleString' ? part.parts.every(child => isLiteralPart(child)) : false;
  };

  return (word.parts ?? []).every(part => isLiteralPart(part));
}

/**
 * Consumes only declared options so option values cannot be mistaken for positional arguments.
 */
function isArgumentMatch(
  argv: string[],
  literal: boolean[],
  options: NonNullable<PermissionRule['options']>,
  pattern: Pick<PermissionRule, 'arguments' | 'options'>,
): boolean {
  const positional: string[] = [];
  const present = new Set<string>();
  let isAfterSeparator = false;
  for (let index = 1; index < argv.length; index++) {
    if (literal[index] !== true) {
      break;
    }

    const word = argv[index]!;
    if (!isAfterSeparator && word === '--') {
      isAfterSeparator = true;
      continue;
    }

    if (isAfterSeparator || word === '-' || !word.startsWith('-')) {
      positional.push(word);
      continue;
    }

    const equals = word.startsWith('--') ? word.indexOf('=') : -1;
    const name = equals === -1 ? word : word.slice(0, equals);
    const option = Object.hasOwn(options, name) ? options[name] : undefined;
    if (option === undefined) {
      break;
    }

    if (option.takesValue) {
      if (equals === -1) {
        if (index + 1 >= argv.length || literal[index + 1] !== true || argv[index + 1] === '--') {
          return false;
        }

        index++;
      }
    } else if (equals !== -1) {
      return false;
    }

    present.add(name);
  }

  return (pattern.arguments ?? []).every((word, index) => positional[index] === word)
    && Object.keys(pattern.options ?? {}).every(name => present.has(name));
}

/**
 * Matches only confidently literal invocations; this is a workflow gate, not a shell security boundary.
 */
export function findPermissionInvocations(source: string, rules: PermissionRule[]): PermissionInvocation[] {
  if (source.length > permissionParseLimit || rules.length === 0) {
    return [];
  }

  const hasDisallowedControl = [...source].some(character => {
    const code = character.codePointAt(0) ?? 0;
    return (code < 32 && code !== 9) || code === 127;
  });
  if (hasDisallowedControl) {
    return [];
  }

  const configuredRules = rules.map(rule => {
    const options = {...rule.options};
    for (const exception of rule.passthrough ?? []) {
      if (typeof exception !== 'string') {
        Object.assign(options, exception.options);
      }
    }

    return {...rule, options, commandWords: rule.command.split(' ')};
  });
  const matches: PermissionInvocation[] = [];
  let hasParseError = false;

  /**
   * Uses unbash's own traversal so lazy nested scripts and new AST shapes receive the same inspection.
   */
  function visit(node: SyntaxNode): void {
    if (node.type === 'Script') {
      hasParseError ||= (node.errors?.length ?? 0) > 0;
    }

    if (node.type === 'Command' && node.name !== undefined) {
      const argv = [node.name.value, ...node.args.map(argument => argument.type === 'Word' ? argument.value : argument.text)];
      const literal = [isLiteralWord(node.name), ...node.args.map(argument => argument.type === 'Word' && isLiteralWord(argument))];
      const commandName = basename(argv[0] ?? '');
      const matched = configuredRules.filter(rule => {
        if (literal[0] !== true || commandName !== rule.commandWords[0]) {
          return false;
        }

        // Exceptions take precedence over this rule, never over another matching rule.
        const separator = argv.findIndex((argument, index) => index >= rule.commandWords.length
          && literal[index] === true && argument === '--');
        const searchEnd = separator === -1 ? argv.length : separator;
        const isPassthrough = (rule.passthrough ?? []).some(exception => {
          if (typeof exception !== 'string') {
            return isArgumentMatch(argv, literal, rule.options, exception);
          }

          const sequence = exception.split(' ');
          for (let index = rule.commandWords.length; index + sequence.length <= searchEnd; index++) {
            if (sequence.every((word, offset) => literal[index + offset] === true && argv[index + offset] === word)) {
              return true;
            }
          }

          return false;
        });
        if (isPassthrough) {
          return false;
        }

        if (rule.arguments !== undefined || Object.keys(rule.options).length > 0) {
          return isArgumentMatch(argv, literal, rule.options, {arguments: [...rule.commandWords.slice(1), ...rule.arguments ?? []]});
        }

        return rule.commandWords.every((word, index) => literal[index] === true
          && (index === 0 ? commandName : argv[index]) === word);
      }).map(rule => permissionSelector(rule));

      if (matched.length > 0) {
        matches.push({
          argv: [commandName, ...argv.slice(1)], end: node.end, pos: node.pos, selectors: matched,
        });
      }
    }

    forEachChild(node, visit);
  }

  visit(parse(source));
  return hasParseError ? [] : matches;
}
