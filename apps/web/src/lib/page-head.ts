const APP_NAME = "Salesforce Prod Deployment Helper";
const OPERATOR_CONSOLE = "Operator console";

type Meta = { title: string } | { name: string; content: string };

/**
 * The `head` of a route: "<title> · Salesforce Prod Deployment Helper", or "· Operator console"
 * for the operator console. Use it on every route: `head: pageHead("Projects")`.
 */
export function pageHead(
  title: string,
  options: {
    description?: string;
    /** For pages whose URL carries a secret token: don't leak it to other sites through Referer. */
    noReferrer?: boolean;
    /** The operator console: a different suffix and never indexed. */
    operator?: boolean;
    noIndex?: boolean;
  } = {},
) {
  const meta: Meta[] = [{ title: `${title} · ${options.operator ? OPERATOR_CONSOLE : APP_NAME}` }];
  if (options.description) meta.push({ name: "description", content: options.description });
  if (options.noReferrer) meta.push({ name: "referrer", content: "no-referrer" });
  if (options.operator || options.noIndex) meta.push({ name: "robots", content: "noindex" });
  return () => ({ meta });
}
