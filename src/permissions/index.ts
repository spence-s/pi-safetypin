import {
  isToolCallEventType,
  type ExtensionAPI,
  type ExtensionContext,
  type ToolCallEventResult,
} from '@earendil-works/pi-coding-agent';
import {permissionSelector} from '../config/permissions.ts';
import {PermissionStaging} from './staging.ts';
import {
  PermissionConfig,
  type PermissionRule,
} from './config.ts';
import {findPermissionInvocations} from './parser.ts';

export class Permissions {
  config: PermissionConfig | undefined;
  pi: ExtensionAPI;
  sessionApprovals = new Set<string>();
  staging = new PermissionStaging();

  /**
  * Creates one policy gate that remains independent from command execution.
  */
  constructor(pi: ExtensionAPI, config?: PermissionConfig) {
    this.pi = pi;
    this.config = config;
  }

  /**
  * Resolves literal invocations and applies the strongest resulting action.
  */
  async check(command: string, ctx: ExtensionContext): Promise<ToolCallEventResult | void> {
    this.config ??= new PermissionConfig(ctx.cwd);
    const {config} = this;
    await config.reload();
    const globalDenials = config.getScopedRules('global').filter(rule => rule.action === 'deny');
    const deniedSelectors = [...new Set(findPermissionInvocations(command, globalDenials)
      .flatMap(invocation => invocation.selectors))];
    if (deniedSelectors.length > 0) {
      return {
        block: true,
        reason: `Denied by global command permission policy (${deniedSelectors.join(', ')}).`,
      };
    }

    const rules = config.getEffectiveRules();
    const rulesByCommand = new Map(rules.map(rule => [permissionSelector(rule), rule]));
    const matchedRules: PermissionRule[] = [];
    for (const invocation of findPermissionInvocations(command, rules)) {
      const selector = invocation.selectors.toSorted((left, right) => right.split(' ').length - left.split(' ').length).at(0);
      const rule = selector === undefined ? undefined : rulesByCommand.get(selector);
      if (rule !== undefined) {
        matchedRules.push(rule);
      }
    }

    const action = (['deny', 'stage', 'ask', 'allow'] as const)
      .find(candidate => matchedRules.some(rule => rule.action === candidate));
    if (action === undefined || action === 'allow') {
      return;
    }

    const selectors = [...new Set(matchedRules.filter(rule => rule.action === action).map(rule => permissionSelector(rule)))];
    if (action === 'deny') {
      return {
        block: true,
        reason: `Denied by command permission policy (${selectors.join(', ')}).`,
      };
    }

    if (action === 'stage') {
      if (ctx.mode !== 'tui') {
        return {block: true, reason: 'Host command staging requires interactive TUI mode.'};
      }

      this.staging.queue(command, selectors);

      return {
        block: true,
        reason: `Blocked for host staging: ${command}\nMatched permission selector${selectors.length === 1 ? '' : 's'}: ${selectors.join(', ')}. The user must review and press Enter to run it.`,
        terminate: true,
      };
    }

    if (this.sessionApprovals.has(command)) {
      return;
    }

    if (!ctx.hasUI) {
      return {
        block: true,
        reason: `Command permission required for ${selectors.join(', ')}, but no confirmation UI is available.`,
      };
    }

    const choice = await ctx.ui.select(
      `Command permission required (${selectors.join(', ')})\n\n${command}`,
      ['Allow once', 'Allow for this session', 'Deny and steer…', 'Deny'],
    );
    if (choice === 'Allow for this session') {
      this.sessionApprovals.add(command);
      return;
    }

    if (choice === 'Allow once') {
      return;
    }

    if (choice === 'Deny and steer…') {
      const input = await ctx.ui.input('Steer the agent');
      const steering = input?.trim();
      if (steering !== undefined && steering.length > 0) {
        this.pi.sendUserMessage(steering, {deliverAs: 'steer'});
      }
    }

    return {block: true, reason: 'Command blocked by user.'};
  }

  /**
   * Keeps gating independent from sandbox execution and uses only Safety Pin's configuration entrypoint.
   */
  register(): void {
    this.pi.on('tool_call', async (event, ctx) => isToolCallEventType('bash', event) ? this.check(event.input.command, ctx) : undefined);

    this.pi.on('agent_settled', (event, ctx) => {
      if (event.aborted) {
        this.staging.clear();
        return;
      }

      this.staging.settle(this.pi, ctx);
    });

    this.pi.on('session_start', async (_event, ctx) => {
      this.staging.clear();
      this.sessionApprovals.clear();
      this.config = new PermissionConfig(ctx.cwd);
      try {
        await this.config.reload();
      } catch (error) {
        ctx.ui.notify(`Command permissions: ${error instanceof Error ? error.message : String(error)}`, 'error');
      }
    });

    this.pi.on('session_shutdown', () => {
      this.staging.clear();
      this.sessionApprovals.clear();
    });

    this.pi.on('session_tree', () => {
      this.staging.clear();
    });

    this.pi.on('before_agent_start', async (_event, ctx) => {
      this.staging.clear();
      this.config ??= new PermissionConfig(ctx.cwd);
      const {config} = this;
      await config.reload();
      if (config.getEffectiveRules().every(rule => rule.action !== 'stage')) {
        return;
      }

      return {
        message: {
          customType: 'safetypin-permissions-stage-guidance',
          content: [
            'Call host-routed Bash commands one at a time. Matching calls stop the run and require the user to review and press Enter.',
            'The entire submitted command runs on the host, outside the sandbox. Pi resumes automatically after its result is recorded.',
          ].join(' '),
          display: false,
        },
      };
    });
  }
}
