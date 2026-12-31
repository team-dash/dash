import { createHash } from "node:crypto";

/** The test server accepts this link one time. It has no use on a different server. */
export const OPERATOR_LINK_TOKEN = "browser-test-operator-link";
export const OPERATOR_LINK_HASH = createHash("sha256").update(OPERATOR_LINK_TOKEN).digest("hex");
