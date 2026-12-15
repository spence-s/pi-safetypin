import type {ExtensionAPI, ExtensionContext} from '@earendil-works/pi-coding-agent';

type PendingCommand = {additional: number; command: string; selectors: string[]};

export class PermissionStaging {
  private pending: PendingCommand | undefined;
  private timer: ReturnType<typeof setInterval> | undefined;

  /**
   * Retains only one host command so a batch cannot silently schedule multiple host executions.
   */
  queue(command: string, selectors: string[]): void {
    if (this.pending === undefined) {
      this.pending = {additional: 0, command, selectors};
    } else {
      this.pending.additional += 1;
    }
  }

  /**
   * Prevents an abandoned review or a replaced session from triggering a later continuation.
   */
  clear(): void {
    this.pending = undefined;
    clearInterval(this.timer);
    this.timer = undefined;
  }

  /**
   * Observes persisted results because Pi has no public user-Bash completion event; execution stays owned by Pi.
   */
  settle(pi: ExtensionAPI, ctx: ExtensionContext): void {
    const {pending} = this;
    this.clear();
    if (pending === undefined || ctx.mode !== 'tui') {
      return;
    }

    const extra = pending.additional > 0 ? ` ${pending.additional} additional host-routed commands were blocked; retry one at a time.` : '';
    if (ctx.ui.getEditorText() !== '') {
      ctx.ui.notify(`Host staging skipped because the editor contains user text. Blocked command: ${pending.command}.${extra}`, 'warning');
      return;
    }

    ctx.ui.setEditorText(`!${pending.command}`);
    ctx.ui.notify(`Host command staged for review (${pending.selectors.join(', ')}). The entire command runs outside the sandbox. Edit or delete it; press Enter only to run it.${extra}`, 'warning');
    let leafId = ctx.sessionManager.getLeafId();
    // Poll only the leaf while waiting for review; inspect the branch only when new entries arrive.
    this.timer = setInterval(() => {
      const nextLeafId = ctx.sessionManager.getLeafId();
      if (nextLeafId === leafId) {
        return;
      }

      const branch = ctx.sessionManager.getBranch();
      const previousIndex = leafId === null ? -1 : branch.findIndex(entry => entry.id === leafId);
      if (leafId !== null && previousIndex === -1) {
        this.clear();
        return;
      }

      leafId = nextLeafId;
      for (const entry of branch.slice(previousIndex + 1)) {
        if (entry.type !== 'message') {
          continue;
        }

        const {message} = entry;
        if (message.role === 'user' || message.role === 'assistant') {
          this.clear();
          return;
        }

        if (message.role !== 'bashExecution') {
          continue;
        }

        this.clear();
        if (message.command !== pending.command || message.excludeFromContext === true || message.cancelled) {
          return;
        }

        pi.sendMessage({
          customType: 'safetypin-permissions-stage-continue',
          content: 'The reviewed host command has finished. Continue working on the current task using its recorded result. Do not rerun it merely because it was previously blocked.',
          display: false,
        }, {triggerTurn: true});
        return;
      }
    }, 100);
    this.timer.unref();
  }
}
