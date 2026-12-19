import path from 'node:path';
import {
  ComponentSet,
  DestructiveChangesType,
  MetadataResolver,
  RegistryAccess,
  SourceComponent,
  VirtualTreeContainer,
} from '@salesforce/source-deploy-retrieve';
import ignoreModule, { type Ignore } from 'ignore';
import {
  type ComponentChange,
  type ManifestComponent,
  type ManifestProblem,
  MAX_UNRESOLVED_FILES,
  type UnresolvedFile,
} from '@sfdh/types';

/**
 * Works out which metadata components a release changes, from the files of two commits: the base
 * (the last deployed commit, or one the user picked) and the release branch head. Pure: the worker
 * reads both trees from Git and passes them in; nothing here touches the network or the disk.
 *
 * Files are compared by blob SHA. Changed and added files are resolved to components with
 * @salesforce/source-deploy-retrieve against the head tree; deleted files against the base tree,
 * and a component whose files are all gone from the head is a destructive change.
 */

/** A file in a commit: its repository path (posix) and Git blob SHA. */
export interface RepoFile {
  path: string;
  sha: string;
}

export interface ReleaseManifestInput {
  base: readonly RepoFile[];
  head: readonly RepoFile[];
  /** `sfdx-project.json` at the head commit, as text; null when the file is missing. */
  sfdxProject: string | null;
  /** `.forceignore` at the head commit, as text; null when there is none. */
  forceIgnore: string | null;
}

export interface ReleaseManifest {
  /** Sorted by type, then full name. */
  components: ManifestComponent[];
  /** Up to {@link MAX_UNRESOLVED_FILES} changed files that are not components the app can name. */
  unresolved: UnresolvedFile[];
  unresolvedCount: number;
  /** Package directories from `sfdx-project.json`, as written there (normalised). */
  packageDirectories: string[];
  /** `sourceApiVersion` from `sfdx-project.json`, if set. */
  sourceApiVersion: string | null;
}

/** A manifest problem the user can act on: missing or broken `sfdx-project.json`. */
export class ManifestError extends Error {
  constructor(readonly problem: ManifestProblem) {
    super(problem.cause);
    this.name = 'ManifestError';
  }
}

/** Where the virtual trees live. Never read from disk: VirtualTreeContainer serves every read. */
const ROOT = path.resolve('/__sfdh_release__');

/** SDR's own default ignores (see its ForceIgnore), applied whether or not the repo has a file. */
const DEFAULT_IGNORE = [
  '**/*.dup',
  '**/.*',
  '**/package2-descriptor.json',
  '**/package2-manifest.json',
];

const toFs = (repoPath: string): string => path.join(ROOT, ...repoPath.split('/'));

/** Trims `./`, leading and trailing slashes. Null for paths that leave the repository. */
function normalisePackageDirectory(value: string): string | null {
  const parts = value
    .replace(/\\/g, '/')
    .split('/')
    .filter((part) => part !== '' && part !== '.');
  if (parts.includes('..')) return null;
  return parts.join('/');
}

/** Reads `packageDirectories` and `sourceApiVersion`, or explains what is wrong with the file. */
export function readSfdxProject(text: string | null): {
  packageDirectories: string[];
  sourceApiVersion: string | null;
} {
  if (text === null) {
    throw new ManifestError({
      code: 'sfdx_project_missing',
      cause:
        'The release branch has no sfdx-project.json at the repository root, so the app cannot tell where the metadata is.',
      fix: 'Add sfdx-project.json with your packageDirectories to the repository root (sf project generate creates one), push it to the release branch and build again.',
    });
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new ManifestError({
      code: 'sfdx_project_invalid',
      cause: 'sfdx-project.json on the release branch is not valid JSON.',
      fix: 'Fix the file (sf project deploy start --dry-run shows the same problem locally), push it and build again.',
    });
  }
  const dirs = (parsed as { packageDirectories?: unknown } | null)?.packageDirectories;
  const packageDirectories = Array.isArray(dirs)
    ? dirs
        .map((dir) => (dir as { path?: unknown } | null)?.path)
        .filter((value): value is string => typeof value === 'string')
        .map(normalisePackageDirectory)
        .filter((value): value is string => value !== null)
    : [];
  if (packageDirectories.length === 0) {
    throw new ManifestError({
      code: 'sfdx_project_no_package_directories',
      cause:
        'sfdx-project.json on the release branch lists no packageDirectories, so there is no metadata to deploy.',
      fix: 'Add your source folder to packageDirectories, for example { "path": "force-app", "default": true }, push it and build again.',
    });
  }
  const version = (parsed as { sourceApiVersion?: unknown }).sourceApiVersion;
  return {
    packageDirectories: [...new Set(packageDirectories)],
    sourceApiVersion: typeof version === 'string' && /^\d+\.0$/.test(version) ? version : null,
  };
}

function inPackageDirectories(filePath: string, dirs: readonly string[]): boolean {
  return dirs.some((dir) => dir === '' || filePath === dir || filePath.startsWith(`${dir}/`));
}

function forceIgnoreOf(text: string | null): Ignore {
  // `ignore` matches parent directories too, so `force-app/main/default/staticresources/` hides
  // every file inside it, as the Salesforce CLI does.
  return ignoreModule
    .default()
    .add(DEFAULT_IGNORE)
    .add(text ?? '');
}

interface Entry {
  type: string;
  fullName: string;
  change: ComponentChange;
  paths: Set<string>;
  /** The parent's key for child types (CustomField → CustomObject), to fold deleted children. */
  parentKey: string | null;
}

const keyOf = (type: string, fullName: string): string => `${type}:${fullName}`;

/** True when any file of the component is in the tree (its -meta.xml, file or bundle folder). */
function existsIn(tree: VirtualTreeContainer, component: SourceComponent): boolean {
  if (component.xml && tree.exists(component.xml)) return true;
  return Boolean(component.content && tree.exists(component.content));
}

export function buildReleaseManifest(input: ReleaseManifestInput): ReleaseManifest {
  const { packageDirectories, sourceApiVersion } = readSfdxProject(input.sfdxProject);
  const ignored = forceIgnoreOf(input.forceIgnore);
  const relevant = (file: RepoFile) =>
    inPackageDirectories(file.path, packageDirectories) && !ignored.ignores(file.path);

  const base = new Map(input.base.filter(relevant).map((file) => [file.path, file.sha]));
  const head = new Map(input.head.filter(relevant).map((file) => [file.path, file.sha]));
  const changedPaths = [...head].filter(([file, sha]) => base.get(file) !== sha).map(([f]) => f);
  const deletedPaths = [...base.keys()].filter((file) => !head.has(file));

  const registry = new RegistryAccess();
  const headTree = VirtualTreeContainer.fromFilePaths([...head.keys()].map(toFs));
  const baseTree = VirtualTreeContainer.fromFilePaths([...base.keys()].map(toFs));
  const headResolver = new MetadataResolver(registry, headTree);
  const baseResolver = new MetadataResolver(registry, baseTree);

  const entries = new Map<string, Entry>();
  const unresolved: UnresolvedFile[] = [];
  let unresolvedCount = 0;

  const resolve = (resolver: MetadataResolver, file: string): SourceComponent[] | null => {
    try {
      return resolver.getComponentsFromPath(toFs(file));
    } catch {
      unresolvedCount += 1;
      if (unresolved.length < MAX_UNRESOLVED_FILES) {
        unresolved.push({
          path: file,
          reason:
            'The app could not tell which metadata type this file belongs to, so it is not in the release.',
        });
      }
      return null;
    }
  };

  const note = (component: SourceComponent, file: string, change: ComponentChange) => {
    const key = keyOf(component.type.name, component.fullName);
    const entry = entries.get(key);
    if (entry) {
      entry.paths.add(file);
      // A file deleted from a component that still exists is a change to that component, and so
      // is a component that moved folders (added at the new path, deleted at the old one).
      if (entry.change === 'added' && change === 'deleted') entry.change = 'changed';
      return;
    }
    entries.set(key, {
      type: component.type.name,
      fullName: component.fullName,
      change,
      paths: new Set([file]),
      parentKey: component.parent
        ? keyOf(component.parent.type.name, component.parent.fullName)
        : null,
    });
  };

  for (const file of changedPaths) {
    for (const component of resolve(headResolver, file) ?? []) {
      note(component, file, existsIn(baseTree, component) ? 'changed' : 'added');
    }
  }
  for (const file of deletedPaths) {
    for (const component of resolve(baseResolver, file) ?? []) {
      note(component, file, existsIn(headTree, component) ? 'changed' : 'deleted');
    }
  }

  // Deleting an object deletes its fields: list the object, not each child as well.
  for (const [key, entry] of entries) {
    if (entry.change !== 'deleted' || !entry.parentKey) continue;
    const parent = entries.get(entry.parentKey);
    if (parent?.change !== 'deleted') continue;
    for (const file of entry.paths) parent.paths.add(file);
    entries.delete(key);
  }

  const components = [...entries.values()]
    .map((entry) => ({
      type: entry.type,
      fullName: entry.fullName,
      change: entry.change,
      paths: [...entry.paths].sort(),
    }))
    .sort((a, b) =>
      a.type === b.type ? a.fullName.localeCompare(b.fullName) : a.type.localeCompare(b.type),
    );
  return { components, unresolved, unresolvedCount, packageDirectories, sourceApiVersion };
}

/**
 * The deploy manifest and destructive changes list for a set of components: `package.xml` lists
 * everything added or changed, `destructiveChangesPost.xml` everything deleted (null when nothing
 * is). Deletions run after the deploy, so code that referenced a deleted component is gone first.
 */
export async function manifestXml(
  components: readonly Pick<ManifestComponent, 'type' | 'fullName' | 'change'>[],
  apiVersion: string,
): Promise<{ packageXml: string; destructiveChangesXml: string | null }> {
  const registry = new RegistryAccess();
  const deploy = new ComponentSet([], registry);
  const destructive = new ComponentSet([], registry);
  deploy.apiVersion = apiVersion;
  destructive.apiVersion = apiVersion;
  for (const component of components) {
    if (component.change === 'deleted') {
      const type = registry.getTypeByName(component.type);
      destructive.add(
        new SourceComponent({ type, name: component.fullName }, undefined, undefined),
        DestructiveChangesType.POST,
      );
    } else {
      deploy.add({ type: component.type, fullName: component.fullName });
    }
  }
  const hasDeletions = destructive.size > 0;
  return {
    packageXml: await deploy.getPackageXml(),
    destructiveChangesXml: hasDeletions
      ? await destructive.getPackageXml(4, DestructiveChangesType.POST)
      : null,
  };
}
