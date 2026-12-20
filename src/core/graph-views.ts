import { createModuleLogger } from '../infra/logger.js';
import { type Database } from 'sqlite';
import { getErrorMessage } from '../infra/errors.js';
import { resolveReadDomains, sameDomain, type DomainReadContext } from './domain.js';
import { MindPondError } from './errors.js';
import type { GraphMemory } from './graph-memory.js';
import { HUMAN_OWNED_NODE_SQL, NODE_COLUMNS_NO_EMBEDDING, NODE_COLUMNS_NO_EMBEDDING_N, rowToEdge, rowToNode, safeParse } from './graph-records.js';
import { type Dimension, type MemoryEdge, type MemoryLayer, type MemoryNode, type MemoryQuery } from './graph-types.js';
import { ProfileRetrieval } from './profile-retrieval.js';


const logger = createModuleLogger('graph-views');

interface ViewSource extends Pick<GraphMemory,'getNodeById' | 'getDimensionConfiguration' | 'listAssociations'> {
  profileRetrieval: ProfileRetrieval;
  isNodeReadable(node:MemoryNode, query:MemoryQuery, enforceDimension?:boolean): Promise<boolean>;
  assertNodeInReadableDomains(node:Pick<MemoryNode,'id'|'domain'>, context:DomainReadContext): Promise<void>;
}

/** UI projections and provenance queries. Retrieval and visualization use
 * the same node access checks; neither projection owns a separate index. */
export class GraphViews {
  constructor(private readonly db: Database, private readonly source: ViewSource) {}

  /**
   * All connections of a node — BOTH outgoing and incoming edges.
   * `direction` is from the queried node's perspective: 'out' = node → neighbor,
   * 'in' = neighbor → node. Results sorted by edge weight desc.
   */
  async getConnections(nodeId: string, context?: DomainReadContext): Promise<{ node: MemoryNode; edge: MemoryEdge; direction: 'out' | 'in' }[]> {
    if (context) {
      const target = await this.source.getNodeById(nodeId, { trackAccess: false, context });
      if (!target) throw new Error(`node not found: ${nodeId}`);
    }
    // NOTE: edge columns are explicitly aliased — bare `e.*, n.*` would let
    // n.id clobber e.id in the row object (duplicate column names).
    const rows = await this.db.all<any>(
      `SELECT e.id AS edge_id, e.from_id, e.to_id, e.label, e.weight, e.created_at AS edge_created_at, n.*, 'out' AS direction
         FROM edges e JOIN nodes n ON e.to_id = n.id WHERE e.from_id = ?
       UNION ALL
       SELECT e.id AS edge_id, e.from_id, e.to_id, e.label, e.weight, e.created_at AS edge_created_at, n.*, 'in' AS direction
         FROM edges e JOIN nodes n ON e.from_id = n.id WHERE e.to_id = ?`,
      [nodeId, nodeId]
    );
    const readable = context ? resolveReadDomains(context) : null;
    const mapped: { node: MemoryNode; edge: MemoryEdge; direction: 'out' | 'in' }[] = rows.map((r: any) => ({
      node: rowToNode(r),
      edge: {
        id: r.edge_id,
        fromId: r.from_id,
        toId: r.to_id,
        label: r.label,
        weight: r.weight,
        createdAt: r.edge_created_at,
      },
      direction: r.direction as 'out' | 'in',
    }));
    // M02.b: bounded entries never expose neighbors outside the readable set
    // (associations are same-domain by construction; legacy dimension edges are not).
    const filtered = readable ? mapped.filter(c => readable.some(d => sameDomain(d, c.node.domain))) : mapped;
    filtered.sort((a, b) => b.edge.weight - a.edge.weight);
    return filtered;
  }

  /** Operator visualization uses the SAME semantic edges as ripple. Provenance
   * is available separately/on demand and never masquerades as co-recall. */
  async getFullGraph(limit=200,layer?:MemoryLayer,options:{spaceId?:string;memoryType?:string;includeEvents?:boolean;context?:DomainReadContext;humanOnly?:boolean;associationsOnly?:boolean;keyword?:string;semanticLayout?:boolean}={}) {
    const where=["n.superseded_by IS NULL","EXISTS(SELECT 1 FROM memory_memberships m WHERE m.memory_id=n.id AND m.active=1"+(options.spaceId?' AND m.space_id=?':'')+(options.memoryType?' AND m.memory_type=?':'')+")"];
    const args:unknown[]=[...(options.spaceId?[options.spaceId]:[]),...(options.memoryType?[options.memoryType]:[])];
    if (options.humanOnly) where.push(HUMAN_OWNED_NODE_SQL);
    if(options.context) {
      const domains=resolveReadDomains(options.context);
      where.push(domains.length ? '('+domains.map(()=>'(n.domain_kind=? AND n.domain_id=?)').join(' OR ')+')' : '0');
      where.push("(n.domain_kind!='session' OR EXISTS(SELECT 1 FROM memory_domains d WHERE d.kind='session' AND d.id=n.domain_id AND d.status IN ('active','paused')))");
      args.push(...domains.flatMap(d=>[d.kind,d.id]));
    }
    if(!options.includeEvents)where.push("n.dimension!='event' AND n.layer!='L0'");
    if(layer){where.push('n.layer=?');args.push(layer);}
    // Keyword browsing is read-only. Never emit agent recall events for
    // operator searches. Match literal terms, including "%" and "_".
    const terms = options.keyword?.trim().toLowerCase().split(/\s+/).filter(Boolean) ?? [];
    if (terms.length > 12 || (options.keyword?.length ?? 0) > 256)
      throw new MindPondError('invalid_input','搜索最多支持 12 个关键词，共 256 个字符。');
    const match = terms.map(()=> " AND instr(lower(n.content || ' ' || COALESCE(n.tags,'')),?)>0").join('');
    let rows=await this.db.all<any[]>(`SELECT ${NODE_COLUMNS_NO_EMBEDDING_N} FROM nodes n WHERE ${where.join(' AND ')}${match} ORDER BY n.created_at DESC,n.id LIMIT ?`,[...args,...terms,limit]);
    const matchIds = terms.length ? rows.map(row=>row.id as string) : undefined;
    const activeEvidence = `(NOT EXISTS(SELECT 1 FROM association_evidence e WHERE e.association_id=a.id)
      OR EXISTS(SELECT 1 FROM association_evidence e WHERE e.association_id=a.id AND COALESCE(json_extract(e.payload,'$.review.decision'),'')!='retire'))`;
    if (matchIds?.length && rows.length < limit) {
      // Fill only unused slots with direct, in-scope neighbors. Re-apply
      // every node and edge predicate, even for the all-owners view.
      const adjacent = await this.db.all<any[]>(`
        WITH hits(id) AS (SELECT value FROM json_each(?))
        SELECT ${NODE_COLUMNS_NO_EMBEDDING_N} FROM nodes n
        JOIN memory_memberships t ON t.memory_id=n.id
        JOIN memory_associations a ON a.member_a_id=t.id OR a.member_b_id=t.id
        JOIN memory_memberships m ON m.id=CASE WHEN a.member_a_id=t.id THEN a.member_b_id ELSE a.member_a_id END
        JOIN nodes other ON other.id=m.memory_id AND n.domain_kind=other.domain_kind AND n.domain_id=other.domain_id
        WHERE m.memory_id IN hits AND n.id NOT IN hits AND m.active=1 AND t.active=1
          AND ${where.join(' AND ')} AND ${activeEvidence}
          ${options.spaceId?' AND a.space_id=?':''} ${options.memoryType?' AND a.memory_type=?':''}
        GROUP BY n.id ORDER BY MAX(a.weight) DESC,n.id LIMIT ?`,
        [JSON.stringify(matchIds),...args,...(options.spaceId?[options.spaceId]:[]),...(options.memoryType?[options.memoryType]:[]),limit-rows.length]);
      rows.push(...adjacent);
    }
    // A recent-only slice can erase an entire rare dimension from the graph.
    // Reserve one readable representative of every identity present in scope;
    // a multi-dimension memory counts for each identity it actually carries.
    if(!matchIds && limit>=1) {
      const hasDimension=(row:any,dimension:string)=>{
        const parsed=safeParse(row.dimensions,[]);
        return Array.isArray(parsed)&&parsed.length?parsed.includes(dimension):row.dimension===dimension;
      };
      const reserved=new Map<string,any>();
      for(const {id:dimension} of (await this.source.getDimensionConfiguration()).definitions) {
        let representative=rows.find(row=>hasDimension(row,dimension));
        if(!representative) representative=await this.db.get<any>(
          `SELECT ${NODE_COLUMNS_NO_EMBEDDING_N} FROM nodes n WHERE ${where.join(' AND ')}
           AND ((COALESCE(json_array_length(n.dimensions),0)=0 AND n.dimension=?) OR EXISTS(SELECT 1 FROM json_each(CASE WHEN json_valid(n.dimensions) THEN n.dimensions ELSE '[]' END) d WHERE d.value=?))
           ORDER BY n.created_at DESC LIMIT 1`,[...args,dimension,dimension]);
        if(representative)reserved.set(representative.id,representative);
      }
      if(reserved.size) rows=[...reserved.values(),...rows.filter(row=>!reserved.has(row.id))]
        .slice(0,limit).sort((a,b)=>b.created_at-a.created_at);
    }
    const ids=JSON.stringify(rows.map(r=>r.id));
    const edges=await this.db.all<any[]>(`SELECT a.*,m.memory_id from_id,t.memory_id to_id FROM memory_associations a
      JOIN memory_memberships m ON m.id=a.member_a_id JOIN memory_memberships t ON t.id=a.member_b_id
      JOIN nodes ax ON ax.id=m.memory_id JOIN nodes bx ON bx.id=t.memory_id
      WHERE ax.domain_kind=bx.domain_kind AND ax.domain_id=bx.domain_id AND m.active=1 AND t.active=1 AND m.memory_id IN (SELECT value FROM json_each(?)) AND t.memory_id IN (SELECT value FROM json_each(?))
      ${options.spaceId?' AND a.space_id=?':''} ${options.memoryType?' AND a.memory_type=?':''}
      AND ${activeEvidence}
      ORDER BY a.weight DESC LIMIT ?`,[ids,ids,...(options.spaceId?[options.spaceId]:[]),...(options.memoryType?[options.memoryType]:[]),limit*4]);
    const references=options.associationsOnly ? [] : await this.db.all<any[]>(`SELECT r.*,m.memory_id from_id,t.memory_id to_id,m.space_id FROM memory_team_references r
      JOIN memory_memberships m ON m.id=r.source_member_id JOIN memory_memberships t ON t.id=r.target_member_id
      WHERE m.active=1 AND t.active=1 AND m.memory_id IN (SELECT value FROM json_each(?)) AND t.memory_id IN (SELECT value FROM json_each(?))
      ${options.spaceId?' AND m.space_id=?':''} ${options.memoryType?' AND m.memory_type=?':''} LIMIT ?`,[ids,ids,...(options.spaceId?[options.spaceId]:[]),...(options.memoryType?[options.memoryType]:[]),limit]);
    const nodes=rows.map(r=>rowToNode(r));
    const similarity=options.semanticLayout ? await this.source.profileRetrieval.layoutHints(nodes).catch(error=>{
      logger.debug('Layout vectors unavailable',getErrorMessage(error));
      return undefined;
    }) : undefined;
    return {nodes,...(similarity?{similarity}:{}),edges:[...edges.map(r=>({...rowToEdge({...r,label:r.memory_type}),kind:'semantic' as const,spaceId:r.space_id})),...references.map(r=>({...rowToEdge({...r,label:'team-reference'}),kind:'semantic' as const,directed:true,spaceId:r.space_id}))],
      edgeSource:'memory_associations',...(matchIds ? {matchIds} : {}),window:{limit,returned:rows.length,neighborsOnDemand:true}};
  }

  async graphNeighborhood(nodeId:string,context?:DomainReadContext,limit=60,scope:{spaceId?:string;memoryType?:string;associationsOnly?:boolean}={}) {
    const own=await this.source.getNodeById(nodeId,{trackAccess:false,context});if(!own)throw new MindPondError('not_found','Memory not found');
    const neighbors=new Map<string,MemoryNode>([[own.id,own]]);const edges:MemoryEdge[]=[];
    const associations=own.kind==='event'?[]:await this.source.listAssociations(nodeId,{context});
    let total=0;
    for(const a of associations) {
      if(a.evidenceStatus==='retired' || (scope.spaceId && a.spaceId!==scope.spaceId) || (scope.memoryType && a.memoryType!==scope.memoryType))continue;
      const id=a.memoryA?.id===nodeId?a.memoryB?.id:a.memoryA?.id;if(!id)continue;
      const node=await this.source.getNodeById(id,{trackAccess:false});if(!node)continue;
      if(context && !await this.source.isNodeReadable(node,{...context,includeEvents:true,includeL0:true},false))continue;
      total++;if(neighbors.size>limit)continue;
      neighbors.set(id,node);edges.push({id:a.id,fromId:nodeId,toId:id,label:a.memoryType,weight:a.weight,createdAt:a.createdAt,kind:'semantic'});
    }
    const references=scope.associationsOnly ? [] : await this.db.all<any[]>(`SELECT r.*,t.memory_id FROM memory_team_references r JOIN memory_memberships m ON m.id=r.source_member_id JOIN memory_memberships t ON t.id=r.target_member_id WHERE m.memory_id=? AND m.active=1 AND t.active=1 ${scope.spaceId?' AND m.space_id=?':''} ${scope.memoryType?' AND m.memory_type=?':''}`,[nodeId,...(scope.spaceId?[scope.spaceId]:[]),...(scope.memoryType?[scope.memoryType]:[])]);
    for(const reference of references) {
      const node=await this.source.getNodeById(reference.memory_id,{trackAccess:false});if(!node)continue;
      if(context && !await this.source.isNodeReadable(node,{...context,includeEvents:true,includeL0:true},false))continue;
      total++;if(neighbors.size>limit)continue;
      neighbors.set(node.id,node);edges.push({id:reference.id,fromId:nodeId,toId:node.id,label:'team-reference',kind:'semantic',directed:true,weight:reference.weight,createdAt:reference.created_at});
    }
    for(const c of await this.getConnections(nodeId,context)) {
      if(!['derived_from','distills','aggregates'].includes(c.edge.label))continue;
      total++;if(neighbors.size>limit)continue;
      neighbors.set(c.node.id,c.node);edges.push({...c.edge,kind:'provenance'});
    }
    return {nodes:[...neighbors.values()].map(({embedding,...n})=>n),edges,total,truncated:total>edges.length};
  }

  /** Explicit evidence traversal; not called by ordinary ripple. */
  async traceMemory(nodeId:string,context?:DomainReadContext,maxDepth=3,limit=50) {
    const first=await this.source.getNodeById(nodeId,{trackAccess:false,context});if(!first)throw new Error('Memory not found');
    const nodes=new Map<string,MemoryNode>([[nodeId,first]]),edges:MemoryEdge[]=[];
    const queue=[{id:nodeId,depth:0}];let truncated=false;
    while(queue.length) {
      const current=queue.shift()!;
      const links=(await this.getConnections(current.id,context)).filter(c=>c.direction==='out' && ['derived_from','distills','aggregates'].includes(c.edge.label));
      if(current.depth>=maxDepth){if(links.length)truncated=true;continue;}
      for(const link of links) {
        if(!nodes.has(link.node.id)) {
          if(nodes.size>=limit){truncated=true;continue;}
          nodes.set(link.node.id,link.node);queue.push({id:link.node.id,depth:current.depth+1});
        }
        edges.push({...link.edge,kind:'provenance'});
      }
    }
    return {nodes:[...nodes.values()].map(({embedding,...n})=>n),edges,truncated};
  }

  /** Historical edge view for diagnostics; not the knowledge/ripple graph. */
  async getLegacyGraph(limit = 200, layer?: MemoryLayer): Promise<{ nodes: MemoryNode[]; edges: MemoryEdge[] }> {
    const layerSql = layer ? `WHERE layer = ?` : ``;
    const nodeRows = await this.db.all<any>(
      `SELECT ${NODE_COLUMNS_NO_EMBEDDING} FROM nodes ${layerSql} ORDER BY created_at DESC LIMIT ?`,
      layer ? [layer, limit] : [limit]
    );
    if (nodeRows.length === 0) return { nodes: [], edges: [] };
    // 知识网络补全（2026-09-18）：窗口=最新 N 节点，但新知识节点的知识-知识边多连向窗外老知识，
    // 边查询要求两端都在窗口内 → 全被裁掉，画布 0 边。把窗外知识对端拉进窗口（上限 limit/3）。
    const ids = nodeRows.map((r: any) => r.id);
    const ph = ids.map(() => '?').join(',');
    const partnerRows = await this.db.all<any>(
      `SELECT DISTINCT ${NODE_COLUMNS_NO_EMBEDDING_N}
       FROM nodes n
       WHERE n.id IN (
         SELECT CASE WHEN e.from_id IN (${ph}) THEN e.to_id ELSE e.from_id END
         FROM edges e WHERE e.from_id IN (${ph}) OR e.to_id IN (${ph})
       )
       AND n.id NOT IN (${ph})
       AND n.dimension != 'event' AND COALESCE(n.layer, 'L1') != 'L0'
       ORDER BY n.created_at DESC LIMIT ?`,
      [...ids, ...ids, ...ids, ...ids, Math.floor(limit / 3)]
    );
    const allRows = [...nodeRows, ...partnerRows];
    const allIds = allRows.map((r: any) => r.id);
    const ph2 = allIds.map(() => '?').join(',');
    const edgeRows = await this.db.all<any>(
      `SELECT id, from_id, to_id, label, weight, created_at FROM edges
       WHERE from_id IN (${ph2}) AND to_id IN (${ph2})
       ORDER BY created_at DESC LIMIT ?`,
      [...allIds, ...allIds, limit * 2]
    );
    return {
      nodes: allRows.map((r: any) => rowToNode(r)),
      edges: edgeRows.map((r: any) => rowToEdge(r)),
    };
  }

  async getStats(context?:DomainReadContext, {activeOnly = false, humanOnly = false}: {activeOnly?: boolean; humanOnly?: boolean} = {}): Promise<{ total: number; byDimension: Record<Dimension, number>; byLayer: Record<string, number>; bySession: Record<string, number> }> {
    const domains=context?resolveReadDomains(context):undefined;
    let where=domains?' WHERE ('+domains.map(()=>'(n.domain_kind=? AND n.domain_id=?)').join(' OR ')+") AND (n.domain_kind!='session' OR EXISTS(SELECT 1 FROM memory_domains d WHERE d.kind='session' AND d.id=n.domain_id AND d.status IN ('active','paused')))":'';
    if (humanOnly) where += (where ? ' AND ' : ' WHERE ') + HUMAN_OWNED_NODE_SQL;
    if (activeOnly) {
      where += (where ? ' AND ' : ' WHERE ') +
        'EXISTS (SELECT 1 FROM memory_memberships m WHERE m.memory_id = n.id AND m.active = 1)';
    }
    const parameters=domains?.flatMap(d=>[d.kind,d.id])??[];
    const dims = await this.db.all<any>(`SELECT j.value AS dimension, COUNT(*) AS c FROM nodes n, json_each(CASE WHEN n.dimensions IS NULL OR n.dimension='event' THEN json_array(n.dimension) ELSE n.dimensions END) j${where} GROUP BY j.value`,parameters);
    const layers = await this.db.all<{ layer: string | null; c: number }[]>(`SELECT layer, COUNT(*) as c FROM nodes n${where} GROUP BY layer`,parameters);
    const byDim: Record<string, number> = {};
    for (const d of dims) byDim[d.dimension] = d.c;
    const byLayer: Record<string, number> = {};
    // Each node has one layer but may have multiple dimensions.
    let total = 0;
    for (const { layer, c } of layers) {
      const key = layer || 'L1';
      byLayer[key] = (byLayer[key] ?? 0) + c;
      total += c;
    }
    return {
      total,
      byDimension: byDim as Record<Dimension, number>,
      byLayer,
      bySession: {},
    };
  }
}
