// What every reel command shares as a command: its arguments, its help, and
// how a failure becomes an exit code. Node's own modules only, so the skill's
// folder runs wherever it is copied, with Node 22.18 or later.
import { readFileSync } from "node:fs";
import { parseArgs, type ParseArgsOptionsConfig } from "node:util";

/** A failure of the command itself, bad arguments or an unreadable file: exit 125. */
export class UsageError extends Error {}

/** The film or the machine is not in the state the command needs: exit 1, or the code given. */
export class ReelError extends Error {
  code: number;

  /**
   * @param message What is wrong and what to do next.
   * @param code The exit code, 1 unless the failure has one of its own.
   */
  constructor(message: string, code = 1) {
    super(message);
    this.code = code;
  }
}

/** The parsed options of a command: text, a flag, or absent. */
export type Values = Record<string, string | boolean | undefined>;

/**
 * Reads an option that takes text.
 *
 * @param values The parsed options.
 * @param name The option's name, without dashes.
 */
export function text(values: Values, name: string) {
  const value = values[name];
  return typeof value === "string" ? value : undefined;
}

/**
 * Reads an option the command cannot do without.
 *
 * @param values The parsed options.
 * @param name The option's name, without dashes.
 */
export function required(values: Values, name: string) {
  const value = text(values, name);
  if (value === undefined) throw new UsageError(`--${name} is required`);
  return value;
}

/**
 * Parses a whole number given on the command line.
 *
 * @param option The option's name, for the message.
 * @param raw The value as typed.
 * @param minimum The smallest value accepted.
 */
export function wholeNumber(option: string, raw: string, minimum: number) {
  const value = Number(raw);
  if (raw.trim() === "" || !Number.isInteger(value) || value < minimum) {
    throw new UsageError(
      `${option}: expected a whole number of ${minimum} or more, got ${raw}`,
    );
  }
  return value;
}

/**
 * Reads a JSON file.
 *
 * @param path The file.
 */
export function readJson(path: string): unknown {
  let content: string;
  try {
    content = readFileSync(path, "utf8");
  } catch (error) {
    throw new UsageError(`cannot read ${path}: ${(error as Error).message}`);
  }
  try {
    return JSON.parse(content);
  } catch (error) {
    throw new UsageError(`${path}: not JSON: ${(error as Error).message}`);
  }
}

/**
 * Tells a JSON object from every other JSON value.
 *
 * @param value The value.
 */
export function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Runs a command: parses its arguments, prints its help on --help, and turns
 * what it throws into its exit code, 125 for a failure of the command itself.
 *
 * @param command The command's name, help text and options.
 * @param action What it does with the parsed options and positional arguments.
 */
export async function main(
  command: { name: string; help: string; options: ParseArgsOptionsConfig },
  action: (values: Values, positionals: string[]) => void | Promise<void>,
) {
  try {
    const { values, positionals } = parseArgs({
      options: { ...command.options, help: { type: "boolean", short: "h" } },
      allowPositionals: true,
      strict: true,
    });
    if (values.help) {
      console.log(command.help);
      return;
    }
    await action(values as Values, positionals);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`${command.name}: ${message}`);
    process.exitCode = error instanceof ReelError ? error.code : 125;
  }
}
