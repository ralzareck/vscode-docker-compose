/**
 * The minimum level is cached from the `dockerComposeSyntax.logLevel` setting
 * (default INFO) and refreshed by setLevelFromConfig(), which extension.ts
 * calls at activation and whenever the configuration changes. Messages with
 * a level below the cached minimum are dropped — before the channel is ever
 * created: with `logLevel: OFF` no message ever reaches an output channel
 * (extension.ts does still hold one channel for disposal).
 *
 * getInstance() is deliberately side-effect-free (no vscode API access), so
 * modules can safely hold `const logger = Logger.getInstance()` at module
 * scope: importing them does nothing; the channel and the "Logger started"
 * line only appear when the extension activates or the first message is
 * written. Until setLevelFromConfig() primes the cache (first statement of
 * activate()), messages are judged against the INFO default.
 */
import * as vscode from "vscode";
import { getConfig } from "@src/lib/config";
import { LogLevel } from "@src/lib/logger/logTypes";
import {
  fromString,
  toString,
  StringLogLevels,
} from "@src/lib/logger/logLevels";

/**
 * Leveled logger backed by a vscode LogOutputChannel: one shared instance
 * (Logger.getInstance()) writes to the channel created for the extension,
 * honouring the dockerComposeSyntax.logLevel setting on every call.
 */
export class Logger {
  private static _instance: Logger | undefined;
  private name: string;
  private currentLevel: LogLevel = LogLevel.Info;
  private outputChannel?: vscode.LogOutputChannel;

  constructor(name: string) {
    this.name = name || "Extension";
  }

  public static getInstance(): Logger {
    if (!Logger._instance) {
      Logger._instance = new Logger("Docker Compose Syntax");
    }
    return Logger._instance;
  }

  private get channel(): vscode.LogOutputChannel {
    if (!this.outputChannel) {
      this.outputChannel = vscode.window.createOutputChannel(this.name, {
        log: true,
      });
      this.info(`Logger started, log level: ${toString(this.currentLevel)}`);
    }
    return this.outputChannel;
  }

  public getChannel(): vscode.LogOutputChannel {
    return this.channel;
  }

  private shouldLog(level: LogLevel): boolean {
    return this.currentLevel !== LogLevel.Off && level <= this.currentLevel;
  }

  private log(level: LogLevel, message: string): void {
    if (!this.shouldLog(level)) {
      return;
    }

    switch (level) {
      case LogLevel.Error:
        this.channel.error(message);
        break;
      case LogLevel.Warn:
        this.channel.warn(message);
        break;
      case LogLevel.Info:
        this.channel.info(message);
        break;
      case LogLevel.Debug:
        this.channel.debug(message);
        break;
      case LogLevel.Trace:
        this.channel.trace(message);
        break;
    }
  }

  /**
   * Set the log level from a string value
   * @param level - String representation of log level (case-insensitive)
   */
  private setLevelFromString(level: StringLogLevels): void {
    this.currentLevel = fromString(level);
  }

  /**
   * Update the level from the dockerComposeSyntax.logLevel setting, falling
   * back to the given default when the setting is unreadable.
   * @param defaultLevel - Default level if the config is not found (default: 'INFO')
   */
  setLevelFromConfig(defaultLevel: StringLogLevels = "INFO"): void {
    try {
      const logLevelSetting = getConfig("logLevel", defaultLevel);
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
