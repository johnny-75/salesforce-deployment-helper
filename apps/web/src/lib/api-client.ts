import type { z } from "zod";

/** Every error shown to users carries a cause and a next step. */
export class ApiError extends Error {
  readonly reason: string;
  readonly nextStep: string;
  readonly status: number | undefined;

  constructor(reason: string, nextStep: string, status?: number) {
    super(reason);
    this.name = "ApiError";
    this.reason = reason;
    this.nextStep = nextStep;
    this.status = status;
  }
}

export function toApiError(error: unknown): ApiError {
  if (error instanceof ApiError) return error;
  return new ApiError(
    "Something unexpected went wrong while loading this page.",
    "Try again. If it keeps happening, check the API logs.",
  );
}

/** The team's API explains every error as `{ error: { cause, fix } }`; use it when present. */
async function explainedError(response: Response): Promise<ApiError | null> {
  try {
    const body = (await response.clone().json()) as { error?: { cause?: unknown; fix?: unknown } };
    const { cause, fix } = body.error ?? {};
    if (typeof cause === "string" && typeof fix === "string") {
      return new ApiError(cause, fix, response.status);
    }
  } catch {
    // Not JSON (a proxy page): fall back to the generic messages below.
  }
  return null;
}

/** GET a JSON resource from the team's API and check its shape. Browser only: call from useQuery, never from a loader. */
export async function apiGet<T>(
  path: string,
  schema: z.ZodType<T>,
  signal?: AbortSignal,
): Promise<T> {
  let response: Response;
  try {
    response = await fetch(path, {
      headers: { accept: "application/json" },
      ...(signal ? { signal } : {}),
    });
  } catch (error) {
    if (signal?.aborted) throw error;
    throw new ApiError(
      `The API at ${path} could not be reached.`,
      "Check your connection and that the API service is running, then try again.",
    );
  }

  if (!response.ok) {
    const explained = await explainedError(response);
    if (explained) throw explained;
  }
  if (response.status === 401 || response.status === 403) {
    throw new ApiError(
      "You are not allowed to see this.",
      "Sign in again, or ask an admin for access to this project.",
      response.status,
    );
  }
  // The web app itself answers 404 or 406 for /api paths the API service does not serve.
  if (response.status === 404 || response.status === 406) {
    throw new ApiError(
      `Nothing answered at ${path}.`,
      "Check that the API service is deployed behind /api and that this item still exists.",
      response.status,
    );
  }
  // A proxy (Vite in dev, nginx in production) answers 502-504 when the API service behind /api is down.
  if (response.status >= 502 && response.status <= 504) {
    throw new ApiError(
      `The API behind ${path} is not responding (${response.status}).`,
      "Check that the API service is running and that /api is routed to it, then try again.",
      response.status,
    );
  }
  if (!response.ok) {
    throw new ApiError(
      `The API returned an error (${response.status}) for ${path}.`,
      "Try again in a moment. If it keeps failing, check the API logs.",
      response.status,
    );
  }

  let body: unknown;
  try {
    body = await response.json();
  } catch {
    throw new ApiError(
      `${path} did not return JSON.`,
      "Check that /api is routed to the API service and not to the web app.",
      response.status,
    );
  }

  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const where = issue
      ? `${issue.path.join(".") || "response"}: ${issue.message}`
      : "unknown field";
    throw new ApiError(
      `${path} returned data in an unexpected shape (${where}).`,
      "Compare the API response with docs/web-api-contract.md and update whichever is out of date.",
      response.status,
    );
  }
  return parsed.data;
}
