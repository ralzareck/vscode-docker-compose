/**
 * Utility functions for LogLevel enum
 */

import { LogLevel } from '@src/lib/logger/logTypes';

/** Supported levels, ordered from most to least verbose. */
const LOG_LEVELS = ['OFF', 'DEBUG', 'TRACE', 'INFO', 'WARN', 'ERROR'] as const;

export type StringLogLevels = (typeof LOG_LEVELS)[number];

/**
 * Convert a string log level to LogLevel enum
 * @param level - String representation of log level (case-insensitive)
 * @returns LogLevel enum value
 */
export function fromString(level: StringLogLevels): LogLevel {
  switch (level) {
    case 'OFF':
      return LogLevel.Off;
    case 'ERROR':
      return LogLevel.Error;
    case 'WARN':
      return LogLevel.Warn;
    case 'INFO':
      return LogLevel.Info;
    case 'DEBUG':
      return LogLevel.Debug;
    case 'TRACE':
      return LogLevel.Trace;
    default:
      return LogLevel.Info; // Default fallback
  }
}

/**
 * Convert LogLevel enum to string representation
 * @param level - LogLevel enum value
 * @returns String representation of the log level
 */
export function toString(level: LogLevel): StringLogLevels {
  switch (level) {
    case LogLevel.Off:
      return 'OFF';
    case LogLevel.Error:
      return 'ERROR';
    case LogLevel.Warn:
      return 'WARN';
    case LogLevel.Info:
      return 'INFO';
    case LogLevel.Debug:
      return 'DEBUG';
    case LogLevel.Trace:
      return 'TRACE';
    default:
      return 'INFO';
  }
}

/**
 * Get all valid string log level options
 * @returns Array of valid log level strings
 */
export function getValidLevels(): readonly string[] {
  return LOG_LEVELS;
}
