import {basename} from 'node:path';
import {
  forEachChild,
  parse,
  type SyntaxNode,
  type Word,
  type WordPart,
} from 'unbash';
import type {PermissionRule} from './config.ts';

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

  const configuredRules = rules.map(rule => ({
    ...rule,
    commandWords: rule.command.split(/\s+/v),
    passthroughWords: (rule.passthrough ?? []).map(sequence => sequence.split(/\s+/v)),
  }));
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
      const matched = configuredRules
        .filter(rule => rule.commandWords.length <= argv.length
          && rule.commandWords.every((word, index) => literal[index] === true
            && (index === 0 ? commandName : argv[index]) === word))
        .filter(rule => {
          const separator = argv.findIndex((argument, index) => index >= rule.commandWords.length
            && literal[index] === true
            && argument === '--');
          const searchEnd = separator === -1 ? argv.length : separator;
          return !rule.passthroughWords.some(sequence => {
            for (let index = rule.commandWords.length; index + sequence.length <= searchEnd; index++) {
              if (sequence.every((word, offset) => literal[index + offset] === true && argv[index + offset] === word)) {
                return true;
              }
            }

            return false;
          });
        })
        .map(rule => rule.command);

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
