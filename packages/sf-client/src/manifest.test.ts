import { describe, expect, it } from 'vitest';
import {
  buildReleaseManifest,
  ManifestError,
  manifestXml,
  type ReleaseManifestInput,
  readSfdxProject,
  type RepoFile,
} from './manifest.js';

const SFDX = JSON.stringify({
  packageDirectories: [{ path: 'force-app', default: true }],
  sourceApiVersion: '62.0',
});
const SRC = 'force-app/main/default';

/** A commit's files from `path → content`; the content stands in for the blob SHA. */
function tree(files: Record<string, string>): RepoFile[] {
  return Object.entries(files).map(([path, sha]) => ({ path, sha }));
}

function apexClass(name: string, version = '1'): Record<string, string> {
  return {
    [`${SRC}/classes/${name}.cls`]: `${name}-body-${version}`,
    [`${SRC}/classes/${name}.cls-meta.xml`]: `${name}-meta`,
  };
}

/** A copy of `files` without `paths`. */
function without(files: Record<string, string>, ...paths: string[]): Record<string, string> {
  return Object.fromEntries(Object.entries(files).filter(([path]) => !paths.includes(path)));
}

const BASE: Record<string, string> = {
  'sfdx-project.json': 'p1',
  'README.md': 'r1',
  ...apexClass('AccountService'),
  ...apexClass('ContactService'),
  ...apexClass('LeadService'),
  ...apexClass('Untouched'),
  [`${SRC}/objects/Account/Account.object-meta.xml`]: 'acct',
  [`${SRC}/objects/Account/fields/Region__c.field-meta.xml`]: 'region-1',
  [`${SRC}/objects/Account/fields/Tier__c.field-meta.xml`]: 'tier-1',
  [`${SRC}/lwc/accountCard/accountCard.js`]: 'js-1',
  [`${SRC}/lwc/accountCard/accountCard.html`]: 'html-1',
  [`${SRC}/lwc/accountCard/accountCard.js-meta.xml`]: 'lwc-meta',
};

function input(head: Record<string, string>, extra: Partial<ReleaseManifestInput> = {}) {
  return {
    base: tree(BASE),
    head: tree(head),
    sfdxProject: SFDX,
    forceIgnore: null,
    ...extra,
  } satisfies ReleaseManifestInput;
}

const summary = (manifest: ReturnType<typeof buildReleaseManifest>) =>
  manifest.components.map((c) => `${c.change} ${c.type}:${c.fullName}`);

describe('buildReleaseManifest', () => {
  it('lists exactly the 3 Apex classes and 1 field a branch changes', () => {
    const manifest = buildReleaseManifest(
      input({
        ...BASE,
        'README.md': 'r2',
        ...apexClass('AccountService', '2'),
        ...apexClass('ContactService', '2'),
        ...apexClass('LeadService', '2'),
        [`${SRC}/objects/Account/fields/Region__c.field-meta.xml`]: 'region-2',
      }),
    );
    expect(summary(manifest)).toEqual([
      'changed ApexClass:AccountService',
      'changed ApexClass:ContactService',
      'changed ApexClass:LeadService',
      'changed CustomField:Account.Region__c',
    ]);
    expect(manifest.components[0]?.paths).toEqual([`${SRC}/classes/AccountService.cls`]);
    expect(manifest.unresolved).toEqual([]);
    expect(manifest.sourceApiVersion).toBe('62.0');
  });

  it('lists a deleted component as a destructive change', async () => {
    const head = without(
      BASE,
      `${SRC}/classes/LeadService.cls`,
      `${SRC}/classes/LeadService.cls-meta.xml`,
    );
    const manifest = buildReleaseManifest(input({ ...head, ...apexClass('OrderService') }));
    expect(summary(manifest)).toEqual([
      'deleted ApexClass:LeadService',
      'added ApexClass:OrderService',
    ]);
    expect(manifest.components[0]?.paths).toEqual([
      `${SRC}/classes/LeadService.cls`,
      `${SRC}/classes/LeadService.cls-meta.xml`,
    ]);

    const xml = await manifestXml(manifest.components, '62.0');
    expect(xml.packageXml).toContain('<members>OrderService</members>');
    expect(xml.packageXml).not.toContain('LeadService');
    expect(xml.destructiveChangesXml).toContain('<members>LeadService</members>');
    expect(xml.destructiveChangesXml).toContain('<name>ApexClass</name>');
    expect(xml.destructiveChangesXml).not.toContain('OrderService');
  });

  it('has no destructive changes list when nothing is deleted', async () => {
    const manifest = buildReleaseManifest(input({ ...BASE, ...apexClass('Untouched', '2') }));
    const xml = await manifestXml(manifest.components, '62.0');
    expect(xml.destructiveChangesXml).toBeNull();
    expect(xml.packageXml).toContain('<version>62.0</version>');
  });

  it('treats a file removed from a bundle that still exists as a change', () => {
    const head = without(BASE, `${SRC}/lwc/accountCard/accountCard.html`);
    expect(summary(buildReleaseManifest(input(head)))).toEqual([
      'changed LightningComponentBundle:accountCard',
    ]);
  });

  it('lists a deleted object once, not each of its fields as well', () => {
    const head = Object.fromEntries(
      Object.entries(BASE).filter(([path]) => !path.includes('/objects/Account/')),
    );
    const manifest = buildReleaseManifest(input(head));
    expect(summary(manifest)).toEqual(['deleted CustomObject:Account']);
    expect(manifest.components[0]?.paths).toHaveLength(3);
  });

  it('keeps a deleted field of an object that stays', () => {
    const head = without(BASE, `${SRC}/objects/Account/fields/Tier__c.field-meta.xml`);
    expect(summary(buildReleaseManifest(input(head)))).toEqual([
      'deleted CustomField:Account.Tier__c',
    ]);
  });

  it('treats a class moved to another folder as changed, not added and deleted', () => {
    const head = without(
      BASE,
      `${SRC}/classes/Untouched.cls`,
      `${SRC}/classes/Untouched.cls-meta.xml`,
    );
    head[`${SRC}/classes/core/Untouched.cls`] = 'Untouched-body-1';
    head[`${SRC}/classes/core/Untouched.cls-meta.xml`] = 'Untouched-meta';
    expect(summary(buildReleaseManifest(input(head)))).toEqual(['changed ApexClass:Untouched']);
  });

  it('ignores files outside the package directories and files .forceignore hides', () => {
    const manifest = buildReleaseManifest(
      input(
        {
          ...BASE,
          'scripts/seed.apex': 'new',
          ...apexClass('Untouched', '2'),
          [`${SRC}/lwc/accountCard/accountCard.js`]: 'js-2',
          [`${SRC}/.eslintrc.json`]: 'new',
        },
        { forceIgnore: '# comments are fine\n**/lwc/**\n' },
      ),
    );
    expect(summary(manifest)).toEqual(['changed ApexClass:Untouched']);
  });

  it('reads every package directory', () => {
    const manifest = buildReleaseManifest(
      input(
        {
          ...BASE,
          'unpackaged/classes/Extra.cls': 'x',
          'unpackaged/classes/Extra.cls-meta.xml': 'm',
        },
        {
          sfdxProject: JSON.stringify({
            packageDirectories: [{ path: './force-app/' }, { path: 'unpackaged' }],
          }),
        },
      ),
    );
    expect(summary(manifest)).toEqual(['added ApexClass:Extra']);
    expect(manifest.packageDirectories).toEqual(['force-app', 'unpackaged']);
    expect(manifest.sourceApiVersion).toBeNull();
  });

  it('lists changed files it cannot name instead of failing', () => {
    const manifest = buildReleaseManifest(
      input({ ...BASE, [`${SRC}/mystery/thing.unknownsuffix`]: 'x' }),
    );
    expect(manifest.components).toEqual([]);
    expect(manifest.unresolvedCount).toBe(1);
    expect(manifest.unresolved[0]?.path).toBe(`${SRC}/mystery/thing.unknownsuffix`);
  });

  it('returns no components when the commits are the same', () => {
    expect(buildReleaseManifest(input(BASE)).components).toEqual([]);
  });
});

describe('readSfdxProject', () => {
  const code = (text: string | null) => {
    try {
      readSfdxProject(text);
      return null;
    } catch (err) {
      expect(err).toBeInstanceOf(ManifestError);
      const problem = (err as ManifestError).problem;
      expect(problem.cause).not.toBe('');
      expect(problem.fix).not.toBe('');
      return problem.code;
    }
  };

  it('explains a missing, broken or empty sfdx-project.json', () => {
    expect(code(null)).toBe('sfdx_project_missing');
    expect(code('{ not json')).toBe('sfdx_project_invalid');
    expect(code('{"packageDirectories": []}')).toBe('sfdx_project_no_package_directories');
    expect(code('{"packageDirectories": [{"path": "../outside"}]}')).toBe(
      'sfdx_project_no_package_directories',
    );
    expect(code(SFDX)).toBeNull();
  });
});
