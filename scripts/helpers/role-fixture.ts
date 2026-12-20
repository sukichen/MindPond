import assert from 'node:assert/strict';
import type {TrustedCallContext} from '../../src/core/trust.js';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import type { Database } from 'sqlite';
import { GraphMemory } from '../../src/core/graph-memory.js';
import { roleRuntimeId } from '../../src/core/roles.js';

// Require the same submission and approval receipts from CLI, MCP and direct fixtures.
export async function approveRole(graph: {roles: Pick<GraphMemory['roles'], 'review'>}, application: object, admin: TrustedCallContext) {
  assert('applicationId' in application && typeof application.applicationId === 'string', 'missing application receipt');
  const approval = await graph.roles.review({action: 'approve', applicationId: application.applicationId, expectedRevision: 1}, admin);
  assert.equal(approval.state, 'approved');
  assert(approval.roleId && approval.bindingId, 'missing role or binding');
  return {...approval, roleId: approval.roleId};
}

export type ApprovedRole = Awaited<ReturnType<typeof approveRole>>;

/** A real approved role bound to a chat, with its own empty SQLite store. */
export async function testRole() {
  process.env.MINDPOND_EMBEDDING_MODE = 'text';
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'mp-role-'));
  const graph = new GraphMemory('.', { dbPath: path.join(dir, 'test.db') });
  const close = async () => {
    try { await graph.close(); }
    finally { await fs.rm(dir, {recursive: true, force: true}); }
  };
  try {
    await graph.init();
    const db = graph['db'] as Database;
    const admin = {v: 1 as const, operator: true, principal: 'human', issuedAt: 0, expiresAt: Number.MAX_SAFE_INTEGER};
    const host = {...admin, operator: false, agentId: 'host', transport: 'http-mcp' as const,
      runtimeId: roleRuntimeId('human', 'host', 'opencode', 'demo'), runtimeMode: 'opencode_metadata' as const, nativeChatId: 'demo'};
    await graph.offices.configureAgent({id:'host', principal:'human', name:'Test', host:'opencode', state:'active', expectedRevision:0}, admin);
    const app = await graph.roles.application({action:'submit', name:'QA', introduction:'Meter', reason:'Test', key:'apply'}, host);
    const {roleId} = await approveRole(graph, app, admin);
    return {graph, db, admin, host, roleId, [Symbol.asyncDispose]: close};
  } catch (error) {
    await close();
    throw error;
  }
}
