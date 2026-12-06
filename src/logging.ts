/**
 * Output-channel logging shared by the schema loader, the validator and the
 * activation trace. The channel itself is created during activation and
 * disposed via context.subscriptions.
 */
import * as vscode from 'vscode';

let outputChannel: vscode.OutputChannel | null = null;

/** Create the shared output channel (caller pushes it to subscriptions). */
export function initOutputChannel(): vscode.OutputChannel {
  outputChannel = vscode.window.createOutputChannel('Docker Compose Syntax');
  return outputChannel;
}

/** Append a timestamped line to the output channel (no-op before activation). */
export function log(message: string): void {
  if (outputChannel) {
    outputChannel.appendLine(`[${new Date().toISOString()}] ${message}`);
  }
}
