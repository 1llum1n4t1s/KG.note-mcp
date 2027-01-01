import { readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";

const NOTE_RESPONSES = join(import.meta.dir, "../fixtures/note_responses");

const recordedSchema = z.looseObject({ data: z.record(z.string(), z.unknown()) });

/** A recorded body of note.com, whose `data` a test may change: every load returns a new one. */
export type NoteResponse = z.infer<typeof recordedSchema>;

/** Returns the body recorded in tests/fixtures/note_responses/<name>, which has an object in `data`. */
export function loadNoteResponse(name: string): NoteResponse {
  return recordedSchema.parse(loadNoteBody(name));
}

/** Returns the body recorded in tests/fixtures/note_responses/<name>, whatever its shape. */
export function loadNoteBody(name: string): unknown {
  return JSON.parse(readFileSync(join(NOTE_RESPONSES, name), "utf8"));
}

/** Returns a copy of a body with the item at the path replaced, or removed if no value is given. */
export function changed(body: unknown, path: readonly (string | number)[], ...value: [] | [unknown]): unknown {
  const copy: unknown = structuredClone(body);
  let target = copy;
  for (const part of path.slice(0, -1)) target = itemOf(target, part);
  const last = path.at(-1);
  if (typeof target !== "object" || target === null || last === undefined) throw new Error(`No item at ${path}`);
  if (value.length === 0) Reflect.deleteProperty(target, last);
  else Reflect.set(target, last, value[0]);
  return copy;
}

/** Returns an item of a JSON object or array. */
export function itemOf(body: unknown, ...path: readonly (string | number)[]): unknown {
  let item = body;
  for (const part of path) {
    if (typeof item !== "object" || item === null || !(part in item)) throw new Error(`No item at ${path}`);
    item = Reflect.get(item, part);
  }
  return item;
}
