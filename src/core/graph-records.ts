import type { Database } from 'sqlite';
import { type MemoryDomainRef } from './domain.js';
import { type Dimension, type MemoryEdge, type MemoryLayer, type MemoryMembership, type MemoryNode } from './graph-types.js';
import { normalizeDimensions, type KnowledgeDimension } from './knowledge.js';

/** Raw SQLite row shape for nodes table */
export interface NodeRow {
  primary_dimension?:string|null;
  dimensions?: string | null;
  id: string;
  dimension: string;
  layer: string | null;      // L0/L1/L2/L3, defaults to 'L1'
  content: string | null;
  embedding: Buffer | null;
  importance: number | null;
  tags: string | null;
  verified: number | null;
  source: string | null;
  domain_kind: string | null;
  domain_id: string | null;
  session_id: string | null;
  created_at: number;
  updated_at: number;
  access_count: number | null;
  superseded_by: string | null;
}

export function storedDomain(row: Pick<NodeRow,'domain_kind'|'domain_id'|'session_id'>): MemoryDomainRef {
  return {
    kind: (row.domain_kind || (row.session_id ? 'session' : 'personal')) as MemoryDomainRef['kind'],
    id: row.domain_id || row.session_id || 'default',
  };
}

/**
 * Node columns without the embedding BLOB.
 * Search/read paths (hybrid/ANN/ngram/BFS/connections) never consume the
 * 768-dim vector, so they select only these columns and skip the decode.
 * Paths that need the vector (loadIndex, backfill, createNode) read the
 * embedding column explicitly.
 */
export const NODE_COLUMNS_NO_EMBEDDING =
  'id, dimension, primary_dimension, dimensions, layer, content, importance, tags, verified, source, domain_kind, domain_id, session_id, created_at, updated_at, access_count, superseded_by';

/** Same list prefixed for JOINs against the nodes table (alias n). */
export const NODE_COLUMNS_NO_EMBEDDING_N = NODE_COLUMNS_NO_EMBEDDING.split(', ').map(c => `n.${c}`).join(', ');

export function safeParse(str: string | null, fallback: any): any {
  if (!str) return fallback;
  try { return JSON.parse(str); } catch { return fallback; }
}

export function bufferToVector(value: Buffer | Uint8Array): number[] {
  const bytes = Buffer.isBuffer(value)?value:Buffer.from(value.buffer,value.byteOffset,value.byteLength);
  if (bytes.byteLength % Float32Array.BYTES_PER_ELEMENT !== 0) return [];
  const result=Array.from({length:bytes.byteLength/4},(_,i)=>bytes.readFloatLE(i*4));
  return result.every(Number.isFinite)?result:[];
}

// Pass only ids already selected in the caller's scope. Keep inactive history
// for management lists and refetch active placements for each retrieval phase.
export async function readMemberships(db:Database, ids:Iterable<string>, activeOnly:boolean) {
  const grouped=new Map<string,MemoryMembership[]>();
  for(const id of ids)if(!grouped.has(id))grouped.set(id,[]);
  if(!grouped.size)return grouped;
  const rows=await db.all<Array<{memory_id:string}>>(
    `SELECT * FROM memory_memberships WHERE ${activeOnly?'active=1 AND ':''}
     memory_id IN (SELECT value FROM json_each(?))
     ORDER BY memory_id,created_at,rowid`,[JSON.stringify([...grouped.keys()])]);
  for(const row of rows)grouped.get(row.memory_id)!.push(rowToMembership(row));
  return grouped;
}

export function rowToMembership(row: any): MemoryMembership {
  return {
    id: row.id, memoryId: row.memory_id, spaceId: row.space_id,
    memoryType: row.memory_type, active: Boolean(row.active), version: row.version,
    createdAt: row.created_at, updatedAt: row.updated_at,
    lastReviewedAt: row.last_reviewed_at ?? undefined,
  };
}

/**
 * Row → MemoryNode.
 * `includeEmbedding` decodes the vector BLOB into a JS array — only used
 * by single-node reads (getNodeById). Search/BFS rows don't even SELECT
 * the embedding column, so the vector stays [] on those paths.
 */
export function rowToNode(row: NodeRow, includeEmbedding = false): MemoryNode {
  const dimensions:KnowledgeDimension[]=row.dimensions ? safeParse(row.dimensions,[]) : normalizeDimensions(undefined,row.dimension);
  return {
    dimensions,kind:row.dimension==='event'?'event':'knowledge',
    id: row.id,
    dimension: (row.dimension==='event' ? 'event' : row.primary_dimension&&dimensions.includes(row.primary_dimension)?row.primary_dimension: dimensions.includes(row.dimension as KnowledgeDimension) ? row.dimension : dimensions[0] ?? row.dimension) as Dimension,
    layer: (row.layer || 'L1') as MemoryLayer,
    content: row.content || '',
    embedding: includeEmbedding && row.embedding
      ? bufferToVector(row.embedding)
      : [],
    importance: row.importance ?? 5,
    tags: safeParse(row.tags, []),
    verified: row.verified === 1,
    source: row.source || undefined,
    domain: storedDomain(row),
    sessionId: row.session_id || undefined,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    accessCount: row.access_count ?? 0,
    supersededBy: row.superseded_by ?? undefined,
    ...(row.superseded_by===row.id?{quarantined:true}:{}),
  };
}

export function rowToEdge(row: any): MemoryEdge {
  return {
    id: row.id,
    fromId: row.from_id,
    toId: row.to_id,
    label: row.label,
    weight: row.weight,
    createdAt: row.created_at,
  };
}

// Match MemoryOwners.owner for older human-owned domains as well as the default.
export const HUMAN_OWNED_NODE_SQL = `NOT (n.domain_kind='personal' AND (
    EXISTS (SELECT 1 FROM memory_role_namespaces r WHERE r.domain_id=n.domain_id) OR
    EXISTS (SELECT 1 FROM memory_office_namespaces o WHERE o.domain_id=n.domain_id)))`;
