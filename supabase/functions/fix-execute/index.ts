import { audit, handleError, HttpError, json, preflight, requireMember } from '../_shared/http.ts';
import { fetchPublicPage } from '../_shared/siteScan.ts';
import {
  buildRecoveryArtifact,
  buildWordPressChange,
  checkPageFreshness,
  isAdapterId,
  sha256Hex,
} from '../_shared/fixes.ts';
import { decryptSecret } from '../_shared/crypto.ts';
import type { FixAction, WebsiteAdapterId } from '../_shared/types.ts';
import {
  blockedFix,
  fixOutcome,
  gateFix,
  loadConnection,
  loadFixContext,
  replayFixRequest,
  writeFixLog,
} from '../_shared/fixServer.ts';

function base64Utf8(value: string): string {
  const bytes = new TextEncoder().encode(value);
  let text = '';
  for (const byte of bytes) text += String.fromCharCode(byte);
  return btoa(text);
}

interface WpAuth {
  base: string;
  headers: Record<string, string>;
  pageId: number;
  postType: 'pages' | 'posts';
}

function wpConfig(integration: Record<string, unknown>, credential: string): { ok: true; auth: WpAuth } | { ok: false; reason: string } {
  const config = (integration.auth_config ?? {}) as Record<string, string>;
  const site = String(integration.base_url ?? '').replace(/\/+$/, '');
  const username = String(config.username ?? '').trim();
  const pageId = Number(config.page_id);
  const postType = config.post_type === 'posts' ? 'posts' : 'pages';
  if (!/^https:\/\//i.test(site)) return { ok: false, reason: 'The WordPress connection needs a full https site address.' };
  if (!username) return { ok: false, reason: 'The WordPress connection needs auth_config.username for the application password.' };
  if (!Number.isInteger(pageId) || pageId <= 0) {
    return { ok: false, reason: 'The WordPress connection needs auth_config.page_id for the page this fix targets.' };
  }
  return {
    ok: true,
    auth: {
      base: `${site}/wp-json/wp/v2`,
      headers: {
        Authorization: `Basic ${base64Utf8(`${username}:${credential}`)}`,
        Accept: 'application/json',
        'Content-Type': 'application/json',
      },
      pageId,
      postType,
    },
  };
}

async function fetchWpRaw(auth: WpAuth): Promise<{ raw: string; link: string } | { error: string }> {
  try {
    const response = await fetch(`${auth.base}/${auth.postType}/${auth.pageId}?context=edit`, {
      method: 'GET',
      headers: auth.headers,
    });
    if (!response.ok) {
      return { error: `WordPress refused the page read (HTTP ${response.status}). Check the page id and the application password.` };
    }
    const data = (await response.json()) as { content?: { raw?: string }; link?: string };
    const raw = String(data.content?.raw ?? '');
    if (!raw) return { error: 'WordPress did not return editable page content for this page.' };
    return { raw, link: String(data.link ?? '') };
  } catch (error) {
    return { error: `WordPress did not answer: ${error instanceof Error ? error.message : String(error)}` };
  }
}

Deno.serve(async (req) => {
  const options = preflight(req);
  if (options) return options;
  try {
    const ctx = await requireMember(req, { write: true });
    const body = (await req.json()) as {
      proposal_id?: string;
      action?: string;
      platform?: string;
      integration_id?: string | null;
      note?: string;
      confirm?: boolean;
      idempotency_key?: string | null;
    };
    const proposalId = String(body.proposal_id ?? '');
    if (!proposalId) throw new HttpError(400, 'proposal_id is required.');
    const action = String(body.action ?? '') as FixAction;
    if (!['apply', 'deploy_preview', 'approve_publish', 'publish'].includes(action)) {
      throw new HttpError(400, 'Unsupported fix action.');
    }
    const idempotencyKey = body.idempotency_key ? String(body.idempotency_key).slice(0, 200) : null;
    const adapter: WebsiteAdapterId = body.platform && isAdapterId(body.platform) ? body.platform : 'react_vite';
    const admin = ctx.admin;

    const replay = await replayFixRequest(admin, ctx, proposalId, action, idempotencyKey);
    if (replay) return json(replay);

    const context = await loadFixContext(admin, ctx.workspaceId, proposalId);
    if (!context) throw new HttpError(404, 'Proposal not found in this workspace.');
    const { proposal, finding } = context;

    const { integration, connection } = await loadConnection(
      admin,
      ctx.workspaceId,
      body.integration_id ? String(body.integration_id) : null,
    );

    const gate = gateFix(ctx, context, {
      action,
      confirm: body.confirm === true,
      adapter,
      connection,
      serverWriteAvailable: true,
    });
    if (!gate.allowed) {
      return json(
        await blockedFix(admin, ctx, context, {
          adapter,
          action,
          idempotencyKey,
          reason: gate.reason,
          status: gate.status,
        }),
      );
    }

    // The gate only allows direct actions for an authorized WordPress connection.
    if (!integration) {
      return json(
        await blockedFix(admin, ctx, context, {
          adapter,
          action,
          idempotencyKey,
          reason: 'The authorized connection was not found in this workspace.',
          status: 404,
        }),
      );
    }
    const config = (integration.auth_config ?? {}) as Record<string, string>;
    const username = String(config.username ?? '').trim();
    const { data: credentialRow } = await admin
      .from('integration_credentials')
      .select('cipher, iv')
      .eq('integration_id', String(integration.id))
      .eq('workspace_id', ctx.workspaceId)
      .maybeSingle();
    if (!credentialRow) {
      return json(
        await blockedFix(admin, ctx, context, {
          adapter,
          action,
          idempotencyKey,
          reason: 'No stored credential was found for the WordPress connection.',
          status: 409,
        }),
      );
    }
    let credential = '';
    try {
      credential = await decryptSecret(
        String((credentialRow as { cipher: string }).cipher),
        String((credentialRow as { iv: string }).iv),
      );
    } catch {
      return json(
        await blockedFix(admin, ctx, context, {
          adapter,
          action,
          idempotencyKey,
          reason: 'The stored WordPress credential could not be decrypted. Save the credential again.',
          status: 409,
        }),
      );
    }
    const wp = wpConfig(integration, credential);
    if (!wp.ok) {
      return json(
        await blockedFix(admin, ctx, context, {
          adapter,
          action,
          idempotencyKey,
          reason: wp.reason,
          status: 409,
        }),
      );
    }

    const now = new Date().toISOString();

    /* ----------------------------- apply ----------------------------- */
    if (action === 'apply') {
      const live = await fetchPublicPage(finding.page_url, 15_000);
      const fresh = checkPageFreshness(finding, live);
      if (!fresh.fresh) {
        return json(
          await blockedFix(admin, ctx, context, {
            adapter,
            action,
            idempotencyKey,
            reason: fresh.reason ?? 'The live page changed since the audit.',
            status: 409,
            detail: { freshness: fresh },
          }),
        );
      }
      const page = await fetchWpRaw(wp.auth);
      if ('error' in page) {
        return json(
          await blockedFix(admin, ctx, context, { adapter, action, idempotencyKey, reason: page.error, status: 502 }),
        );
      }
      const change = buildWordPressChange(page.raw, proposal.original_content, proposal.proposed_content);
      if (!change.ok) {
        return json(
          await blockedFix(admin, ctx, context, { adapter, action, idempotencyKey, reason: change.reason, status: 409 }),
        );
      }
      let draft: { id?: number; link?: string };
      try {
        const response = await fetch(`${wp.auth.base}/${wp.auth.postType}`, {
          method: 'POST',
          headers: wp.auth.headers,
          body: JSON.stringify({
            title: `[AIRE preview] ${finding.title}`.slice(0, 180),
            content: change.html,
            status: 'draft',
          }),
        });
        if (!response.ok) {
          const text = await response.text().catch(() => '');
          return json(
            await blockedFix(admin, ctx, context, {
              adapter,
              action,
              idempotencyKey,
              reason: `WordPress did not create the draft preview (HTTP ${response.status}). ${text.slice(0, 160)}`,
              status: 502,
            }),
          );
        }
        draft = (await response.json()) as { id?: number; link?: string };
      } catch (error) {
        return json(
          await blockedFix(admin, ctx, context, {
            adapter,
            action,
            idempotencyKey,
            reason: `WordPress did not answer: ${error instanceof Error ? error.message : String(error)}`,
            status: 502,
          }),
        );
      }
      const recovery = {
        ...buildRecoveryArtifact(finding, proposal, 'wordpress', page.raw),
        source_hash: await sha256Hex(page.raw),
        page_id: wp.auth.pageId,
        post_type: wp.auth.postType,
        draft_id: draft.id ?? null,
      };
      const detail = {
        artifact_kind: 'wordpress_draft',
        direct_edit: true,
        live_page_touched: false,
        draft_id: draft.id ?? null,
        draft_edit_url: draft.id ? `${String(integration.base_url).replace(/\/+$/, '')}/wp-admin/post.php?post=${draft.id}&action=edit` : null,
        page_id: wp.auth.pageId,
        replacements: change.replaced,
        recovery_artifact: recovery,
        summary: 'WordPress draft created. The live page was not changed.',
        instructions: [
          'Review the draft page in WordPress admin.',
          'Return to AIRE and create the preview record.',
          'Publishing is a separate action and needs final approval from an owner or admin.',
          'After publishing, run Rescan & verify.',
        ],
        message: 'A WordPress draft was created. The live page was not changed.',
      };
      const log = await writeFixLog(admin, ctx, {
        proposalId: proposal.id,
        findingId: finding.id,
        adapter: 'wordpress',
        action,
        status: 'succeeded',
        idempotencyKey,
        detail,
        error: null,
      });
      await admin
        .from('fix_proposals')
        .update({ status: 'applied', updated_at: now })
        .eq('id', proposal.id)
        .eq('workspace_id', ctx.workspaceId);
      await admin
        .from('website_findings')
        .update({ status: 'applied', updated_at: now })
        .eq('id', finding.id)
        .eq('workspace_id', ctx.workspaceId);
      await audit(admin, ctx, 'fix.applied', 'fix_proposal', proposal.id, {
        adapter: 'wordpress',
        draft_id: draft.id ?? null,
        page_id: wp.auth.pageId,
        live_page_touched: false,
      });
      return json(
        await fixOutcome(admin, ctx.workspaceId, proposal.id, {
          ok: true,
          message: detail.message,
          status: 200,
          executionLog: log,
        }),
      );
    }

    /* ------------------------- deploy_preview ------------------------ */
    if (action === 'deploy_preview') {
      const { data: applyLog } = await admin
        .from('fix_execution_logs')
        .select('*')
        .eq('proposal_id', proposal.id)
        .eq('action', 'apply')
        .eq('status', 'succeeded')
        .order('created_at', { ascending: false })
        .limit(1)
        .maybeSingle();
      const applyDetail = ((applyLog as { detail?: Record<string, unknown> } | null)?.detail ?? {}) as Record<string, unknown>;
      if (!applyDetail.draft_id) {
        return json(
          await blockedFix(admin, ctx, context, {
            adapter,
            action,
            idempotencyKey,
            reason: 'No WordPress draft was found for this proposal. Apply the approved fix first.',
            status: 409,
          }),
        );
      }
      const previewUrl = String(applyDetail.draft_edit_url ?? '');
      const previewEvidence = {
        preview_kind: 'wordpress_draft',
        live_page_touched: false,
        draft_id: applyDetail.draft_id,
        page_id: applyDetail.page_id,
        preview_url: previewUrl,
        recovery_artifact: applyDetail.recovery_artifact ?? null,
        summary: 'Draft preview recorded. The live page was not changed.',
        created_at: now,
      };
      const { data: pubRow, error: pubError } = await admin
        .from('fix_publications')
        .upsert(
          {
            workspace_id: ctx.workspaceId,
            proposal_id: proposal.id,
            finding_id: finding.id,
            adapter: 'wordpress',
            preview_url: previewUrl || null,
            preview_evidence: previewEvidence,
            status: 'preview_ready',
            proposal_version: proposal.version,
            proposal_hash: proposal.content_hash,
            updated_at: now,
          },
          { onConflict: 'proposal_id' },
        )
        .select('*')
        .single();
      if (pubError) throw new HttpError(500, pubError.message);
      const log = await writeFixLog(admin, ctx, {
        proposalId: proposal.id,
        findingId: finding.id,
        adapter: 'wordpress',
        action,
        status: 'succeeded',
        idempotencyKey,
        detail: {
          publication_id: (pubRow as { id: string }).id,
          preview_kind: 'wordpress_draft',
          live_page_touched: false,
          message: 'Preview is ready. Publishing needs separate final approval.',
        },
        error: null,
      });
      await admin
        .from('fix_proposals')
        .update({ status: 'preview_deployed', updated_at: now })
        .eq('id', proposal.id)
        .eq('workspace_id', ctx.workspaceId);
      await audit(admin, ctx, 'fix.preview_deployed', 'fix_proposal', proposal.id, {
        adapter: 'wordpress',
        publication_id: (pubRow as { id: string }).id,
        draft_id: applyDetail.draft_id,
        live_page_touched: false,
      });
      return json(
        await fixOutcome(admin, ctx.workspaceId, proposal.id, {
          ok: true,
          message: 'Preview is ready. Publishing needs separate final approval.',
          status: 200,
          executionLog: log,
          publication: pubRow as never,
        }),
      );
    }

    /* ------------------------- approve_publish ----------------------- */
    if (action === 'approve_publish') {
      const publication = context.publication;
      if (!publication) {
        return json(
          await blockedFix(admin, ctx, context, {
            adapter,
            action,
            idempotencyKey,
            reason: 'Create a preview before you request publication approval.',
            status: 409,
          }),
        );
      }
      const { data: updatedPub, error: pubError } = await admin
        .from('fix_publications')
        .update({
          status: 'approved',
          final_approved_by: ctx.userId,
          final_approved_by_email: ctx.email,
          final_approved_at: now,
          proposal_version: proposal.version,
          proposal_hash: proposal.content_hash,
          updated_at: now,
        })
        .eq('id', publication.id)
        .eq('workspace_id', ctx.workspaceId)
        .select('*')
        .single();
      if (pubError) throw new HttpError(409, pubError.message);
      const detail = {
        publication_id: publication.id,
        proposal_version: proposal.version,
        proposal_hash: proposal.content_hash,
        note: String(body.note ?? '').slice(0, 500),
        message: 'Publication is authorized. Publishing is a separate action.',
      };
      const log = await writeFixLog(admin, ctx, {
        proposalId: proposal.id,
        findingId: finding.id,
        adapter,
        action,
        status: 'succeeded',
        idempotencyKey,
        detail,
        error: null,
      });
      await admin
        .from('fix_proposals')
        .update({ status: 'publish_approved', updated_at: now })
        .eq('id', proposal.id)
        .eq('workspace_id', ctx.workspaceId);
      await audit(admin, ctx, 'fix.publish_approved', 'fix_proposal', proposal.id, {
        adapter,
        publication_id: publication.id,
        proposal_hash: proposal.content_hash,
        proposal_version: proposal.version,
      });
      return json(
        await fixOutcome(admin, ctx.workspaceId, proposal.id, {
          ok: true,
          message: detail.message,
          status: 200,
          executionLog: log,
          publication: updatedPub as never,
        }),
      );
    }

    /* ----------------------------- publish --------------------------- */
    const publication = context.publication;
    if (!publication) {
      return json(
        await blockedFix(admin, ctx, context, {
          adapter,
          action,
          idempotencyKey,
          reason: 'Final approval is required before publishing.',
          status: 409,
        }),
      );
    }
    const recovery = (publication.preview_evidence?.recovery_artifact ?? null) as Record<string, unknown> | null;
    // Publication lock: one live publish per workspace at a time.
    await admin
      .from('fix_publication_locks')
      .delete()
      .eq('workspace_id', ctx.workspaceId)
      .lt('expires_at', now);
    const { error: lockError } = await admin.from('fix_publication_locks').insert({
      workspace_id: ctx.workspaceId,
      proposal_id: proposal.id,
      locked_by: ctx.userId,
      locked_at: now,
      expires_at: new Date(Date.now() + 120_000).toISOString(),
    });
    if (lockError) {
      return json(
        await blockedFix(admin, ctx, context, {
          adapter,
          action,
          idempotencyKey,
          reason: 'Another publication is already in progress for this workspace.',
          status: 409,
        }),
      );
    }
    try {
      const live = await fetchPublicPage(finding.page_url, 15_000);
      const fresh = checkPageFreshness(finding, live);
      if (!fresh.fresh) {
        return json(
          await blockedFix(admin, ctx, context, {
            adapter,
            action,
            idempotencyKey,
            reason: fresh.reason ?? 'The live page changed since the audit.',
            status: 409,
            detail: { freshness: fresh },
          }),
        );
      }
      const page = await fetchWpRaw(wp.auth);
      if ('error' in page) {
        return json(
          await blockedFix(admin, ctx, context, { adapter, action, idempotencyKey, reason: page.error, status: 502 }),
        );
      }
      const sourceHash = await sha256Hex(page.raw);
      if (recovery?.source_hash && String(recovery.source_hash) !== sourceHash) {
        return json(
          await blockedFix(admin, ctx, context, {
            adapter,
            action,
            idempotencyKey,
            reason: 'The WordPress page changed after the preview was created. Create a new preview and approve publication again.',
            status: 409,
          }),
        );
      }
      const change = buildWordPressChange(page.raw, proposal.original_content, proposal.proposed_content);
      if (!change.ok) {
        return json(
          await blockedFix(admin, ctx, context, { adapter, action, idempotencyKey, reason: change.reason, status: 409 }),
        );
      }
      let updated: { id?: number; link?: string } | null = null;
      let wpError: string | null = null;
      try {
        const response = await fetch(`${wp.auth.base}/${wp.auth.postType}/${wp.auth.pageId}`, {
          method: 'POST',
          headers: wp.auth.headers,
          body: JSON.stringify({ content: change.html }),
        });
        if (!response.ok) {
          const text = await response.text().catch(() => '');
          wpError = `WordPress did not confirm the update (HTTP ${response.status}). ${text.slice(0, 160)}`;
        } else {
          updated = (await response.json()) as { id?: number; link?: string };
        }
      } catch (error) {
        wpError = `WordPress did not answer: ${error instanceof Error ? error.message : String(error)}`;
      }
      if (wpError) {
        // Partial or unknown publication: say so, keep the artifact, do not guess.
        await admin
          .from('fix_publications')
          .update({ status: 'failed', preview_evidence: { ...publication.preview_evidence, failure: wpError, recovery_artifact: recovery }, updated_at: now })
          .eq('id', publication.id)
          .eq('workspace_id', ctx.workspaceId);
        await admin
          .from('fix_proposals')
          .update({ status: 'failed', updated_at: now })
          .eq('id', proposal.id)
          .eq('workspace_id', ctx.workspaceId);
        const message = `${wpError} The page may be unchanged or partly changed. Check the page, restore from the recovery artifact if needed, then run Rescan & verify.`;
        const log = await writeFixLog(admin, ctx, {
          proposalId: proposal.id,
          findingId: finding.id,
          adapter: 'wordpress',
          action,
          status: 'failed',
          idempotencyKey,
          detail: { stage: 'wordpress_update', publication_id: publication.id, recovery_artifact: recovery, message },
          error: message,
        });
        await audit(admin, ctx, 'fix.publish_failed', 'fix_proposal', proposal.id, {
          adapter: 'wordpress',
          publication_id: publication.id,
          error: wpError,
        });
        return json(
          await fixOutcome(admin, ctx.workspaceId, proposal.id, {
            ok: false,
            message,
            status: 502,
            executionLog: log,
          }),
        );
      }
      const { data: published } = await admin
        .from('fix_publications')
        .update({ status: 'published', published_at: now, updated_at: now })
        .eq('id', publication.id)
        .eq('workspace_id', ctx.workspaceId)
        .select('*')
        .single();
      const log = await writeFixLog(admin, ctx, {
        proposalId: proposal.id,
        findingId: finding.id,
        adapter: 'wordpress',
        action,
        status: 'succeeded',
        idempotencyKey,
        detail: {
          publication_id: publication.id,
          page_url: updated?.link || finding.page_url,
          replacements: change.replaced,
          recovery_artifact: recovery,
          message: 'WordPress confirmed the page update. Run Rescan & verify to prove the fix on the live page.',
        },
        error: null,
      });
      await admin
        .from('fix_proposals')
        .update({ status: 'published', updated_at: now })
        .eq('id', proposal.id)
        .eq('workspace_id', ctx.workspaceId);
      await audit(admin, ctx, 'fix.published', 'fix_proposal', proposal.id, {
        adapter: 'wordpress',
        publication_id: publication.id,
        proposal_hash: proposal.content_hash,
        page_url: updated?.link || finding.page_url,
      });
      return json(
        await fixOutcome(admin, ctx.workspaceId, proposal.id, {
          ok: true,
          message: 'WordPress confirmed the page update. Run Rescan & verify to prove the fix on the live page.',
          status: 200,
          executionLog: log,
          publication: published as never,
        }),
      );
    } finally {
      await admin
        .from('fix_publication_locks')
        .delete()
        .eq('workspace_id', ctx.workspaceId)
        .eq('proposal_id', proposal.id);
    }
  } catch (error) {
    return handleError(error);
  }
});
