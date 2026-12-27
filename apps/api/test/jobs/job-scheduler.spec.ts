import { describe, it, expect, jest } from '@jest/globals';
import { JobScheduler } from '../../src/modules/jobs/job.scheduler';

describe('JobScheduler.registerSchedules', () => {
  it('registers every cron job in UTC, with a month-stamped singletonKey for the billing reset', async () => {
    const boss = { schedule: jest.fn(async (..._args: unknown[]) => undefined) };
    const scheduler = new JobScheduler(boss as never);

    await scheduler.registerSchedules();

    const yearMonth = new Date().toISOString().slice(0, 7);
    const calls = boss.schedule.mock.calls.map(([name, cron, data, opts]) => ({ name, cron, data, opts }));
    expect(calls).toEqual(
      expect.arrayContaining([
        { name: 'expire-sessions', cron: '*/5 * * * *', data: {}, opts: { tz: 'UTC' } },
        { name: 'expire-offers', cron: '*/30 * * * *', data: {}, opts: { tz: 'UTC' } },
        { name: 'send-reminders', cron: '*/5 * * * *', data: {}, opts: { tz: 'UTC' } },
        { name: 'reconcile-certificates', cron: '*/15 * * * *', data: {}, opts: { tz: 'UTC' } },
        {
          name: 'reset-monthly-billing',
          cron: '0 0 1 * *',
          data: {},
          opts: { tz: 'UTC', singletonKey: `reset-monthly-billing:${yearMonth}` },
        },
        { name: 'archive-deal-events', cron: '0 2 * * *', data: {}, opts: { tz: 'UTC' } },
        { name: 'purge-expired-signing-data', cron: '0 3 * * *', data: {}, opts: { tz: 'UTC' } },
      ]),
    );
    expect(calls).toHaveLength(7);
  });
});
