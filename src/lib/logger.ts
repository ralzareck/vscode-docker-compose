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
import { getConfig } from '@src/lib/config';
import { LogLevel } from '@src/lib/tools/logTypes';
import { fromString, toString, StringLogLevels } from '@src/lib/tools/logLevels';

/**
 * 
 */
export class Logger {
  private name: string;
  private level: LogLevel;
  private outputChannel: vscode.LogOutputChannel;

  constructor(name: string, level: LogLevel = LogLevel.Info) {
    this.name = name || 'Extension';
    this.level = fromString(getConfig('logLevel', toString(level)));
    this.outputChannel = vscode.window.createOutputChannel(this.name, { log: true });
    this.info(`Logger started, log level: ${toString(this.level)}`)
  }

  public getChannel(): vscode.LogOutputChannel {
    return this.outputChannel;
  }

  private shouldLog(level: LogLevel): boolean {
    return this.level !== LogLevel.Off && level <= this.level;
  }

  private log(level: LogLevel, message: string): void {
    if (!this.shouldLog(level)) {
      return;
    }

    // Log to VS Code LogOutputChannel if available
    if (this.outputChannel) {
      switch (level) {
        case LogLevel.Error:
          this.outputChannel.error(message);
          break;
        case LogLevel.Warn:
          this.outputChannel.warn(message);
          break;
        case LogLevel.Info:
          this.outputChannel.info(message);
          break;
        case LogLevel.Debug:
          this.outputChannel.debug(message);
          break;
        case LogLevel.Trace:
          this.outputChannel.trace(message);
          break;
      }
    } else {
      // Fallback to console when VS Code is not available
      console.log(`[${new Date().toISOString()}] [${level}] ${message}`);
    }
  }

  /**
   * Set the log level from a string value
   * @param level - String representation of log level (case-insensitive)
   */
  setLevelFromString(level: StringLogLevels): void {
    this.level = fromString(level);
    this.info(`Log level changed: ${toString(this.level)}`)
  }

  /**
   * Update log level from VS Code configuration
   * @param configSection - The configuration section (e.g., 'myExtension')
   * @param configKey - The configuration key for log level (default: 'logLevel')
   * @param defaultLevel - Default level if config is not found (default: 'info')
   */
  setLevelFromConfig(defaultLevel: StringLogLevels = 'INFO'): void {
    try {
      const logLevelSetting = getConfig('logLevel', defaultLevel);
      this.setLevelFromString(logLevelSetting);
    } catch {
      // If VS Code is not available or config fails, use default
      this.setLevelFromString(defaultLevel);
    }
  }

  public trace(message: string): void {
    this.log(LogLevel.Trace, message);
  }

  public debug(message: string): void {
    this.log(LogLevel.Debug, message);
  }

  public info(message: string): void {
    this.log(LogLevel.Info, message);
  }

  public warn(message: string): void {
    this.log(LogLevel.Warn, message);
  }

  public error(message: string): void {
    this.log(LogLevel.Error, message);
  }
}

let dockerComposeLogger: Logger | null = null;

export function initLogger(): vscode.LogOutputChannel {
  dockerComposeLogger ??= new Logger('Docker Compose Syntax')
  return dockerComposeLogger.getChannel();
}

export function getLogger(): Logger {
  dockerComposeLogger ??= new Logger('Docker Compose Syntax')
  return dockerComposeLogger;
}
