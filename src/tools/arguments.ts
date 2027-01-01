import { z } from "zod";

const INTEGER = "Input should be a valid integer";
const TOO_LARGE = "Unable to parse input string as an integer, exceeded maximum size";
const BOOLEAN = "Input should be a valid boolean";
const INTEGER_TEXT = /^\s*[+-]?\d+(?:_\d+)*(?:\.0+)?\s*$/;
const TRUE_TEXTS: ReadonlySet<string> = new Set(["true", "t", "yes", "y", "on", "1"]);
const FALSE_TEXTS: ReadonlySet<string> = new Set(["false", "f", "no", "n", "off", "0"]);

function integerOf(value: unknown): number {
  if (typeof value === "string") {
    if (!INTEGER_TEXT.test(value)) throw new TypeError(`${INTEGER}, unable to parse string as an integer`);
    return integerOf(Number(value.replaceAll("_", "")));
  }
  if (typeof value === "boolean") return Number(value);
  if (typeof value !== "number") throw new TypeError(INTEGER);
  if (!Number.isInteger(value)) throw new TypeError(`${INTEGER}, got a number with a fractional part`);
  if (!Number.isSafeInteger(value)) throw new TypeError(TOO_LARGE);
  return value;
}

function booleanOf(value: unknown): boolean {
  if (typeof value === "boolean") return value;
  if (typeof value !== "string" && !Number.isInteger(value)) throw new TypeError(BOOLEAN);
  const text = String(value).toLowerCase();
  if (TRUE_TEXTS.has(text)) return true;
  if (FALSE_TEXTS.has(text)) return false;
  throw new TypeError(`${BOOLEAN}, unable to interpret input`);
}

/** The default is also in the metadata: zod leaves it out of the JSON Schema when it converts the argument. */
function converted<T extends number | boolean>(
  type: "integer" | "boolean",
  convert: (value: unknown) => T,
  initial: T,
) {
  return z
    .unknown()
    .meta({ type, default: initial })
    .transform((value, context) => {
      try {
        return convert(value);
      } catch (error) {
        if (!(error instanceof TypeError)) throw error;
        context.addIssue(error.message);
        return z.NEVER;
      }
    })
    .prefault(initial);
}

/** An integer, also given as a text such as "300" because some clients send every argument as a text. */
export const integer = (initial: number) => converted<number>("integer", integerOf, initial);

/** A boolean, also given as 0, 1 or a text such as "true" or "no". */
export const flag = (initial: boolean) => converted<boolean>("boolean", booleanOf, initial);

/** A text that may be left out, which then is null. */
export const optionalText = () => z.string().nullable().default(null);

/** A list of texts that may be left out, which then is null. */
export const optionalTexts = () => z.array(z.string()).nullable().default(null);
