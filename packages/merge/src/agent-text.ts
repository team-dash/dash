/** Text the MCP tools show for the engine field. */
export const ENGINE_FIELD_TEXT =
  "auto uses DuckDB above 10000 input rows. memory forces the in-memory engine. duckdb forces DuckDB. The output cap is 100000 rows. The result sets engineFallback when DuckDB did not load.";

/** Text the MCP tools show for key coercion. */
export const KEY_COERCION_TEXT =
  "strict compares one type family. string compares text, so 1 matches 1 and 1.0 does not match 1. number compares the numeric value, so 1.0 matches 1. A strict number key matches the text 10.50 to the number 10.5.";

/** Text the MCP tools show for the fan-out guard. */
export const GUARD_FIELD_TEXT =
  "maxRatio is the fan-out limit. The default is 1.5. A higher ratio blocks the save until the user agrees. A key with many rows on both sides also blocks the save.";

/** Text the MCP tools show for key normalization. */
export const KEY_NORMALIZE_TEXT =
  "trim removes space at the start and the end of each key. lower compares the key in lower case. Dash applies trim, then lower. Omit the field to keep the key text.";
