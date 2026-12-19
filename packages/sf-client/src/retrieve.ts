import { ComponentSet, RegistryAccess } from '@salesforce/source-deploy-retrieve';
import { RETRIEVE_BATCH_LIMIT } from '@sfdh/types';
import { describeSalesforceError, SalesforceError, type SalesforceProblem } from './errors.js';

/**
 * Retrieving the production versions of components: Metadata API `retrieve` in batches of at most
 * 10,000 components, `checkRetrieveStatus` until each is done, and `listMetadata` for who last
 * changed each component and when. Nothing is changed in the org.
 */

/** A component to retrieve, as the release manifest names it. */
export interface RetrieveMember {
  /** Metadata API type as source-deploy-retrieve names it, e.g. `ApexClass`, `ReportFolder`. */
  type: string;
  fullName: string;
}

/** Who last changed a component in the org, and when. */
export interface LastModified {
  /** 18-character Salesforce user ID (005…). */
  byId: string | null;
  byName: string | null;
  at: Date | null;
}

/** The parts of a `FileProperties` record this module reads. */
export interface FilePropertiesLike {
  type?: string | null;
  fullName?: string | null;
  lastModifiedById?: string | null;
  lastModifiedByName?: string | null;
  lastModifiedDate?: string | null;
}

/** The parts of a `RetrieveResult` this module reads. */
export interface RetrieveStatus {
  done: boolean | string;
  status?: string | null;
  success?: boolean | string | null;
  errorMessage?: string | null;
  errorStatusCode?: string | null;
  zipFile?: string | null;
  fileProperties?: FilePropertiesLike[] | FilePropertiesLike | null;
  messages?:
    { fileName?: string; problem?: string }[] | { fileName?: string; problem?: string } | null;
}

/** The Metadata API calls a retrieval needs; a jsforce `connection.metadata` fits. */
export interface MetadataClient {
  retrieve(request: RetrieveRequest): PromiseLike<{ id: string }>;
  checkRetrieveStatus(id: string): PromiseLike<RetrieveStatus>;
  list(
    queries: { type: string; folder?: string }[],
    asOfVersion?: string,
  ): PromiseLike<FilePropertiesLike[] | FilePropertiesLike | null | undefined>;
}

export interface RetrieveRequest {
  apiVersion: number;
  singlePackage: true;
  unpackaged: { types: { name: string; members: string[] }[]; version: string };
}

/** Splits members into batches the Metadata API accepts, keeping their order. */
export function retrieveBatches<T>(members: readonly T[], limit = RETRIEVE_BATCH_LIMIT): T[][] {
  if (!Number.isInteger(limit) || limit < 1) throw new Error('The batch limit must be 1 or more.');
  const batches: T[][] = [];
  for (let i = 0; i < members.length; i += limit) batches.push(members.slice(i, i + limit));
  return batches;
}

/** How many batches `count` members make. */
export function batchCount(count: number, limit = RETRIEVE_BATCH_LIMIT): number {
  return Math.ceil(count / limit);
}

/**
 * The `retrieve` request for one batch. source-deploy-retrieve turns the manifest's type names
 * into package.xml names (a `ReportFolder` is listed under `Report`, as `sf` does).
 */
export async function retrieveRequest(
  members: readonly RetrieveMember[],
  apiVersion: string,
): Promise<RetrieveRequest> {
  const set = new ComponentSet([], new RegistryAccess());
  set.apiVersion = apiVersion;
  for (const member of members) set.add({ type: member.type, fullName: member.fullName });
  const manifest = await set.getObject();
  const types = manifest.Package.types.map((t) => ({
    name: t.name,
    // Folders are members in their own right: `Sales`, not `Sales/`.
    members: t.members.map((m) => m.replace(/\/$/, '')),
  }));
  return {
    apiVersion: Number.parseFloat(apiVersion),
    singlePackage: true,
    unpackaged: { types, version: apiVersion },
  };
}

/** Starts a retrieve and returns Salesforce's async ID, to be stored before anything else. */
export async function startRetrieve(
  client: MetadataClient,
  request: RetrieveRequest,
): Promise<string> {
  const result = await client.retrieve(request);
  if (!result?.id) {
    throw new SalesforceError({
      code: 'retrieve_not_started',
      cause: 'Salesforce did not return an ID for the retrieve, so it cannot be followed.',
      fix: 'Choose Retrieve again. If it keeps happening, check status.salesforce.com.',
      retryable: true,
    });
  }
  return result.id;
}

export interface PollOptions {
  /** First wait between status checks. */
  intervalMs?: number;
  /** Longest wait between checks: waits grow by half each time up to this. */
  maxIntervalMs?: number;
  /** Gives up after this long (per batch). */
  timeoutMs?: number;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}

export interface RetrievedBatch {
  /** The retrieved package (package.xml plus the components), as Salesforce zipped it. */
  zip: Buffer;
  /** Components Salesforce put in the package, from the result's file properties. */
  fileProperties: FilePropertiesLike[];
  /** Salesforce's notes, such as components it could not find. */
  messages: { fileName: string; problem: string }[];
}

const sleepFor = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** True for `true` and `"true"`: the SOAP API answers booleans as strings in some versions. */
const truthy = (value: unknown) => value === true || value === 'true';

function list<T>(value: T[] | T | null | undefined): T[] {
  if (value === null || value === undefined) return [];
  return Array.isArray(value) ? value : [value];
}

/** Salesforce no longer knows the async ID: retrieve results expire. */
const EXPIRED = /INVALID_ID|INVALID_LOCATOR|INVALID_CROSS_REFERENCE_KEY/;

/**
 * Polls `checkRetrieveStatus` with growing waits until the retrieve is done. Throws a
 * `SalesforceError` when it failed, expired or took too long.
 */
export async function pollRetrieve(
  client: MetadataClient,
  id: string,
  options: PollOptions = {},
): Promise<RetrievedBatch> {
  const sleep = options.sleep ?? sleepFor;
  const now = options.now ?? Date.now;
  const maxInterval = options.maxIntervalMs ?? 5_000;
  const deadline = now() + (options.timeoutMs ?? 30 * 60_000);
  let interval = options.intervalMs ?? 1_000;
  for (;;) {
    let status: RetrieveStatus;
    try {
      status = await client.checkRetrieveStatus(id);
    } catch (err) {
      const code = errorCode(err);
      if (EXPIRED.test(code) || EXPIRED.test((err as Error)?.message ?? '')) {
        throw new SalesforceError(expired(id));
      }
      throw err;
    }
    if (truthy(status.done)) return finished(id, status);
    if (now() + interval > deadline) {
      throw new SalesforceError({
        code: 'retrieve_timeout',
        cause: `Salesforce was still packaging the components (retrieve ${id}) after 30 minutes.`,
        fix: 'Choose Retrieve again later, when the org is less busy. Setup → Deployment Status shows retrieves in progress.',
        retryable: false,
      });
    }
    await sleep(interval);
    interval = Math.min(maxInterval, Math.round(interval * 1.5));
  }
}

function finished(id: string, status: RetrieveStatus): RetrievedBatch {
  const failed = status.status === 'Failed' || !truthy(status.success ?? true);
  if (failed || !status.zipFile) {
    const code = status.errorStatusCode ?? '';
    if (EXPIRED.test(code)) throw new SalesforceError(expired(id));
    throw new SalesforceError(retrieveFailed(code, status.errorMessage ?? null));
  }
  return {
    zip: Buffer.from(status.zipFile, 'base64'),
    fileProperties: list(status.fileProperties),
    messages: list(status.messages).map((m) => ({
      fileName: m.fileName ?? '',
      problem: m.problem ?? '',
    })),
  };
}

function expired(id: string): SalesforceProblem {
  return {
    code: 'retrieve_expired',
    cause: `Salesforce no longer has the result of retrieve ${id}: results are kept for a limited time, and this one ran out before the app could read it.`,
    fix: 'Choose Retrieve again to start a new retrieve.',
    retryable: false,
  };
}

function retrieveFailed(code: string, message: string | null): SalesforceProblem {
  if (code === 'LIMIT_EXCEEDED' || /limit|too large|exceeded/i.test(message ?? '')) {
    return {
      code: 'retrieve_too_large',
      cause: `Salesforce refused the retrieve because it is too big${message ? `: ${message}` : ''}. A retrieve can hold at most 10,000 files and about 39 MB zipped (600 MB unzipped).`,
      fix: 'Split the release into smaller releases, or move large static resources and documents out of it, then build and retrieve again.',
      retryable: false,
    };
  }
  return {
    code: 'retrieve_failed',
    cause: `Salesforce could not retrieve the components${code ? ` (${code})` : ''}${message ? `: ${message}` : '.'}`,
    fix: 'Choose Retrieve again. If it keeps failing, check that the connected user has Modify Metadata (or Modify All Data) and that every component name in the release is valid.',
    retryable: false,
  };
}

function errorCode(err: unknown): string {
  const e = err as { errorCode?: unknown; name?: unknown } | null;
  if (typeof e?.errorCode === 'string') return e.errorCode;
  return typeof e?.name === 'string' ? e.name : '';
}

/** Lookup key for a component: Salesforce names are case-insensitive, and some are URL-encoded. */
export function componentKey(type: string, fullName: string): string {
  let name = fullName;
  try {
    name = decodeURIComponent(fullName);
  } catch {
    // Not encoded; compare as is.
  }
  return `${type.toLowerCase()}:${name.toLowerCase()}`;
}

function lastModifiedOf(props: FilePropertiesLike): LastModified {
  const at = props.lastModifiedDate ? new Date(props.lastModifiedDate) : null;
  return {
    byId: props.lastModifiedById || null,
    byName: props.lastModifiedByName || null,
    // Components Salesforce never stamped come back as 1970-01-01.
    at: at && !Number.isNaN(at.getTime()) && at.getTime() > 0 ? at : null,
  };
}

export interface ProdComponentInfo {
  /** Null when the app could not tell (listMetadata does not support the type, and the retrieve did not return it). */
  inProd: boolean | null;
  lastModified: LastModified | null;
}

export interface ListOptions {
  /** listMetadata calls run at the same time. */
  concurrency?: number;
}

/**
 * Who last changed each member in the org, and when, with one `listMetadata` call per type (per
 * folder for folder types such as reports). Members missing from a type's list are not in the
 * org. A type `listMetadata` refuses (some types are not supported) leaves its members unknown.
 */
export async function listLastModified(
  client: MetadataClient,
  members: readonly RetrieveMember[],
  apiVersion: string,
  options: ListOptions = {},
): Promise<{ found: Map<string, LastModified>; listedTypes: Set<string> }> {
  const registry = new RegistryAccess();
  const queries = new Map<string, { type: string; folder?: string }>();
  for (const member of members) {
    const query = listQuery(registry, member);
    queries.set(queryKey(query), query);
  }

  const found = new Map<string, LastModified>();
  const listedTypes = new Set<string>();
  const pending = [...queries.entries()];
  const worker = async () => {
    for (let next = pending.shift(); next; next = pending.shift()) {
      const [key, query] = next;
      let results: FilePropertiesLike[];
      try {
        results = list(await client.list([query], apiVersion));
      } catch (err) {
        if (describeSalesforceError(err).retryable) throw err;
        // Not supported for this type: its members stay unknown.
        continue;
      }
      listedTypes.add(key);
      for (const props of results) {
        if (!props.fullName) continue;
        found.set(componentKey(query.type, props.fullName), lastModifiedOf(props));
      }
    }
  };
  const concurrency = Math.max(1, options.concurrency ?? 5);
  await Promise.all(Array.from({ length: Math.min(concurrency, pending.length) }, worker));
  return { found, listedTypes };
}

/** Joins what `listMetadata` and the retrieve itself say about each member. */
export function prodComponentInfo(
  members: readonly RetrieveMember[],
  listed: { found: Map<string, LastModified>; listedTypes: Set<string> },
  retrieved: readonly FilePropertiesLike[],
): Map<string, ProdComponentInfo> {
  const registry = new RegistryAccess();
  const inPackage = new Map<string, LastModified>();
  for (const props of retrieved) {
    if (props.type && props.fullName) {
      inPackage.set(componentKey(props.type, props.fullName), lastModifiedOf(props));
    }
  }
  const info = new Map<string, ProdComponentInfo>();
  for (const member of members) {
    const key = componentKey(member.type, member.fullName);
    const fromList = listed.found.get(key);
    const fromPackage = inPackage.get(key);
    if (fromList || fromPackage) {
      // listMetadata's dates are the reliable ones; a retrieve stamps some types with "now".
      info.set(key, { inProd: true, lastModified: fromList ?? fromPackage ?? null });
    } else if (listed.listedTypes.has(queryKey(listQuery(registry, member)))) {
      info.set(key, { inProd: false, lastModified: null });
    } else {
      info.set(key, { inProd: null, lastModified: null });
    }
  }
  return info;
}

/** The listMetadata query that lists a member: per folder for reports, dashboards and the like. */
function listQuery(
  registry: RegistryAccess,
  member: RetrieveMember,
): { type: string; folder?: string } {
  const [folder] = member.fullName.split('/');
  return inFolder(registry, member.type) && folder && member.fullName.includes('/')
    ? { type: member.type, folder }
    : { type: member.type };
}

function queryKey(query: { type: string; folder?: string }): string {
  return query.folder ? `${query.type}/${query.folder}` : query.type;
}

function inFolder(registry: RegistryAccess, typeName: string): boolean {
  try {
    const type = registry.getTypeByName(typeName);
    return Boolean(type.folderType ?? type.inFolder);
  } catch {
    return false;
  }
}
