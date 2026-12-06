/**
 * Leveled output-channel logging shared by the schema loader, the validator,
 * the hover logic and the activation trace. The channel itself is created
 * during activation and disposed via context.subscriptions.
 *
 * The minimum level comes from the `dockerComposeSyntax.logLevel` setting
 * (default INFO) and is read lazily on every log call, so changes to the
 * setting take effect without a reload. Messages with a level below the
 * configured minimum are dropped.
 */
import * as vscode from 'vscode';

/** Supported levels, ordered from most to least verbose. */
const LOG_LEVELS = ['DEBUG', 'INFO', 'WARN', 'ERROR', 'CRITICAL'] as const;

type LogLevel = (typeof LOG_LEVELS)[number];

const DEFAULT_LOG_LEVEL: LogLevel = 'INFO';

/** Read the configured minimum level, falling back to INFO on bad values. */
function minimumLogLevel(): LogLevel {
  try {
    const configured = vscode.workspace
      .getConfiguration('dockerComposeSyntax')
      .get<string>('logLevel', DEFAULT_LOG_LEVEL);
    return (LOG_LEVELS as readonly string[]).includes(configured) ? (configured as LogLevel) : DEFAULT_LOG_LEVEL;
  } catch {
    return DEFAULT_LOG_LEVEL;
  }
}

let outputChannel: vscode.OutputChannel | null = null;

/** Create the shared output channel (caller pushes it to subscriptions). */
export function initOutputChannel(): vscode.OutputChannel {
  outputChannel = vscode.window.createOutputChannel('Docker Compose Syntax');
  return outputChannel;
}

/**
 * Append a level-stamped, timestamped line to the output channel. No-op
 * before activation and for messages below the configured minimum level.
 */
export function log(message: string, level: LogLevel = 'INFO'): void {
  if (!outputChannel) {
    return;
  }
  if (LOG_LEVELS.indexOf(level) < LOG_LEVELS.indexOf(minimumLogLevel())) {
    return;
  }
  outputChannel.appendLine(`[${new Date().toISOString()}] [${level}] ${message}`);
}
