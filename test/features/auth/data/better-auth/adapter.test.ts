import { describe, expect, it } from 'vitest';
import type { DBAdapter, DBTransactionAdapter, Where } from 'better-auth';
import {
  wrapSessionTokenAdapter,
} from '../../../../../src/features/auth/data/better-auth/adapter';
import { hashToken } from '../../../../../src/features/auth/data/crypto/token-service';

/**
 * Minimal in-memory stand-in for the Better Auth `DBAdapter`. It records every
 * call and returns canned rows; this suite verifies only the token translation
 * seam, never Kysely or SQL.
 */
interface FakeResults {
  create?: Record<string, unknown>;
  findOne?: Record<string, unknown> | null;
  findMany?: Record<string, unknown>[];
  count?: number;
  update?: Record<string, unknown> | null;
  updateMany?: number;
  deleteMany?: number;
}

interface CallData {
  model?: string;
  where?: Where[];
  data?: Record<string, unknown>;
  update?: Record<string, unknown>;
}

interface RecordedCall {
  method: string;
  data: CallData;
}

function createFakeAdapter(results: FakeResults = {}): {
  adapter: DBAdapter;
  calls: RecordedCall[];
} {
  const calls: RecordedCall[] = [];
  const record = (method: string, data: CallData): void => {
    calls.push({ method, data });
  };

  const adapter = {} as DBAdapter;
  Object.assign(adapter, {
    id: 'fake',
    async create(input: CallData) {
      record('create', input);
      return results.create ?? {};
    },
    async findOne(input: CallData) {
      record('findOne', input);
      return results.findOne ?? null;
    },
    async findMany(input: CallData) {
      record('findMany', input);
      return results.findMany ?? [];
    },
    async count(input: CallData) {
      record('count', input);
      return results.count ?? 0;
    },
    async update(input: CallData) {
      record('update', input);
      return results.update ?? null;
    },
    async updateMany(input: CallData) {
      record('updateMany', input);
      return results.updateMany ?? 0;
    },
    async delete(input: CallData) {
      record('delete', input);
    },
    async deleteMany(input: CallData) {
      record('deleteMany', input);
      return results.deleteMany ?? 0;
    },
    async transaction<R>(callback: (trx: DBAdapter) => Promise<R>): Promise<R> {
      record('transaction', {});
      return callback(adapter);
    },
  });

  return { adapter, calls };
}

function findCall(calls: RecordedCall[], method: string): RecordedCall {
  const call = calls.find((candidate) => candidate.method === method);
  expect(call).toBeDefined();
  if (call === undefined) {
    throw new Error(`the base adapter did not receive a ${method} call`);
  }
  return call;
}

describe('wrapSessionTokenAdapter', () => {
  it('hashes a session token on create and returns the raw token', async () => {
    const raw = 'raw-session-token';
    const fake = createFakeAdapter({
      create: { id: 'session-1', token: hashToken(raw) },
    });
    const wrapped = wrapSessionTokenAdapter(fake.adapter);

    const returned = await wrapped.create({
      model: 'session',
      data: { token: raw, userId: 'user-1' },
    });

    const call = findCall(fake.calls, 'create');
    expect(call.data.data?.token).toBe(hashToken(raw));
    expect(call.data.data?.token).not.toBe(raw);
    expect(returned.token).toBe(raw);
  });

  it('hashes a raw token in a findOne where and maps the returned hash back', async () => {
    const raw = 'find-raw';
    const fake = createFakeAdapter({
      findOne: { id: 'session-1', token: hashToken(raw) },
    });
    const wrapped = wrapSessionTokenAdapter(fake.adapter);

    const row = await wrapped.findOne<{ id: string; token: string }>({
      model: 'session',
      where: [{ field: 'token', value: raw }],
    });

    const call = findCall(fake.calls, 'findOne');
    expect(call.data.where).toHaveLength(1);
    expect(call.data.where?.[0]).toMatchObject({ field: 'token', value: hashToken(raw) });
    expect(row?.token).toBe(raw);
  });

  it('hashes an in-list of raw tokens and maps returned hashes back', async () => {
    const raws = ['raw-a', 'raw-b'];
    const fake = createFakeAdapter({
      findMany: raws.map((raw, index) => ({
        id: `session-${index}`,
        token: hashToken(raw),
      })),
    });
    const wrapped = wrapSessionTokenAdapter(fake.adapter);

    const rows = await wrapped.findMany<{ id: string; token: string }>({
      model: 'session',
      where: [{ field: 'token', operator: 'in', value: raws }],
    });

    const call = findCall(fake.calls, 'findMany');
    expect(call.data.where?.[0]).toMatchObject({
      field: 'token',
      operator: 'in',
      value: raws.map(hashToken),
    });
    expect(rows.map((row: { id: string; token: string }) => row.token)).toEqual(raws);
  });

  it('hashes raw token values in an update where and in the update data', async () => {
    const selector = 'old-raw';
    const replacement = 'new-raw';
    const fake = createFakeAdapter({
      update: { id: 'session-1', token: hashToken(replacement) },
    });
    const wrapped = wrapSessionTokenAdapter(fake.adapter);

    await wrapped.update<{ id: string; token: string }>({
      model: 'session',
      where: [{ field: 'token', value: selector }],
      update: { token: replacement },
    });

    const call = findCall(fake.calls, 'update');
    expect(call.data.where?.[0]).toMatchObject({
      field: 'token',
      value: hashToken(selector),
    });
    expect(call.data.update?.token).toBe(hashToken(replacement));
  });

  it('hashes raw token values in an updateMany where and in the update data', async () => {
    const selector = 'many-old';
    const replacement = 'many-new';
    const fake = createFakeAdapter({ updateMany: 2 });
    const wrapped = wrapSessionTokenAdapter(fake.adapter);

    const affected = await wrapped.updateMany({
      model: 'session',
      where: [{ field: 'token', value: selector }],
      update: { token: replacement },
    });

    const call = findCall(fake.calls, 'updateMany');
    expect(call.data.where?.[0]).toMatchObject({
      field: 'token',
      value: hashToken(selector),
    });
    expect(call.data.update?.token).toBe(hashToken(replacement));
    expect(affected).toBe(2);
  });

  it('hashes a raw token value in a delete where', async () => {
    const raw = 'delete-raw';
    const fake = createFakeAdapter();
    const wrapped = wrapSessionTokenAdapter(fake.adapter);

    await wrapped.delete({
      model: 'session',
      where: [{ field: 'token', value: raw }],
    });

    const call = findCall(fake.calls, 'delete');
    expect(call.data.where?.[0]).toMatchObject({ field: 'token', value: hashToken(raw) });
  });

  it('hashes a raw token value in a deleteMany where', async () => {
    const raw = 'delete-many-raw';
    const fake = createFakeAdapter({ deleteMany: 3 });
    const wrapped = wrapSessionTokenAdapter(fake.adapter);

    const affected = await wrapped.deleteMany({
      model: 'session',
      where: [{ field: 'token', value: raw }],
    });

    const call = findCall(fake.calls, 'deleteMany');
    expect(call.data.where?.[0]).toMatchObject({ field: 'token', value: hashToken(raw) });
    expect(affected).toBe(3);
  });

  it('hashes a raw token value in a count where', async () => {
    const raw = 'count-raw';
    const fake = createFakeAdapter({ count: 1 });
    const wrapped = wrapSessionTokenAdapter(fake.adapter);

    const total = await wrapped.count({
      model: 'session',
      where: [{ field: 'token', value: raw }],
    });

    const call = findCall(fake.calls, 'count');
    expect(call.data.where?.[0]).toMatchObject({ field: 'token', value: hashToken(raw) });
    expect(total).toBe(1);
  });

  it('leaves non-session models untouched', async () => {
    const raw = 'user-token';
    const fake = createFakeAdapter({
      create: { id: 'user-1', token: raw },
      findOne: { id: 'user-1', token: 'stored-value' },
    });
    const wrapped = wrapSessionTokenAdapter(fake.adapter);

    const created = await wrapped.create({
      model: 'user',
      data: { token: raw },
    });
    const found = await wrapped.findOne<{ id: string; token: string }>({
      model: 'user',
      where: [{ field: 'token', value: raw }],
    });

    const createCall = findCall(fake.calls, 'create');
    const findOneCall = findCall(fake.calls, 'findOne');
    expect(createCall.data.data?.token).toBe(raw);
    expect(created.token).toBe(raw);
    expect(findOneCall.data.where?.[0]).toMatchObject({ field: 'token', value: raw });
    expect(found?.token).toBe('stored-value');
  });

  it('wraps the transaction adapter so a create inside the transaction hashes', async () => {
    const raw = 'transaction-raw';
    const fake = createFakeAdapter({
      create: { id: 'session-1', token: hashToken(raw) },
    });
    const wrapped = wrapSessionTokenAdapter(fake.adapter);

    let innerToken: string | undefined;
    const result = await wrapped.transaction(async (trx: DBTransactionAdapter) => {
      const created = await trx.create({ model: 'session', data: { token: raw } });
      innerToken = created.token;
      return 'committed';
    });

    expect(result).toBe('committed');
    expect(innerToken).toBe(raw);
    const createCall = findCall(fake.calls, 'create');
    expect(createCall.data.data?.token).toBe(hashToken(raw));
  });

  it('supports explicit model and field options', async () => {
    const raw = 'custom-raw';
    const fake = createFakeAdapter({
      create: { id: 'device-session-1', tokenHash: hashToken(raw) },
    });
    const wrapped = wrapSessionTokenAdapter(fake.adapter, {
      model: 'deviceSession',
      field: 'tokenHash',
    });

    const returned = await wrapped.create({
      model: 'deviceSession',
      data: { tokenHash: raw },
    });

    const call = findCall(fake.calls, 'create');
    expect(call.data.data?.tokenHash).toBe(hashToken(raw));
    expect(returned.tokenHash).toBe(raw);
  });
});
