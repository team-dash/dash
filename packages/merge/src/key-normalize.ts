import type { KeyNormalize } from "@dash/core";
import { z } from "zod";
import { KEY_NORMALIZE_TEXT } from "./agent-text.ts";

/** JSON shape for `keyNormalize`. The MCP spec schema uses this object. */
export const keyNormalizeSchema = z
  .strictObject({
    trim: z.boolean().optional(),
    lower: z.boolean().optional(),
  })
  .describe(KEY_NORMALIZE_TEXT);

/** Keep only the flags that change the key. Omit the field when both are off. */
export function storedKeyNormalize(
  value: { trim?: boolean; lower?: boolean } | undefined,
): KeyNormalize | undefined {
  if (!value?.trim && !value?.lower) return undefined;
  return {
    ...(value.trim ? { trim: true } : {}),
    ...(value.lower ? { lower: true } : {}),
  };
}
