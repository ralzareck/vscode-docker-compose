/**
 * Conflict detection: warn the user when an installed extension claims the
 * same compose files as this one (duplicate diagnostics, competing hovers).
 * The list is checked at activation and on every extension lifecycle change.
 */
import type { Extension } from "vscode";
import { commands, extensions, window } from "vscode";

import { Logger } from "@src/lib/logger/logProvider";
const logger = Logger.getInstance();

// A set of VSCode extension ID's that conflict with Docker Compose Syntax
const conflictingIDs = new Set([
  "p1c2u.docker-compose",
  "ms-azuretools.vscode-docker",
]);

// A set of VSCode extension ID's that are currently uninstalling
const uninstallingIDs = new Set<string>();

/**
 * Get all of the installed extensions that currently conflict with Docker Compose Syntax
 * @returns A list of extensions that are conflicting.
 */
function getConflictingExtensions(): Extension<unknown>[] {
  const conflictingExtensions: Extension<unknown>[] = [];
  conflictingIDs.forEach((extension) => {
    const ext = extensions.getExtension(extension);
    if (ext && !uninstallingIDs.has(ext.id)) {
      conflictingExtensions.push(ext);
    }
  });
  return conflictingExtensions;
}

/**
 * Display the uninstall conflicting extension notification if there are any conflicting extensions currently installed
 */
function showUninstallConflictsNotification(
  conflictingExts: Extension<unknown>[],
): void {
  // Add all available conflicting extensions to the uninstalling IDs set
  for (const ext of conflictingExts) {
    uninstallingIDs.add(ext.id);
  }
  const uninstallMsg = "Open Extension";

  // Gather all the conflicting display names
  let conflictMsg: string;
  if (conflictingExts.length === 1) {
    conflictMsg = `${conflictingExts[0].packageJSON.displayName} (${conflictingExts[0].packageJSON.id}) extension conflicts with Docker Compose Syntax. Please uninstall it.`;
  } else {
    const extNames: string[] = [];
    conflictingExts.forEach((ext) => {
      extNames.push(`${ext.packageJSON.displayName} (${ext.packageJSON.id})`);
    });
    conflictMsg = `The ${extNames.join(", ")} extensions conflict with Docker Compose Syntax. Please uninstall them.`;
  }

  if (conflictingExts.length > 0) {
    window
      .showInformationMessage(conflictMsg, uninstallMsg)
      .then((clickedMsg) => {
        logger.debug(JSON.stringify(clickedMsg));
        if (clickedMsg === uninstallMsg) {
          conflictingExts.forEach((ext) => {
            commands.executeCommand("extension.open", ext.id);
            uninstallingIDs.delete(ext.id);
          });
        }
      });
  }
}

/**
 * Finds extensions that conflict with Docker Compose Syntax.
 * If one or more conflicts are found then show an uninstall notification
 * If no conflicts are found then do nothing
 */
export function findConflicts(): void {
  const conflictingExtensions = getConflictingExtensions();
  if (conflictingExtensions.length > 0) {
    showUninstallConflictsNotification(conflictingExtensions);
  }
}
