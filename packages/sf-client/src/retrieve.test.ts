import { describe, expect, it } from 'vitest';
import { SalesforceError } from './errors.js';
import {
  componentKey,
  listLastModified,
  type MetadataClient,
  pollRetrieve,
  prodComponentInfo,
  type RetrieveStatus,
  retrieveBatches,
  retrieveRequest,
  startRetrieve,
} from './retrieve.js';

const noSleep = async () => {};

function client(overrides: Partial<MetadataClient>): MetadataClient {
  return {
    retrieve: async () => ({ id: '09S000000000001' }),
    checkRetrieveStatus: async () => ({ done: true, success: true, zipFile: '' }),
    list: async () => [],
    ...overrides,
  };
}

describe('retrieveBatches', () => {
  it('keeps a manifest under the limit in one batch', () => {
    expect(retrieveBatches(Array.from({ length: 500 }, (_, i) => i))).toHaveLength(1);
  });

  it('splits above 10,000 components, in order', () => {
    const members = Array.from({ length: 25_001 }, (_, i) => i);
    const batches = retrieveBatches(members);
    expect(batches.map((b) => b.length)).toEqual([10_000, 10_000, 5_001]);
    expect(batches.flat()).toEqual(members);
  });

  it('returns no batches for no members', () => {
    expect(retrieveBatches([])).toEqual([]);
  });
});

describe('retrieveRequest', () => {
  it('builds an unpackaged single-package request grouped by package.xml type', async () => {
    const request = await retrieveRequest(
      [
        { type: 'ApexClass', fullName: 'AccountService' },
        { type: 'ApexClass', fullName: 'LeadService' },
        { type: 'CustomField', fullName: 'Account.Region__c' },
      ],
      '62.0',
    );
    expect(request).toEqual({
      apiVersion: 62,
      singlePackage: true,
      unpackaged: {
        version: '62.0',
        types: [
          { name: 'ApexClass', members: ['AccountService', 'LeadService'] },
          { name: 'CustomField', members: ['Account.Region__c'] },
        ],
      },
    });
  });

  it('lists report folders under Report, as package.xml does', async () => {
    const request = await retrieveRequest(
      [
        { type: 'ReportFolder', fullName: 'Sales' },
        { type: 'Report', fullName: 'Sales/Pipeline' },
      ],
      '62.0',
    );
    expect(request.unpackaged.types).toEqual([
      { name: 'Report', members: ['Sales', 'Sales/Pipeline'] },
    ]);
  });
});

describe('startRetrieve', () => {
  it('returns the async ID', async () => {
    const request = await retrieveRequest([{ type: 'ApexClass', fullName: 'A' }], '62.0');
    expect(await startRetrieve(client({}), request)).toBe('09S000000000001');
  });

  it('explains a retrieve that came back without an ID', async () => {
    const request = await retrieveRequest([{ type: 'ApexClass', fullName: 'A' }], '62.0');
    await expect(
      startRetrieve(client({ retrieve: async () => ({ id: '' }) }), request),
    ).rejects.toMatchObject({ problem: { code: 'retrieve_not_started', retryable: true } });
  });
});

describe('pollRetrieve', () => {
  const zip = Buffer.from('PK zip bytes');

  it('polls with growing waits until done and returns the zip', async () => {
    const answers: RetrieveStatus[] = [
      { done: false, status: 'Pending' },
      { done: 'false', status: 'InProgress' },
      {
        done: 'true',
        status: 'Succeeded',
        success: 'true',
        zipFile: zip.toString('base64'),
        fileProperties: { type: 'ApexClass', fullName: 'A' },
        messages: {
          fileName: 'unpackaged/package.xml',
          problem: 'Entity of type ApexClass named B cannot be found',
        },
      },
    ];
    const waits: number[] = [];
    const ids: string[] = [];
    const result = await pollRetrieve(
      client({
        checkRetrieveStatus: async (id) => {
          ids.push(id);
          return answers.shift() as RetrieveStatus;
        },
      }),
      '09S1',
      { sleep: async (ms) => void waits.push(ms), intervalMs: 1_000, maxIntervalMs: 1_200 },
    );
    expect(ids).toEqual(['09S1', '09S1', '09S1']);
    expect(waits).toEqual([1_000, 1_200]);
    expect(result.zip.equals(zip)).toBe(true);
    expect(result.fileProperties).toEqual([{ type: 'ApexClass', fullName: 'A' }]);
    expect(result.messages[0]?.problem).toContain('cannot be found');
  });

  it('explains a failed retrieve with Salesforce’s code', async () => {
    const promise = pollRetrieve(
      client({
        checkRetrieveStatus: async () => ({
          done: true,
          status: 'Failed',
          success: false,
          errorStatusCode: 'UNKNOWN_EXCEPTION',
          errorMessage: 'An unexpected error occurred',
        }),
      }),
      '09S1',
      { sleep: noSleep },
    );
    await expect(promise).rejects.toBeInstanceOf(SalesforceError);
    await expect(promise).rejects.toMatchObject({
      problem: { code: 'retrieve_failed', retryable: false },
    });
  });

  it('tells a retrieve that is too big', async () => {
    await expect(
      pollRetrieve(
        client({
          checkRetrieveStatus: async () => ({
            done: true,
            status: 'Failed',
            success: false,
            errorStatusCode: 'LIMIT_EXCEEDED',
            errorMessage: 'Too many files',
          }),
        }),
        '09S1',
        { sleep: noSleep },
      ),
    ).rejects.toMatchObject({ problem: { code: 'retrieve_too_large' } });
  });

  it('tells when Salesforce no longer knows the retrieve ID', async () => {
    await expect(
      pollRetrieve(
        client({
          checkRetrieveStatus: async () => {
            throw Object.assign(new Error('invalid id'), { errorCode: 'INVALID_ID_FIELD' });
          },
        }),
        '09S1',
        { sleep: noSleep },
      ),
    ).rejects.toMatchObject({ problem: { code: 'retrieve_expired' } });
  });

  it('passes network errors on, so the job can retry and resume polling', async () => {
    await expect(
      pollRetrieve(
        client({
          checkRetrieveStatus: async () => {
            throw new Error('socket hang up');
          },
        }),
        '09S1',
        { sleep: noSleep },
      ),
    ).rejects.not.toBeInstanceOf(SalesforceError);
  });

  it('gives up after the timeout', async () => {
    let clock = 0;
    await expect(
      pollRetrieve(client({ checkRetrieveStatus: async () => ({ done: false }) }), '09S1', {
        sleep: async (ms) => {
          clock += ms;
        },
        now: () => clock,
        timeoutMs: 10_000,
      }),
    ).rejects.toMatchObject({ problem: { code: 'retrieve_timeout' } });
  });
});

describe('listLastModified and prodComponentInfo', () => {
  const members = [
    { type: 'ApexClass', fullName: 'AccountService' },
    { type: 'ApexClass', fullName: 'NewService' },
    { type: 'CustomField', fullName: 'Account.Region__c' },
    { type: 'Report', fullName: 'Sales/Pipeline' },
    { type: 'CustomLabels', fullName: 'CustomLabels' },
  ];

  it('lists once per type (per folder for reports) and joins the results', async () => {
    const queries: unknown[] = [];
    const metadata = client({
      list: async (q) => {
        queries.push(...q);
        const [query] = q;
        if (query?.type === 'ApexClass') {
          return [
            {
              type: 'ApexClass',
              fullName: 'accountservice',
              lastModifiedById: '005000000000001AAA',
              lastModifiedByName: 'Pat Admin',
              lastModifiedDate: '2026-12-01T10:00:00.000Z',
            },
          ];
        }
        if (query?.type === 'CustomField') {
          return {
            type: 'CustomField',
            fullName: 'Account.Region__c',
            lastModifiedDate: '1970-01-01T00:00:00.000Z',
          };
        }
        if (query?.type === 'Report') return [];
        throw Object.assign(new Error('not supported'), { errorCode: 'INVALID_TYPE' });
      },
    });
    const listed = await listLastModified(metadata, members, '62.0');
    expect(queries).toEqual(
      expect.arrayContaining([
        { type: 'ApexClass' },
        { type: 'CustomField' },
        { type: 'Report', folder: 'Sales' },
        { type: 'CustomLabels' },
      ]),
    );
    expect(queries).toHaveLength(4);

    const info = prodComponentInfo(members, listed, [
      { type: 'CustomLabels', fullName: 'CustomLabels', lastModifiedByName: 'Retriever' },
    ]);
    expect(info.get(componentKey('ApexClass', 'AccountService'))).toEqual({
      inProd: true,
      lastModified: {
        byId: '005000000000001AAA',
        byName: 'Pat Admin',
        at: new Date('2026-12-01T10:00:00.000Z'),
      },
    });
    expect(info.get(componentKey('ApexClass', 'NewService'))).toEqual({
      inProd: false,
      lastModified: null,
    });
    // An unset date (1970) is no date.
    expect(info.get(componentKey('CustomField', 'Account.Region__c'))?.lastModified?.at).toBeNull();
    expect(info.get(componentKey('Report', 'Sales/Pipeline'))?.inProd).toBe(false);
    // listMetadata refused the type, but the retrieve returned it.
    expect(info.get(componentKey('CustomLabels', 'CustomLabels'))?.inProd).toBe(true);
  });

  it('leaves members unknown when their type cannot be listed nor was retrieved', async () => {
    const listed = await listLastModified(
      client({
        list: async () => {
          throw Object.assign(new Error('nope'), { errorCode: 'INVALID_TYPE' });
        },
      }),
      [{ type: 'CustomLabels', fullName: 'CustomLabels' }],
      '62.0',
    );
    const info = prodComponentInfo(
      [{ type: 'CustomLabels', fullName: 'CustomLabels' }],
      listed,
      [],
    );
    expect(info.get(componentKey('CustomLabels', 'CustomLabels'))).toEqual({
      inProd: null,
      lastModified: null,
    });
  });

  it('passes temporary errors on instead of reporting components as unknown', async () => {
    await expect(
      listLastModified(
        client({
          list: async () => {
            throw new Error('ECONNRESET');
          },
        }),
        members,
        '62.0',
      ),
    ).rejects.toThrow('ECONNRESET');
  });

  it('matches URL-encoded names', () => {
    expect(componentKey('Layout', 'Account-Account %28Sales%29 Layout')).toBe(
      componentKey('Layout', 'Account-Account (Sales) Layout'),
    );
  });
});
