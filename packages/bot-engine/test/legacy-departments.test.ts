import { describe, expect, it } from 'vitest';
import {
  checkFlow,
  currentDepartments,
  storedDepartments,
  withDepartmentNames,
  withQueueNames,
} from '../src/index.js';

// 124-departments: what v0.1.0 stored and sent keeps its names there, and has ours in the code.
const id = '11111111-1111-4111-8111-111111111111';
const vars = { queueId: 'the person named it', departmentId: 'and this one' };
const flow = (type: string, key: string) => ({
  version: 2,
  start: 'q',
  steps: { q: { type, [key]: id, text: 'queueId: queue' } },
});
const pairs: [keyof typeof currentDepartments, unknown, unknown][] = [
  ['flow', flow('queue', 'queueId'), flow('department', 'departmentId')],
  [
    'state',
    {
      stepId: null,
      vars,
      queueId: id,
      queueBot: true,
      droppedQueueId: null,
      pending: {
        next: { vars, queueId: id, queueBot: true },
        events: [{ event: 'bot_end', queueName: 'Sales', queueBotLimit: true }],
      },
    },
    {
      stepId: null,
      vars,
      departmentId: id,
      departmentBot: true,
      droppedDepartmentId: null,
      pending: {
        next: { vars, departmentId: id, departmentBot: true },
        events: [{ event: 'bot_end', departmentName: 'Sales', departmentBotLimit: true }],
      },
    },
  ],
  ['event', { event: 'queue', queueName: 'A' }, { event: 'department', departmentName: 'A' }],
  // a message is no event: what is in it stays
  ['event', { queueName: 'A' }, { queueName: 'A' }],
  ['kind', 'queue', 'department'],
  ['kind', 'webhook', 'webhook'],
  ['action', 'number.queue', 'number.department'],
  ['action', 'queue.created', 'department.created'],
  ['detail', { queueName: 'A' }, { departmentName: 'A' }],
  [
    'applied',
    [{ kind: 'flow', before: { flow: flow('queue', 'queueId') } }],
    [{ kind: 'flow', before: { flow: flow('department', 'departmentId') } }],
  ],
];

describe('the names of a department at rest', () => {
  it.each(pairs)('%s is read in either name and stored in the old one', (what, old, now) => {
    const read = currentDepartments[what] as (v: unknown) => unknown;
    const write = storedDepartments[what] as (v: unknown) => unknown;
    expect(read(old)).toEqual(now);
    expect(write(now)).toEqual(old);
    if (JSON.stringify(old) !== JSON.stringify(now)) {
      expect(read(now)).toEqual(now);
      expect(write(old)).toEqual(old);
    }
  });

  it('a flow of before is checked as one of now', () => {
    const r = checkFlow(flow('queue', 'queueId'));
    expect(r.ok && r.flow).toEqual(flow('department', 'departmentId'));
    const bad = checkFlow({
      ...flow('queue', 'queueId'),
      steps: { q: { type: 'queue', queueId: '' } },
    });
    expect(bad).toEqual({ ok: false, problems: [{ stepId: 'q', code: 'missing_department' }] });
  });
});

describe('between a page of before and the api', () => {
  const now = {
    department: { id, name: 'Sales' },
    departments: [{ id }],
    fields: vars,
    saved: { queue: '12', department: 'x' },
    at: new Date(0),
    flow: flow('department', 'departmentId'),
    problems: [{ stepId: 'q', code: 'missing_department' }],
    rows: [{ action: 'department.created', targetType: 'department' }],
    preview: [{ code: 'toDepartment', values: { department: 'Sales' } }],
    trace: [{ type: 'department' }],
  };

  it('an answer has the old keys beside, and the old values alone', () => {
    expect(withQueueNames(now)).toEqual({
      ...now,
      queue: now.department,
      queues: now.departments,
      flow: flow('queue', 'queueId'),
      problems: [{ stepId: 'q', code: 'missing_queue' }],
      rows: [{ action: 'queue.created', targetType: 'queue' }],
      preview: [{ code: 'toQueue', values: { department: 'Sales', queue: 'Sales' } }],
      trace: [{ type: 'queue' }],
    });
  });

  it('a page of now reads that answer as its own', () => {
    expect(withDepartmentNames(withQueueNames(now))).toMatchObject(now);
  });
});
