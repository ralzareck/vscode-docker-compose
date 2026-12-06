/**
 * Output-channel logging shared by the schema loader, the validator and the
 * activation trace. The channel itself is created during activation and
 * disposed via context.subscriptions.
 */
import * as vscode from 'vscode';

const LOG_LEVELS = new Set(['DEBUG', 'INFO', 'WARN', 'ERROR', 'CRITICAL']);
const DEFAULT_LOG_LEVEL = 'INFO';
const SELECTED_LOG_LEVEL = vscode.workspace
                          .getConfiguration('dockerComposeSyntax')
                          .get('logLevel', DEFAULT_LOG_LEVEL);

let outputChannel: vscode.OutputChannel | null = null;

/** Create the shared output channel (caller pushes it to subscriptions). */
export function initOutputChannel(): vscode.OutputChannel {
  outputChannel = vscode.window.createOutputChannel('Docker Compose Syntax');
  return outputChannel;
}

/** Append a timestamped line to the output channel (no-op before activation). */
export function log(message: string, level: string = SELECTED_LOG_LEVEL): void {

  if (outputChannel) {
    if (LOG_LEVELS.has(level) && Array.from(LOG_LEVELS).indexOf(level) >= Array.from(LOG_LEVELS).indexOf(SELECTED_LOG_LEVEL)) {
      outputChannel.appendLine(`[${new Date().toISOString()}] [${level}] ${message}`);
    }
  }
}
