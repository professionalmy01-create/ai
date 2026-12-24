import { audit, handleError, json, preflight, requireMember } from '../_shared/http.ts';

/**
 * Creates a clearly labelled sandbox business with two test doubles and two
 * workflows. Nothing here represents a live provider.
 */
Deno.serve(async (req) => {
  const options = preflight(req);
  if (options) return options;
  try {
    const ctx = await requireMember(req, { write: true });
    const admin = ctx.admin;

    const { data: business, error } = await admin
      .from('businesses')
      .insert({
        workspace_id: ctx.workspaceId,
        created_by: ctx.userId,
        name: 'Northwind Travel (sandbox)',
        description: 'Sandbox workspace with simulated supplier systems. Safe to change or archive.',
        industry: 'travel',
        business_type: 'Tour operator',
        objectives: ['Confirm every booking', 'Reduce supplier mismatches'],
        status: 'active',
        template_slug: 'travel',
      })
      .select('*')
      .single();
    if (error || !business) throw new Error(error?.message ?? 'Cannot create the sandbox business.');

    await admin.from('business_configurations').insert({
      business_id: business.id,
      enabled_modules: ['customers', 'products', 'orders', 'bookings', 'billing', 'notifications', 'settings'],
      settings: { currency: 'EUR', timezone: 'Europe/Lisbon', sandbox: true },
    });

    const bookingId = crypto.randomUUID();
    const ledgerId = crypto.randomUUID();

    for (const [id, name, module, behaviour, url, auth] of [
      [bookingId, 'Booking engine (simulated)', 'bookings', 'healthy', 'https://sandbox.aire.local/bookings', 'bearer'],
      [ledgerId, 'Payment ledger (simulated)', 'billing', 'server_error', 'https://sandbox.aire.local/ledger', 'api_key'],
    ] as const) {
      await admin.from('integrations').insert({
        id,
        workspace_id: ctx.workspaceId,
        business_id: business.id,
        name,
        provider: 'aire-sandbox',
        kind: 'rest',
        base_url: url,
        auth_type: auth,
        auth_config: { header_name: auth === 'api_key' ? 'X-Api-Key' : 'Authorization' },
        mapping: [],
        expected_schema: [{ name: 'status', type: 'string' }],
        timeout_ms: 5000,
        status: 'untested',
      });
      await admin.from('simulated_systems').insert({
        id,
        workspace_id: ctx.workspaceId,
        business_id: business.id,
        name,
        module,
        behaviour,
        latency_ms: 120,
      });
    }

    const bookingWorkflow = await admin
      .from('workflows')
      .insert({
        workspace_id: ctx.workspaceId,
        business_id: business.id,
        name: 'Booking created → supplier confirmation',
        description: 'Confirm a traveller booking with the supplier, then notify the traveller.',
        trigger_type: 'manual',
        trigger_event: 'booking.created',
        status: 'active',
        retry_max_attempts: 3,
        retry_backoff_seconds: 30,
      })
      .select('*')
      .single();
    if (bookingWorkflow.error) throw new Error(bookingWorkflow.error.message);

    const trigger = crypto.randomUUID();
    const condition = crypto.randomUUID();
    const confirm = crypto.randomUUID();
    const notifyNode = crypto.randomUUID();

    await admin.from('workflow_nodes').insert([
      {
        id: trigger,
        workflow_id: bookingWorkflow.data.id,
        type: 'trigger',
        name: 'Booking received',
        config: { event: 'booking.created' },
        position: { x: 40, y: 80 },
        next: condition,
      },
      {
        id: condition,
        workflow_id: bookingWorkflow.data.id,
        type: 'condition',
        name: 'Travellers > 0',
        config: { field: 'payload.travellers', operator: 'gt', value: '0', onTrue: confirm, onFalse: notifyNode },
        position: { x: 300, y: 80 },
        next: null,
      },
      {
        id: confirm,
        workflow_id: bookingWorkflow.data.id,
        type: 'action',
        name: 'Confirm booking with supplier',
        config: {
          system_id: bookingId,
          action: 'create_booking',
          mapping: [
            { source: 'booking_id', target: 'reference' },
            { source: 'traveller.email', target: 'customer_email' },
            { source: 'total', target: 'total', transform: 'number' },
            { source: 'travellers', target: 'quantity', transform: 'number' },
          ],
        },
        position: { x: 560, y: 80 },
        next: notifyNode,
      },
      {
        id: notifyNode,
        workflow_id: bookingWorkflow.data.id,
        type: 'webhook',
        name: 'Notify traveller',
        config: { integration_id: bookingId, path: '/notifications', event: 'booking.confirmed' },
        position: { x: 820, y: 80 },
        next: null,
      },
    ]);

    const paymentWorkflow = await admin
      .from('workflows')
      .insert({
        workspace_id: ctx.workspaceId,
        business_id: business.id,
        name: 'Payment received → ledger entry',
        description: 'The simulated ledger rejects the write, so this workflow fails on purpose and opens an incident.',
        trigger_type: 'manual',
        trigger_event: 'payment.succeeded',
        status: 'active',
        retry_max_attempts: 2,
        retry_backoff_seconds: 30,
      })
      .select('*')
      .single();
    if (paymentWorkflow.error) throw new Error(paymentWorkflow.error.message);

    const payTrigger = crypto.randomUUID();
    const payAction = crypto.randomUUID();
    await admin.from('workflow_nodes').insert([
      {
        id: payTrigger,
        workflow_id: paymentWorkflow.data.id,
        type: 'trigger',
        name: 'Payment received',
        config: { event: 'payment.succeeded' },
        position: { x: 40, y: 80 },
        next: payAction,
      },
      {
        id: payAction,
        workflow_id: paymentWorkflow.data.id,
        type: 'action',
        name: 'Write payment to ledger',
        config: {
          system_id: ledgerId,
          action: 'create_payment',
          mapping: [
            { source: 'invoice_id', target: 'reference' },
            { source: 'amount', target: 'total', transform: 'number' },
            { source: 'status', target: 'status' },
          ],
        },
        position: { x: 320, y: 80 },
        next: null,
      },
    ]);

    await admin.from('notifications').insert({
      workspace_id: ctx.workspaceId,
      user_id: ctx.userId,
      title: 'Sandbox ready',
      body: 'Northwind Travel (sandbox) was created with two simulated systems and two workflows.',
      kind: 'success',
    });
    await audit(admin, ctx, 'sandbox.seeded', 'business', business.id, {
      integrations: [bookingId, ledgerId],
    });

    return json({ business_id: business.id });
  } catch (error) {
    return handleError(error);
  }
});
