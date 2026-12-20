/**
 * The compiled ajv validator: build it from a candidate schema with Ajv2020
 * (which also acts as a sanity check on the schema itself) and hold the
 * currently active instance.
 *
 * It deliberately knows nothing about where a candidate schema comes from
 * (bundled file or cache) or how it is persisted; orchestration of that lives
 * in @src/schema/schemaProvider.
 */
import { Ajv2020 } from "ajv/dist/2020";
import { describeError } from "@src/lib/errors/describeError";
import { AJV_OPTIONS } from "@src/lib/constants";
import { SchemaRoot } from "@src/lib/schemaLookup";
import { Logger } from "@src/lib/logger/logProvider";

const logger = Logger.getInstance();

/** Compiled ajv validator, or null if loading/compilation failed. */
export interface CompiledValidator {
  validate: ReturnType<Ajv2020["compile"]>;
  version: string;
  /** Where the schema came from: "bundled", "cached" or "downloaded". */
  source: string;
}

export class ValidatorService {
  /** The active compiled validator, or null when no schema is loaded. */
  private compiled: CompiledValidator | null = null;

  /**
   * The active compiled validator, or null when no schema is loaded.
   * @returns The compiled validator or null.
   */
  public get(): CompiledValidator | null {
    return this.compiled;
  }

  /**
   * Replace the active validator (null clears it).
   * @param validator The compiled validator to activate, or null to clear.
   */
  public set(validator: CompiledValidator | null): void {
    this.compiled = validator;
  }

  /**
   * Compile a schema with Ajv2020, which also acts as a sanity check on the
   * schema itself. Returns null (and logs why) when it does not compile.
   * @param candidate The parsed schema.
   * @param label Where the schema comes from, for the log message.
   * @returns The compiled validator, or null.
   */
  public compile(
    candidate: SchemaRoot,
    label: string,
  ): CompiledValidator | null {
    try {
      const compiled: CompiledValidator = {
        validate: new Ajv2020(AJV_OPTIONS).compile(candidate),
        version:
          typeof candidate.$id === "string"
            ? candidate.$id
            : "compose_spec.json",
        source: label,
      };
      logger.debug(`Compiled ${label} schema (${compiled.version})`);
      return compiled;
    } catch (error) {
      logger.error(`Cannot compile ${label} schema: ${describeError(error)}`);
      return null;
    }
  }
}
