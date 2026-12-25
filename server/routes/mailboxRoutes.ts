import { Router } from 'express';
import { MailboxService } from '../connectors/mailboxService';
import { SecurityService } from '../security/auditAndRbac';
import { wrap } from './integrationAndAnalyticsRoutes';

export function createMailboxRouter(deps: {
  security: SecurityService;
  mailboxService: MailboxService;
}) {
  const { security, mailboxService } = deps;
  const router = Router();
  const auth = security.requireAuth;

  router.get(
    '/mailboxes/presets',
    auth,
    wrap((_req, res) => {
      res.json({ presets: mailboxService.getPresets() });
    })
  );

  router.get(
    '/mailboxes',
    auth,
    wrap((req, res) => {
      res.json({
        mailboxes: mailboxService.listMailboxes(req.auth!),
        canManageCompany: mailboxService.canManageCompanyMailboxes(req.auth!),
      });
    })
  );

  router.post(
    '/mailboxes/test-draft',
    auth,
    wrap(async (req, res) => {
      const result = await mailboxService.testDraftConnection(req.auth!, req.body || {});
      res.status(result.ok ? 200 : 400).json(result);
    })
  );

  router.post(
    '/mailboxes',
    auth,
    wrap((req, res) => {
      const result = mailboxService.createMailbox(req.auth!, req.body || {});
      if (!result.ok) {
        res.status(result.status).json({ error: result.error });
        return;
      }
      res.status(201).json({ mailbox: result.mailbox });
    })
  );

  router.patch(
    '/mailboxes/:id',
    auth,
    wrap((req, res) => {
      const result = mailboxService.updateMailbox(req.auth!, req.params.id, req.body || {});
      if (!result.ok) {
        res.status(result.status).json({ error: result.error });
        return;
      }
      res.json({ mailbox: result.mailbox });
    })
  );

  router.delete(
    '/mailboxes/:id',
    auth,
    wrap((req, res) => {
      const result = mailboxService.deleteMailbox(req.auth!, req.params.id);
      if (!result.ok) {
        res.status(result.status).json({ error: result.error });
        return;
      }
      res.json({ ok: true });
    })
  );

  router.post(
    '/mailboxes/:id/test',
    auth,
    wrap(async (req, res) => {
      const result = await mailboxService.testSavedConnection(req.auth!, req.params.id);
      res.status(result.ok ? 200 : 400).json(result);
    })
  );

  router.post(
    '/mailboxes/:id/sync',
    auth,
    wrap(async (req, res) => {
      const result = await mailboxService.syncMailbox(
        req.params.id,
        { id: req.auth!.user.id, name: req.auth!.user.name },
        req.auth!
      );
      res.status(result.ok ? 200 : 400).json(result);
    })
  );

  return router;
}
