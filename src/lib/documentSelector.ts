/**
 * Document Selector functions
 */

import * as vscode from "vscode";
import {
  COMPOSE_FILE_GLOBS,
  COMPOSE_YML_GLOBS,
  JINJA_LANGUAGE_ID,
} from "@src/lib/constants";

import { Logger } from "@src/lib/logger/logProvider";
const logger = Logger.getInstance();

/**
 * Document selector for the hover and completion providers: dedicated-language
 * files plus plain-yaml files whose names match the compose patterns (see
 * COMPOSE_FILE_GLOBS). The `.yml` globs are always listed because a selector
 * is fixed at activation, while the `includeYml` setting can change at any
 * time: the providers re-check isComposeDocument() on every request.
 */
export function composeSelector(): vscode.DocumentSelector {
  logger.info(
    `Documents selected: ${JSON.stringify([...COMPOSE_FILE_GLOBS, ...COMPOSE_YML_GLOBS])}`,
  );
  return [
    { language: "docker-compose" },
    { language: JINJA_LANGUAGE_ID },
    ...[...COMPOSE_FILE_GLOBS, ...COMPOSE_YML_GLOBS].map((pattern) => ({
      language: "yaml",
      pattern,
    })),
  ];
}
