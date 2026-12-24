/**
 * Schema validation of compose files: decide which documents to validate,
 * run YAML parsing + ajv schema validation, and report errors as
 * diagnostics. The compiled validator comes from the SchemaProvider injected
 * by extension.ts.
 */

import * as vscode from "vscode";
import * as YAML from "yaml";
import type { ParsedNode } from "yaml";

import {
  getConfig,
  isJinjaComposeDocument,
  isTooLarge,
  recognizeComposeDocument,
} from "@src/lib/config";
import { describeAjvError, filterAjvErrors } from "@src/lib/errors/ajvErrors";
import { describeError } from "@src/lib/errors/describeError";
import {
  overlapsTemplateSpan,
  substituteJinja,
  type TemplateSpan,
} from "@src/lib/template/jinja";
import {
  collectComposeRefs,
  REF_SECTIONS,
  refMustExist,
  refTargetExists,
} from "@src/lib/compose/composeRefs";
import { keyRangeAt, nodeRange, rangeFromOffsets } from "@src/lib/yaml/yamlAst";
import { overlapsTemplateSpan, substituteJinja } from "@src/lib/template/jinja";
import { keyRangeAt, rangeFromOffsets } from "@src/lib/yaml/yamlAst";
import { secondDocumentOffset } from "@src/lib/yaml/multiDocument";

import {
  VALID_URI_SCHEMES,
  TEMPLATE_SUFFIX,
  DIAGNOSTIC_SOURCE,
  MAX_ALIAS_COUNT,
  MAX_DIAGNOSTICS,
  OBSOLETE_VERSION_MESSAGE,
} from "@src/features/diagnostic/diagnosticConstants";
import {
  stripComposeTags,
  rangeForError,
} from "@src/features/diagnostic/diagnosticUtils";
import { PARSE_DOCUMENT_OPTIONS } from "@src/lib/constants";

import { SchemaProvider } from "@src/schema/schemaProvider";

import { Logger } from "@src/lib/logger/logProvider";
const logger = Logger.getInstance();

/** Shown on the second `---` of a multi-document YAML stream. */
const MULTIPLE_DOCUMENTS_MESSAGE =
  "Invalid YAML: multiple documents are not supported \u2014 Docker Compose expects a single document per file; only the first one is validated";

export class DiagnosticProvider {
  private static _instance: DiagnosticProvider | undefined;
  private readonly diagnostics: vscode.DiagnosticCollection;

  private constructor(private readonly schemaProvider: SchemaProvider) {
    this.diagnostics =
      vscode.languages.createDiagnosticCollection(DIAGNOSTIC_SOURCE);
  }

  public static getInstance(): DiagnosticProvider {
    if (!DiagnosticProvider._instance) {
      DiagnosticProvider._instance = new DiagnosticProvider(
        SchemaProvider.getInstance(),
      );
    }
    return DiagnosticProvider._instance;
  }

  /**
   * Build an independent provider instance, isolated from the singleton's
   * state. Intended for tests: they can load their own schema (e.g. from a
   * fake cache) without touching — or depending on — the instance the
   * extension shares.
   * @returns A new, isolated SchemaProvider.
   */
  public static create(schemaProvider: SchemaProvider): DiagnosticProvider {
    return new DiagnosticProvider(schemaProvider);
  }

  public getDiagnostics(): vscode.DiagnosticCollection {
    return this.diagnostics;
  }

  public deleteDiagnostic(uri: vscode.Uri): void {
    this.diagnostics.delete(uri);
  }

  /**
   * Validate one document if it is a compose file, replacing its diagnostics.
   * @param document The document to validate.
   */
  public validateDocument(document: vscode.TextDocument): void {
    // One recognition pass decides both the boolean gate and the validation
    // mode used by the skip logic below.
    const recognition = recognizeComposeDocument(document);
    if (!recognition || !this.diagnostics) {
      return;
    }
    // Read-only views of compose files (git diff, merge editor, ...): skip so
    // the Problems panel does not list the same errors twice.
    if (!VALID_URI_SCHEMES.includes(document.uri.scheme)) {
      return;
    }
    // Whole-file Jinja templates in another language mode are not valid
    // YAML: highlighting still applies, but any {% ... %} / {{ ... }} block
    // would only produce false schema errors. The dedicated
    // jinja-docker-compose mode is validated through the substitution below.
    if (
      recognition.mode === "plain" &&
      TEMPLATE_SUFFIX.test(document.fileName || "")
    ) {
      logger.info(
        `${document.uri.fsPath}: skipped validation (Jinja template)`,
      );
      this.diagnostics.delete(document.uri);
      return;
    }
    // Read the text once: the size gate and the validation below must see
    // the same snapshot, and document.getText() is not free.
    const text = document.getText();
    if (isTooLarge(text)) {
      logger.info(
        `${document.uri.fsPath}: skipped validation (file larger than 2 MB)`,
      );
      // Drop diagnostics from before the file grew: stale errors must not
      // linger once validation is skipped.
      this.diagnostics.delete(document.uri);
      return;
    }
    let result: vscode.Diagnostic[];
    try {
      result = this.validateText(document, text);
    } catch (error) {
      // An unexpected failure must neither escape into the VS Code event
      // dispatcher nor leave diagnostics from an older version of the text.
      const detail = describeError(error);
      logger.error(`${document.uri.fsPath}: validation failed: ${detail}`);
      this.diagnostics.delete(document.uri);
      return;
    }
    logger.debug(
      `${document.uri.fsPath} [${document.languageId}, matched by ${recognition.reason}]: ${result.length} diagnostic(s)`,
    );
    this.diagnostics.set(document.uri, result);
  }

  /**
   * Core validation: parse the text with the `yaml` package (keeping source
   * tokens so node ranges are available), report YAML syntax errors first, and
   * only run the ajv schema validation once the document is syntactically valid
   * — ajv errors on a broken AST would be misleading.
   * @param document The document to validate.
   * @param rawText The document text; defaults to document.getText().
   *   validateDocument() threads the snapshot it already took for the size
   *   gate so the text is read at most once per validation.
   * @returns An array of diagnostics, empty when the document is valid.
   */
  public validateText(
    document: vscode.TextDocument,
    rawText: string = document.getText(),
  ): vscode.Diagnostic[] {
    const currentValidator = this.schemaProvider.getValidator();
    if (!currentValidator) {
      return [];
    }
    // Only the dedicated Jinja compose language is validated through the
    // substitution: inline tokens are replaced by same-length placeholders,
    // so the parse succeeds on templated files and every offset below is a
    // valid original coordinate; errors pointing at templated content are
    // dropped via the span overlap filter. Plain compose files keep the
    // strict single-pass validation.
    const { text, spans } = isJinjaComposeDocument(document)
      ? substituteJinja(rawText)
      : { text: rawText, spans: [] };
    // Docker Compose rejects multi-document streams, but parseDocument()
    // would silently validate only the first one and hide the problem.
    // Report the second document and stop before any parsing/validation:
    // ajv errors computed on document #1 alone would be misleading.
    const secondDocOffset = secondDocumentOffset(text);
    if (secondDocOffset !== null) {
      return [
        this.makeDiagnostic(
          document,
          rangeFromOffsets(document, secondDocOffset, secondDocOffset + 3),
          MULTIPLE_DOCUMENTS_MESSAGE,
        ),
      ];
    }
    let yamlDoc: YAML.Document.Parsed;
    try {
      // merge: true resolves YAML merge keys (<<: *anchor), which Compose files
      // commonly use to share configuration; under YAML 1.2 they would
      // otherwise surface as an ordinary "<<" key and fail schema validation.
      yamlDoc = YAML.parseDocument(text, PARSE_DOCUMENT_OPTIONS);
    } catch (error) {
      return [
        this.makeDiagnostic(
          document,
          new vscode.Range(0, 0, 1, 0),
          `Invalid YAML: ${describeError(error)}`,
        ),
      ];
    }

    const result: vscode.Diagnostic[] = [];
    for (const error of yamlDoc.errors.slice(0, MAX_DIAGNOSTICS)) {
      const start = (error.pos && error.pos[0]) || 0;
      const end = Math.max((error.pos && error.pos[1]) || 0, start + 1);
      // A syntax error on a templated token (e.g. an unterminated "{{")
      // would only repeat what the template engine already reports.
      if (overlapsTemplateSpan(spans, start, end)) {
        continue;
      }
      const range = rangeFromOffsets(document, start, end);
      result.push(
        this.makeDiagnostic(
          document,
          range,
          `Invalid YAML: ${error.message.split("\n")[0]}`,
        ),
      );
    }
    if (yamlDoc.errors.length > 0) {
      return result;
    }
    // An empty or comment-only file is not an error worth reporting.
    if (yamlDoc.contents === null) {
      return result;
    }

    // Warnings first, so they survive the MAX_DIAGNOSTICS cut-off below.
    const obsoleteVersion = this.obsoleteVersionDiagnostic(document, yamlDoc);
    if (obsoleteVersion) {
      result.push(obsoleteVersion);
    }

    stripComposeTags(yamlDoc);
    let instance: unknown;
    try {
      instance = yamlDoc.toJS({ maxAliasCount: MAX_ALIAS_COUNT });
    } catch (error) {
      // e.g. "Excessive alias count": report it instead of letting validation
      // die silently with stale diagnostics left on screen.
      return [
        this.makeDiagnostic(
          document,
          new vscode.Range(0, 0, 1, 0),
          `Cannot validate: ${describeError(error)}`,
        ),
      ];
    }
    if (!currentValidator.validate(instance)) {
      for (const error of filterAjvErrors(
        currentValidator.validate.errors || [],
      )) {
        const range = rangeForError(document, yamlDoc, error);
        // Type mismatches on templated values (the placeholder digits do
        // not satisfy every enum/pattern/boolean constraint) are artifacts
        // of the substitution, not user errors.
        if (
          overlapsTemplateSpan(
            spans,
            document.offsetAt(range.start),
            document.offsetAt(range.end),
          )
        ) {
          continue;
        }
        result.push(
          this.makeDiagnostic(document, range, describeAjvError(error)),
        );
        if (result.length >= MAX_DIAGNOSTICS) {
          break;
        }
      }
    }
    // Cross-reference warnings last: schema errors are more specific.
    for (const diagnostic of this.referenceDiagnostics(
      document,
      yamlDoc,
      spans,
    )) {
      if (result.length >= MAX_DIAGNOSTICS) {
        break;
      }
      result.push(diagnostic);
    }
    return result;
  }

  /**
   * Cross-reference warnings: a service name under `depends_on`, a network
   * name under `networks`, or a config/secret name that resolves to no
   * top-level key in this file. `docker compose` fails the project at load
   * time on all three, but the schema cannot catch them (any string is a
   * valid value). Named volumes are deliberately absent: compose creates
   * them on first use. Files with a top-level `include:` are skipped, since
   * included files may legitimately define the referenced names.
   * @param document The document containing the YAML.
   * @param yamlDoc The parsed YAML document.
   * @param spans The Jinja template spans (templated names are skipped).
   * @returns The reference warnings (may be empty).
   */
  private referenceDiagnostics(
    document: vscode.TextDocument,
    yamlDoc: YAML.Document.Parsed,
    spans: TemplateSpan[],
  ): vscode.Diagnostic[] {
    if (yamlDoc.has("include")) {
      return [];
    }
    const out: vscode.Diagnostic[] = [];
    for (const ref of collectComposeRefs(yamlDoc)) {
      if (!refMustExist(ref.kind)) {
        continue;
      }
      if (
        Array.isArray(ref.node.range) &&
        overlapsTemplateSpan(spans, ref.node.range[0], ref.node.range[1])
      ) {
        continue;
      }
      if (refTargetExists(yamlDoc, ref)) {
        continue;
      }
      out.push(
        this.makeDiagnostic(
          document,
          this.tokenRange(document, ref.node),
          `Unknown ${ref.kind} '${ref.name}': no matching entry under '${REF_SECTIONS[ref.kind]}'`,
          vscode.DiagnosticSeverity.Warning,
        ),
      );
    }
    return out;
  }

  /**
   * The range of a reference token, without the trailing line break the
   * `yaml` package includes in block-sequence scalars' ranges (the squiggle
   * would otherwise extend to the end of the line).
   * @param document The document containing the YAML.
   * @param node The node holding the reference.
   * @returns The trimmed range.
   */
  private tokenRange(
    document: vscode.TextDocument,
    node: ParsedNode,
  ): vscode.Range {
    const range = nodeRange(document, node);
    const covered = document.getText(range);
    const trailing = covered.length - covered.trimEnd().length;
    if (trailing === 0) {
      return range;
    }
    return new vscode.Range(
      range.start,
      document.positionAt(document.offsetAt(range.end) - trailing),
    );
  }

  /**
   * The top-level `version:` key is obsolete: the Compose Specification ignores
   * it and `docker compose` prints a warning for it. The schema still accepts it
   * (old files stay valid), so this is a warning, struck through as deprecated,
   * and can be switched off with `dockerComposeSyntax.warnObsoleteVersion`.
   * @param document The document containing the YAML.
   * @param yamlDoc The parsed YAML document.
   * @returns A warning on the `version` key, or null.
   */
  obsoleteVersionDiagnostic(
    document: vscode.TextDocument,
    yamlDoc: YAML.Document.Parsed,
  ): vscode.Diagnostic | null {
    const enabled = getConfig<boolean>("warnObsoleteVersion", true);
    if (
      enabled === false ||
      !YAML.isMap(yamlDoc.contents) ||
      !yamlDoc.has("version")
    ) {
      return null;
    }
    const range = keyRangeAt(document, yamlDoc, ["version"]);
    if (!range) {
      return null;
    }
    const diagnostic = this.makeDiagnostic(
      document,
      range,
      OBSOLETE_VERSION_MESSAGE,
      vscode.DiagnosticSeverity.Warning,
    );
    diagnostic.tags = [vscode.DiagnosticTag.Deprecated];
    return diagnostic;
  }

  /**
   * Build a diagnostic (error severity by default) stamped with this extension's source.
   * @param document The document containing the YAML.
   * @param range The range to underline.
   * @param message The message.
   * @param severity The severity (default Error).
   * @returns The diagnostic.
   */
  makeDiagnostic(
    document: vscode.TextDocument,
    range: vscode.Range,
    message: string,
    severity: vscode.DiagnosticSeverity = vscode.DiagnosticSeverity.Error,
  ): vscode.Diagnostic {
    const diagnostic = new vscode.Diagnostic(range, message, severity);
    diagnostic.source = DIAGNOSTIC_SOURCE;
    return diagnostic;
  }
}
