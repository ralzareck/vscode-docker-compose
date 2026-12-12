/**
 * Access to the extension settings: every read goes through getConfig() so
 * the configuration section name lives in exactly one place.
 */
import * as vscode from 'vscode';

/** The extension's configuration section in package.json. */
const CONFIG_SECTION = 'dockerComposeSyntax';

/**
 * Read one setting from the extension's configuration section.
 * @param key The setting key (e.g. 'includeYml').
 * @param defaultValue The value returned when the setting is unset.
 * @returns The configured value, or the default.
 */
export function getConfig<T>(key: string, defaultValue: T): T {
  return vscode.workspace.getConfiguration(CONFIG_SECTION).get<T>(key, defaultValue);
}
