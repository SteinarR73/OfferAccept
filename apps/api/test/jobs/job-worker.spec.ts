import { describe, it, expect, jest } from '@jest/globals';
import { Test } from '@nestjs/testing';
import { JOB_BOSS } from '../../src/modules/jobs/job.service';
import { JobWorker } from '../../src/modules/jobs/job.worker';
import { JobTrackingService } from '../../src/modules/jobs/job-tracking.service';
import { JobScheduler } from '../../src/modules/jobs/job.scheduler';
import { QUEUE_OPTIONS, JobName } from '../../src/modules/jobs/job.types';
import { MetricsService } from '../../src/common/metrics/metrics.service';
import { ExpireSessionsHandler } from '../../src/modules/jobs/handlers/expire-sessions.handler';
import { ExpireOffersHandler } from '../../src/modules/jobs/handlers/expire-offers.handler';
import { IssueCertificateHandler } from '../../src/modules/jobs/handlers/issue-certificate.handler';
import { SendWebhookHandler } from '../../src/modules/jobs/handlers/send-webhook.handler';
import { ResetMonthlyBillingHandler } from '../../src/modules/jobs/handlers/reset-monthly-billing.handler';
import { SendRemindersHandler } from '../../src/modules/jobs/handlers/send-reminders.handler';
import { NotifyDealAcceptedHandler } from '../../src/modules/jobs/handlers/notify-deal-accepted.handler';
import { ReconcileCertificatesHandler } from '../../src/modules/jobs/handlers/reconcile-certificates.handler';
import { GenerateCertificatePdfHandler } from '../../src/modules/jobs/handlers/generate-certificate-pdf.handler';
import { ArchiveDealEventsHandler } from '../../src/modules/jobs/handlers/archive-deal-events.handler';
import { PurgeExpiredSigningDataHandler } from '../../src/modules/jobs/handlers/purge-expired-signing-data.handler';

const HANDLER_FOR: Record<JobName, abstract new (...args: never[]) => unknown> = {
  'expire-sessions': ExpireSessionsHandler,
  'expire-offers': ExpireOffersHandler,
  'issue-certificate': IssueCertificateHandler,
  'send-webhook': SendWebhookHandler,
  'reset-monthly-billing': ResetMonthlyBillingHandler,
  'send-reminders': SendRemindersHandler,
  'notify-deal-accepted': NotifyDealAcceptedHandler,
  'reconcile-certificates': ReconcileCertificatesHandler,
  'generate-certificate-pdf': GenerateCertificatePdfHandler,
  'archive-deal-events': ArchiveDealEventsHandler,
  'purge-expired-signing-data': PurgeExpiredSigningDataHandler,
};

type WorkCallback = (jobs: unknown[]) => Promise<void>;

async function bootWorker() {
  const boss = {
    start: jest.fn(async () => undefined),
    createQueue: jest.fn(async (_name: string, _opts: unknown) => undefined),
    work: jest.fn(async (_name: string, _opts: unknown, _cb: WorkCallback) => 'worker-id'),
  };
  const handlers = new Map<JobName, { handle: jest.Mock<(jobs: unknown[]) => Promise<void>> }>();
  const tracking = {
    onApplicationBootstrap: jest.fn(async () => undefined),
    claimJob: jest.fn(async () => undefined),
    completeJob: jest.fn(async () => undefined),
    failJob: jest.fn(async () => undefined),
  };
  const scheduler = { registerSchedules: jest.fn(async () => undefined) };

  const module = await Test.createTestingModule({
    providers: [
      JobWorker,
      { provide: JOB_BOSS, useValue: boss },
      { provide: JobTrackingService, useValue: tracking },
      { provide: JobScheduler, useValue: scheduler },
      { provide: MetricsService, useValue: { recordJobDuration: jest.fn() } },
      ...(Object.keys(HANDLER_FOR) as JobName[]).map((name) => {
        const mock = { handle: jest.fn(async (_jobs: unknown[]) => undefined) };
        handlers.set(name, mock);
        return { provide: HANDLER_FOR[name], useValue: mock };
      }),
    ],
  }).compile();

  await module.get(JobWorker).onApplicationBootstrap();
  return { boss, handlers, tracking, scheduler };
}

describe('JobWorker', () => {
  it('creates a queue and registers exactly one worker for every job', async () => {
    const { boss, scheduler } = await bootWorker();
    const names = Object.keys(QUEUE_OPTIONS).sort();

    expect(boss.createQueue.mock.calls.map(([n]) => n).sort()).toEqual(names);
    expect(boss.work.mock.calls.map(([n]) => n).sort()).toEqual(names);
    expect(scheduler.registerSchedules).toHaveBeenCalled();
  });

  it('routes each queue to its own handler, one job at a time, with tracking', async () => {
    const { boss, handlers, tracking } = await bootWorker();

    for (const [name, , callback] of boss.work.mock.calls) {
      const jobs = [{ id: `${name}-1`, data: {} }, { id: `${name}-2`, data: {} }];
      await callback(jobs);

      const handle = handlers.get(name as JobName)!.handle;
      expect(handle.mock.calls).toEqual([[[jobs[0]]], [[jobs[1]]]]);
      expect(tracking.claimJob).toHaveBeenCalledWith(`${name}-1`, name, {});
      expect(tracking.completeJob).toHaveBeenCalledWith(`${name}-2`);
    }
  });

  it('records the failure and rethrows so pg-boss retries the job', async () => {
    const { boss, handlers, tracking } = await bootWorker();
    const boom = new Error('boom');
    handlers.get('issue-certificate')!.handle.mockRejectedValueOnce(boom);
    const [, , callback] = boss.work.mock.calls.find(([n]) => n === 'issue-certificate')!;

    await expect(callback([{ id: 'job-x', data: {} }])).rejects.toBe(boom);
    expect(tracking.failJob).toHaveBeenCalledWith('job-x', boom);
    expect(tracking.completeJob).not.toHaveBeenCalled();
  });
});
